import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

let logPath = '';

/**
 * Enable file logging (needed because the packaged GUI app has no console).
 * All log() calls append to <dir>/log.txt; in dev the console also gets output.
 */
export function initLog(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    logPath = join(dir, 'log.txt');
    log('[log] logging to', logPath);
  } catch {
    logPath = '';
  }
}

export function log(...args: unknown[]): void {
  const line = `[${new Date().toISOString()}] ${args.map(String).join(' ')}\n`;
  try {
    if (logPath) appendFileSync(logPath, line);
  } catch {
    /* ignore logging failures */
  }
  // Keep the console for dev (tsx) where a console actually exists.
  console.log(line.trimEnd());
}