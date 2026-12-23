import express from 'express';
import { createServer } from 'node:http';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { WaveLinkBridge, type BridgeEvent } from './wavelink.js';
import {
  loadConfig,
  saveConfig,
  resolvePort,
  configPath,
  configDir,
  sanitizeTheme,
  sanitizeMixAliases,
  type CompanionConfig,
} from './config.js';
import { startTray } from './tray.js';
import { readAsset } from './assets.js';
import { log, initLog } from './log.js';

const config = loadConfig();
const PORT = resolvePort(config);

initLog(configDir());

// --- Single-instance lock (keeps only one instance running; identifiable PID) ---
const LOCK_PATH = join(configDir(), 'wavelinkify.lock');
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function acquireLock(): boolean {
  if (existsSync(LOCK_PATH)) {
    try {
      const pid = Number(readFileSync(LOCK_PATH, 'utf-8'));
      if (pid > 0 && processAlive(pid)) {
        log('[lock] Another instance is already running (pid', String(pid) + ').');
        return false;
      }
    } catch {
      // stale/broken lock — ignore and take over
    }
  }
  try {
    writeFileSync(LOCK_PATH, String(process.pid), 'utf-8');
    process.on('exit', () => {
      try {
        unlinkSync(LOCK_PATH);
      } catch {
        /* ignore */
      }
    });
    return true;
  } catch {
    return true; // can't write lock — don't block startup
  }
}

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const bridge = new WaveLinkBridge();
bridge.setMixAliases(config.mixAliases);
bridge.setHiddenMixes(config.hiddenMixes);

app.use(express.json());

// Allow embedding the widget in an iframe (e.g. Corsair iCUE widgets).
app.use((_req, res, next) => {
  res.setHeader('Content-Security-Policy', "frame-ancestors *");
  res.setHeader('X-Frame-Options', 'ALLOWALL');
  next();
});

// --- Config API ---

app.get('/api/config', (_req, res) => {
  res.json({ ...loadConfig(), configPath: configPath() });
});

app.post('/api/config', (req, res) => {
  const body = req.body ?? {};
  const current = loadConfig();

  const next: CompanionConfig = {
    ...current,
    ...(typeof body.port === 'number' ? { port: normalizePort(body.port) } : {}),
    ...(Array.isArray(body.hiddenChannels)
      ? { hiddenChannels: body.hiddenChannels.map(String) }
      : {}),
    ...(Array.isArray(body.hiddenMixes) ? { hiddenMixes: body.hiddenMixes.map(String) } : {}),
    ...(body.mixAliases && typeof body.mixAliases === 'object'
      ? { mixAliases: sanitizeMixAliases(body.mixAliases) }
      : {}),
    ...(body.theme && typeof body.theme === 'object'
      ? { theme: sanitizeTheme(body.theme as Record<string, unknown>) }
      : {}),
  };

  try {
    saveConfig(next);
  } catch (err) {
    log('[config] Could not save config.json:', err);
    res.status(500).json({ ok: false, error: 'Konnte config.json nicht schreiben.' });
    return;
  }

  // Apply mix aliases + hidden mixes live so an open widget picks them up immediately.
  bridge.setMixAliases(next.mixAliases);
  bridge.setHiddenMixes(next.hiddenMixes);
  broadcast({ type: 'state', state: bridge.getState() });

  // If the theme changed, tell open widgets to reload theme.css right away.
  const themeChanged = JSON.stringify(next.theme) !== JSON.stringify(current.theme);
  if (themeChanged) broadcast({ type: 'themeChanged' });

  const restartRequired = next.port !== PORT;
  res.json({ ok: true, restartRequired });
});

// Widget theme as CSS variables (served before style.css so there is no flash).
app.get('/theme.css', (_req, res) => {
  const t = loadConfig().theme;
  // Don't let the browser/iframe cache the theme, so color changes show up.
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.type('text/css').send(`:root {
  --bg: ${t.bg};
  --panel: ${t.panel};
  --panel-2: ${t.panel2};
  --border: ${t.border};
  --text: ${t.text};
  --text-dim: ${t.textDim};
  --accent: ${t.accent};
  --accent-2: ${t.accent2};
  --accent-text: ${t.accentText};
  --danger: ${t.danger};
  --fader-track: ${t.faderTrack};
}
`);
});

// --- Settings page ---

app.get('/settings', (_req, res) => {
  res.type('text/html; charset=utf-8').send(readAsset('public/settings.html'));
});

// --- Wave Link REST API ---

app.get('/api/state', (_req, res) => {
  res.json(bridge.getState());
});

app.post('/api/channel/:id/level', (req, res) => {
  const { level } = req.body ?? {};
  if (typeof level !== 'number') {
    res.status(400).json({ error: 'level must be a number (0-1)' });
    return;
  }
  bridge.setChannelLevel(req.params.id, level);
  res.json({ ok: true });
});

app.post('/api/channel/:channelId/mix/:mixId/level', (req, res) => {
  const { level } = req.body ?? {};
  if (typeof level !== 'number') {
    res.status(400).json({ error: 'level must be a number (0-1)' });
    return;
  }
  bridge.setChannelMixLevel(req.params.channelId, req.params.mixId, level);
  res.json({ ok: true });
});

app.post('/api/channel/:channelId/mix/:mixId/mute', (req, res) => {
  const { muted } = req.body ?? {};
  if (typeof muted !== 'boolean') {
    res.status(400).json({ error: 'muted must be a boolean' });
    return;
  }
  bridge.setChannelMixMuted(req.params.channelId, req.params.mixId, muted);
  res.json({ ok: true });
});

app.post('/api/channel/:channelId/mix/:mixId/toggle', (req, res) => {
  const { audible } = req.body ?? {};
  if (typeof audible !== 'boolean') {
    res.status(400).json({ error: 'audible must be a boolean' });
    return;
  }
  bridge.setChannelMixAudible(req.params.channelId, req.params.mixId, audible);
  res.json({ ok: true });
});

app.post('/api/mix/:id/level', (req, res) => {
  const { level } = req.body ?? {};
  if (typeof level !== 'number') {
    res.status(400).json({ error: 'level must be a number (0-1)' });
    return;
  }
  bridge.setMixLevel(req.params.id, level);
  res.json({ ok: true });
});

app.post('/api/mix/:id/mute', (req, res) => {
  const { muted } = req.body ?? {};
  if (typeof muted !== 'boolean') {
    res.status(400).json({ error: 'muted must be a boolean' });
    return;
  }
  bridge.setMixMuted(req.params.id, muted);
  res.json({ ok: true });
});

// --- Static files (served from embedded SEA assets; project dir in dev) ---

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

app.use((req, res, next) => {
  let pathname = decodeURIComponent(req.path);
  if (pathname === '/') pathname = '/index.html';
  let data: Buffer;
  try {
    data = readAsset(`public${pathname}`);
  } catch {
    return next();
  }
  res.type(MIME[extname(pathname)] || 'application/octet-stream');
  res.send(data);
});

// --- WebSocket: real-time push to the widget ---

function broadcast(event: BridgeEvent) {
  const payload = JSON.stringify(event);
  // Guard against undefined/empty payloads (e.g. an event emitted without args).
  if (!payload) return;
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

wss.on('connection', (socket) => {
  // Send a full snapshot immediately so the widget can render.
  socket.send(JSON.stringify({ type: 'state', state: bridge.getState() }));
});

bridge.on('connection', (e) => broadcast(e));
bridge.on('state', (e) => broadcast(e));
bridge.on('channelChanged', (e) => broadcast(e));
bridge.on('mixChanged', (e) => broadcast(e));
bridge.on('levelMeterChanged', (e) => broadcast(e));

// --- Boot ---

if (!acquireLock()) {
  // Another instance is running — quit quietly (no second server / tray).
  process.exit(0);
}

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    log(`Port ${PORT} is already in use.`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, () => {
  log(`WaveLinkify widget: http://localhost:${PORT}`);
  log(`Settings:          http://localhost:${PORT}/settings`);
  log(`Config file:       ${configPath()}`);
  bridge.start();
  startTray({ getPort: () => PORT, onExit: shutdown });
});

// Graceful shutdown
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  bridge.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, shutdown);
}

function normalizePort(value: unknown): number {
  const n = Number(value);
  if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
  return 3000;
}
