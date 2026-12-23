import { spawn, exec } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readAsset } from './assets.js';
import { log } from './log.js';

const require = createRequire(import.meta.url);

export interface TrayActions {
  getPort: () => number;
  onExit: () => void;
}

const XML_HEAD =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;

function escapeXML(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => {
    if (c === '&') return '&' + 'amp;';
    if (c === '<') return '&' + 'lt;';
    if (c === '>') return '&' + 'gt;';
    if (c === '"') return '&' + 'quot;';
    return '&' + '#39;';
  });
}

function uuid(): string {
  return randomBytes(16).toString('hex');
}

function writeMsg(socket: Socket, xml: string): void {
  socket.write(xml);
  socket.write(Buffer.from([0])); // null-byte terminator
}

function openUrl(url: string): void {
  if (process.platform === 'win32') {
    exec(`start "" "${url}"`, { windowsHide: true });
  } else {
    exec(`open "${url}"`, { windowsHide: true });
  }
}

/**
 * Relaunch the app (used after a port change). Works in dev and packaged mode.
 */
export function restartApp(): void {
  const child = spawn(process.execPath, process.argv.slice(1), {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  process.exit(0);
}

/**
 * Start a system-tray icon, fully self-contained. The helper executable is
 * embedded as a SEA asset and extracted to a temp dir at runtime, so the app
 * works from any folder without any extra files next to the exe.
 */
export function startTray(actions: TrayActions): void {
  if (process.platform !== 'win32') return;

  try {
    const dir = join(tmpdir(), 'WaveLinkify');
    mkdirSync(dir, { recursive: true });
    const trayExe = join(dir, 'trayicon.exe');
    writeFileSync(trayExe, readAsset('rsrcs/trayicon.exe'));
    const iconB64 = readAsset('rsrcs/default.ico').toString('base64');

    // uid -> action, populated below.
    const callbacks: Record<string, () => void> = {};

    const server = createServer((client) => {
      client.on('data', (buf) => {
        const cid = buf.toString().trim();
        const fn = callbacks[cid];
        if (fn) fn();
      });
      client.on('error', () => {});
      client.on('close', () => {});

      // Send the tray icon, then the menu.
      writeMsg(
        client,
        `${XML_HEAD}<tray title="WaveLinkify" uid="${uuid()}"><icon>${iconB64}</icon></tray>`
      );
      const menu = [
        `<item label="Widget öffnen" uid="open"/>`,
        `<item label="Einstellungen" uid="settings"/>`,
        `<separator/>`,
        `<item label="Neustart" uid="restart"/>`,
        `<item label="Beenden" uid="exit"/>`,
      ].join('\n');
      writeMsg(client, `${XML_HEAD}<menu>\n${menu}\n</menu>`);
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const child = spawn(trayExe, [String(port)], {
        windowsHide: true,
        stdio: 'ignore',
      });
      child.on('exit', (code) => log('[tray] helper exited, code', code));
      child.on('error', (err) => log('[tray] helper error', err.message));
    });

    server.on('error', (err) => log('[tray] server error', err.message));

    const baseUrl = () => `http://localhost:${actions.getPort()}`;
    callbacks['open'] = () => openUrl(`${baseUrl()}/`);
    callbacks['settings'] = () => openUrl(`${baseUrl()}/settings`);
    callbacks['restart'] = () => restartApp();
    callbacks['exit'] = () => actions.onExit();

    log('[tray] started');
  } catch (err) {
    log('[tray] could not start:', err instanceof Error ? err.message : err);
  }
}
