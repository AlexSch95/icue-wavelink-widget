import { exec, spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export interface TrayActions {
  getPort: () => number;
  onExit: () => void;
}

/**
 * Start a Windows system-tray icon for the companion app.
 * Silent background presence: open widget / settings, restart, exit.
 * Falls back gracefully (no tray) if it can't start.
 */
export function startTray(actions: TrayActions): void {
  if (process.platform !== 'win32') return;

  try {
    const Tray = require('trayicon');
    Tray.create({ title: 'WaveLinkify', useTempDir: true }, (tray: any) => {
      const baseUrl = () => `http://localhost:${actions.getPort()}`;

      const openWidget = tray.item('Widget öffnen', {
        action: () => openUrl(`${baseUrl()}/`),
      });
      const openSettings = tray.item('Einstellungen', {
        action: () => openUrl(`${baseUrl()}/settings`),
      });
      const restart = tray.item('Neustart', { action: () => restartApp() });
      const exit = tray.item('Beenden', {
        action: () => {
          tray.kill();
          actions.onExit();
        },
      });

      tray.setMenu(openWidget, openSettings, tray.separator(), restart, exit);
    });
  } catch (err) {
    console.error('[tray] could not start tray icon:', err);
  }
}

function openUrl(url: string): void {
  // windowsHide keeps a cmd window from flashing when opening the browser.
  if (process.platform === 'win32') {
    exec(`start "" "${url}"`, { windowsHide: true });
  } else {
    exec(`open "${url}"`, { windowsHide: true });
  }
}

/**
 * Relaunch the app (used after a port change). Works both in dev (tsx)
 * and packaged (pkg / node-sea) mode.
 */
export function restartApp(): void {
  const child = spawn(process.execPath, process.argv.slice(1), {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  process.exit(0);
}
