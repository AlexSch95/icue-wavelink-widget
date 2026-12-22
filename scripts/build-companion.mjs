/**
 * Build the WaveLinkify companion app as a single Windows executable.
 *
 * Pipeline:
 *   1. esbuild bundles server/index.ts (+ all deps) into one CJS file
 *   2. public/ and trayicon's rsrcs/ are copied next to the exe
 *   3. node-sea generates a blob and postject injects it into a copy of node.exe
 *
 * Output: dist/companion/WaveLinkify.exe (+ public/, rsrcs/)
 */
import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const OUT = join(ROOT, 'dist', 'companion');
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

/**
 * Preserve the user's config.json across rebuilds. The output dir is wiped
 * during the build, so without this every settings change would be lost.
 */
function backupConfig() {
  const configFile = join(OUT, 'config.json');
  if (existsSync(configFile)) {
    return readFileSync(configFile, 'utf-8');
  }
  return null;
}

function restoreConfig(saved) {
  if (saved !== null) {
    writeFileSync(join(OUT, 'config.json'), saved, 'utf-8');
    console.log('Restored config.json (user settings preserved).');
  }
}

/**
 * Patch the Windows PE optional-header Subsystem field from 3 (console) to
 * 2 (GUI). The SEA exe is a copy of node.exe (a console app), so without
 * this a cmd window stays visible while the app runs.
 */
function patchGuiSubsystem(exePath) {
  const fd = openSync(exePath, 'r+');
  try {
    // DOS header -> e_lfanew (offset of the PE signature)
    const eLfanewBuf = Buffer.alloc(4);
    readSync(fd, eLfanewBuf, 0, 4, 0x3c);
    const peOffset = eLfanewBuf.readUInt32LE(0);
    // PE signature (4) + COFF header (20) = optional header start (+24).
    // The Subsystem field sits at optional header offset 0x44 (68).
    const subsystemOffset = peOffset + 24 + 68;
    const subBuf = Buffer.alloc(2);
    readSync(fd, subBuf, 0, 2, subsystemOffset);
    const value = subBuf.readUInt16LE(0);
    if (value === 3) {
      subBuf.writeUInt16LE(2, 0);
      writeSync(fd, subBuf, 0, 2, subsystemOffset);
      console.log('Patched subsystem: console -> GUI (no cmd window).');
    } else {
      console.log(`Subsystem already set to ${value} (no patch needed).`);
    }
  } finally {
    closeSync(fd);
  }
}

// 1. Back up user config, then clean the output dir
const savedConfig = backupConfig();
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
restoreConfig(savedConfig);

// 2. Bundle the server into a single CJS file
console.log('[1/5] Bundling server with esbuild...');
await build({
  entryPoints: [join(ROOT, 'server', 'index.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: join(OUT, 'server.cjs'),
  logLevel: 'info',
  // import.meta.url is empty in CJS output — shim it via __filename.
  banner: {
    js: 'const import_meta_url = require("url").pathToFileURL(__filename).href;',
  },
  define: {
    'import.meta.url': 'import_meta_url',
  },
});

// 3. Copy static assets next to the exe
console.log('[2/5] Copying public/ and trayicon rsrcs/...');
cpSync(join(ROOT, 'public'), join(OUT, 'public'), { recursive: true });
cpSync(join(ROOT, 'node_modules', 'trayicon', 'rsrcs'), join(OUT, 'rsrcs'), { recursive: true });

// 4. Generate the SEA blob
console.log('[3/5] Generating SEA blob...');
const seaConfig = join(OUT, 'sea-config.json');
writeFileSync(
  seaConfig,
  JSON.stringify({
    main: join(OUT, 'server.cjs'),
    output: join(OUT, 'sea-prep.blob'),
    disableExperimentalSEAWarning: true,
  })
);
execSync(`node --experimental-sea-config "${seaConfig}"`, { stdio: 'inherit' });

// 5. Copy node.exe -> WaveLinkify.exe and inject the blob
console.log('[4/5] Injecting blob into WaveLinkify.exe...');
const targetExe = join(OUT, 'WaveLinkify.exe');
copyFileSync(process.execPath, targetExe);

try {
  execSync(
    `npx postject "${targetExe}" NODE_SEA_BLOB "${join(OUT, 'sea-prep.blob')}" --sentinel-fuse ${FUSE}`,
    { stdio: 'inherit' }
  );
} catch (err) {
  console.error('\npostject failed:', err.message);
  console.error('If the exe is signed, remove the signature first (signtool remove /s).');
  process.exit(1);
}

// 6. Patch the exe to run as a GUI app (no console/cmd window)
console.log('[5/5] Patching GUI subsystem (no cmd window)...');
patchGuiSubsystem(targetExe);

// 7. Cleanup intermediate files
rmSync(join(OUT, 'server.cjs'), { force: true });
rmSync(join(OUT, 'sea-config.json'), { force: true });
rmSync(join(OUT, 'sea-prep.blob'), { force: true });

console.log(`\nBuild complete: ${targetExe}`);
console.log('Run it, then open the widget at http://localhost:3000 (or the port in config.json).');
