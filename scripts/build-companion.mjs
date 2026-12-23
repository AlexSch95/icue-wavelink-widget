/**
 * Build the WaveLinkify companion app as a single, fully portable Windows exe.
 *
 * Pipeline:
 *   1. esbuild bundles server/index.ts (+ deps) into one CJS file
 *   2. public/ and the tray helper (trayicon.exe, default.ico) are embedded
 *      into the SEA blob as assets (nothing is copied next to the exe)
 *   3. node.exe is copied, given a WaveLinkify icon + version info (rcedit),
 *      the SEA blob is injected (postject), and the subsystem is patched to GUI
 *
 * Output: dist/companion/WaveLinkify.exe  (the only artifact)
 */
import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const OUT = join(ROOT, 'dist', 'companion');
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const PUBLIC = join(ROOT, 'public');
const TRAY_RSRCS = join(ROOT, 'node_modules', 'trayicon', 'rsrcs');

/** Recursively list all files under a directory (absolute paths). */
function listFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

/**
 * Preserve a legacy config.json next to the exe across rebuilds. It only
 * exists so the app can migrate the user's settings to AppData on first run;
 * after that it is deleted by the app.
 */
function backupConfig() {
  const configFile = join(OUT, 'config.json');
  return existsSync(configFile) ? readFileSync(configFile, 'utf-8') : null;
}

function restoreConfig(saved) {
  if (saved !== null) {
    writeFileSync(join(OUT, 'config.json'), saved, 'utf-8');
    console.log('Kept legacy config.json for AppData migration.');
  }
}

/** Patch the PE optional-header Subsystem from 3 (console) to 2 (GUI). */
function patchGuiSubsystem(exePath) {
  const fd = openSync(exePath, 'r+');
  try {
    const eLfanewBuf = Buffer.alloc(4);
    readSync(fd, eLfanewBuf, 0, 4, 0x3c);
    const peOffset = eLfanewBuf.readUInt32LE(0);
    const subsystemOffset = peOffset + 24 + 68; // optional header + 0x44
    const subBuf = Buffer.alloc(2);
    readSync(fd, subBuf, 0, 2, subsystemOffset);
    const value = subBuf.readUInt16LE(0);
    if (value === 3) {
      subBuf.writeUInt16LE(2, 0);
      writeSync(fd, subBuf, 0, 2, subsystemOffset);
      console.log('Patched subsystem: console -> GUI (no cmd window).');
    } else {
      console.log(`Subsystem already ${value} (no patch needed).`);
    }
  } finally {
    closeSync(fd);
  }
}

/** Patch icon + version info onto the exe so it is identifiable in Task Manager. */
async function setExeIdentity(exePath) {
  const icon = join(TRAY_RSRCS, 'default.ico');
  try {
    const { rcedit } = await import('rcedit');
    await rcedit(exePath, {
      icon,
      'version-string': {
        ProductName: 'WaveLinkify',
        FileDescription: 'WaveLinkify — Elgato Wave Link widget',
        CompanyName: 'WaveLinkify',
        LegalCopyright: 'MIT',
        FileVersion: '0.1.0',
        ProductVersion: '0.1.0',
      },
      'file-version': '0.1.0.0',
      'product-version': '0.1.0.0',
    });
    console.log('Set exe icon + version info (WaveLinkify).');
  } catch (err) {
    console.warn('rcedit unavailable — skipping exe icon/version patch:', err.message);
  }
}

// --- Collect SEA assets (public/ + tray helper) ---
const assets = {};
for (const file of listFiles(PUBLIC)) {
  const rel = 'public/' + relative(PUBLIC, file).split(sep).join('/');
  assets[rel] = file;
}
for (const name of ['trayicon.exe', 'default.ico']) {
  assets[`rsrcs/${name}`] = join(TRAY_RSRCS, name);
}

// 1. Keep legacy config for migration, then clean the output dir
const savedConfig = backupConfig();
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
restoreConfig(savedConfig);

// 2. Bundle the server
console.log('[1/5] Bundling server with esbuild...');
await build({
  entryPoints: [join(ROOT, 'server', 'index.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: join(OUT, 'server.cjs'),
  logLevel: 'info',
  banner: {
    js: 'const import_meta_url = require("url").pathToFileURL(__filename).href;',
  },
  define: {
    'import.meta.url': 'import_meta_url',
  },
});

// 3. Copy node.exe -> WaveLinkify.exe and set its identity (icon + version)
console.log('[2/5] Creating WaveLinkify.exe + exe identity...');
const targetExe = join(OUT, 'WaveLinkify.exe');
copyFileSync(process.execPath, targetExe);
await setExeIdentity(targetExe);

// 4. Generate the SEA blob (with embedded assets)
console.log('[3/5] Generating SEA blob with embedded assets...');
const seaConfig = join(OUT, 'sea-config.json');
writeFileSync(
  seaConfig,
  JSON.stringify({
    main: join(OUT, 'server.cjs'),
    output: join(OUT, 'sea-prep.blob'),
    disableExperimentalSEAWarning: true,
    assets,
  })
);
execSync(`node --experimental-sea-config "${seaConfig}"`, { stdio: 'inherit' });

// 5. Inject the blob
console.log('[4/5] Injecting blob into WaveLinkify.exe...');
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

// 6. Patch GUI subsystem (no cmd window)
console.log('[5/5] Patching GUI subsystem (no cmd window)...');
patchGuiSubsystem(targetExe);

// 7. Cleanup intermediate files
rmSync(join(OUT, 'server.cjs'), { force: true });
rmSync(join(OUT, 'sea-config.json'), { force: true });
rmSync(join(OUT, 'sea-prep.blob'), { force: true });

console.log(`\nBuild complete: ${targetExe}`);
console.log('Single portable exe — config is stored in %APPDATA%\\WaveLinkify.');
