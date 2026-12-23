import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { log } from './log.js';

const require = createRequire(import.meta.url);

// `node:sea` types are not present in every @types/node — load it defensively.
// getAsset(name) returns an ArrayBuffer; getAsset(name, encoding) a string.
let getAssetFn: ((name: string) => ArrayBuffer) | null = null;
try {
  const sea = require('node:sea') as {
    getAsset: (name: string) => ArrayBuffer;
  };
  getAssetFn = sea.getAsset ? sea.getAsset.bind(sea) : null;
  log('[assets] node:sea getAsset available:', !!getAssetFn);
} catch (err) {
  getAssetFn = null;
  log('[assets] node:sea unavailable:', err instanceof Error ? err.message : err);
}

/**
 * Read an embedded asset (SEA build) with a fallback to the source tree in
 * dev. `name` is like "public/index.html" or "rsrcs/trayicon.exe".
 */
export function readAsset(name: string): Buffer {
  if (getAssetFn) {
    try {
      return Buffer.from(getAssetFn(name));
    } catch (err) {
      log('[assets] getAsset failed for', name, '-', err instanceof Error ? err.message : err);
    }
  } else {
    log('[assets] getAssetFn null, disk fallback for', name);
  }
  const rel = name.startsWith('rsrcs/')
    ? join('node_modules', 'trayicon', 'rsrcs', name.replace('rsrcs/', ''))
    : name.replace('public/', '');
  // Project root (server/ is one level below the root in dev).
  const root = join(dirname(dirname(fileURLToPath(import.meta.url))));
  return readFileSync(join(root, rel));
}