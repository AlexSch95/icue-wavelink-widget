# WaveLinkify

A web panel to control your **Elgato Wave Link** faders from the browser, powered by [`@darrellvs/node-wave-link-sdk`](https://github.com/DarrellVS/node-wave-link-sdk) — designed for use as an **iCUE widget** on the Xeneon Edge.

## Features

- **Channel faders** — vertical volume fader for every channel (System, Discord, Spotify, Games, …)
- **Live VU meters** — real-time audio level shown as a fill inside the fader itself (mono, smoothed attack/release like a real VU meter)
- **Channel icons** — the same channel icons Wave Link uses (microphone, apps, etc.)
- **Mix routing toggles** — per channel, toggle whether you hear it in each mix (Personal Mix, Stream Mix, Mic, …)
- **Mix display names** — give every mix a custom alias shown in the widget (e.g. "Fernseher" → "TV")
- **Hide mixes** — remove mixes you don't need from the widget entirely
- **Theming** — fully configurable dark theme (colors, accent, fader track) with a live-updating settings page
- **Real-time sync** — all changes push over WebSocket; the panel reflects Wave Link state instantly (including changes made in the Wave Link app itself)
- **Auto-reconnect** — the panel and the SDK reconnect automatically if Wave Link restarts
- **System tray** — the packaged app runs as a silent tray icon with menu (open widget, settings, restart, exit) and no console window

## Requirements

- Windows with **Elgato Wave Link 3.x** installed and running
- Node.js 18+ (dev mode) — the packaged exe needs no Node install

## Getting started (dev)

```bash
npm install
npm run dev
```

Then open **http://localhost:3000** in your browser (settings at **http://localhost:3000/settings**).

> The SDK auto-discovers Wave Link's WebSocket port from `ws-info.json`, so no configuration is needed.

## Building the standalone app

```bash
npm run build:companion
```

Produces a **single, fully portable** Windows executable at `dist/companion/WaveLinkify.exe` — everything (web UI, tray helper, icon) is embedded, so you can copy just the exe to any folder and run it. Double-click it: no console window, only a system-tray icon with a proper WaveLinkify icon/name in Task Manager. Settings are stored per-user in `%APPDATA%\WaveLinkify\config.json` (a legacy `config.json` next to the exe is migrated to AppData on first run and then deleted). Only one instance runs at a time.

## How it works

```
Browser (public/)  ──WebSocket / REST──▶  Express server (server/index.ts)
                                              │
                                              ▼
                                    WaveLinkBridge (server/wavelink.ts)
                                              │
                                              ▼
                              @darrellvs/node-wave-link-sdk
                                              │
                                              ▼
                                    Elgato Wave Link (RPC)
```

- [`server/wavelink.ts`](server/wavelink.ts) — thin bridge around the SDK: owns the connection, subscribes to level meters, applies mix aliases / hidden mixes, exposes typed mutations, re-emits SDK events.
- [`server/index.ts`](server/index.ts) — Express + WebSocket server. Serves the static panel, exposes the REST + settings API, broadcasts SDK events to all connected browsers.
- [`public/`](public/index.html) — the panel itself (vanilla HTML/CSS/JS, no build step).
- [`public/settings.html`](public/settings.html) — settings page: port, theme colors, hidden mixes, mix aliases.

## REST API

| Method | Endpoint | Body | Description |
|---|---|---|---|
| GET | `/api/state` | — | Full snapshot: channels, mixes, level meters, connection state |
| GET | `/api/config` | — | Current config + path to config.json |
| POST | `/api/config` | partial config | Save port, theme, hidden mixes, mix aliases |
| POST | `/api/channel/:id/level` | `{ level: 0–1 }` | Set channel master fader |
| POST | `/api/channel/:id/mix/:mixId/toggle` | `{ audible: bool }` | Toggle whether the channel is heard in a mix (mutes/unmutes the send — the send level is never changed) |
| POST | `/api/mix/:id/level` | `{ level: 0–1 }` | Set mix level |
| POST | `/api/mix/:id/mute` | `{ muted: bool }` | Mute/unmute mix |

## Known limitation

Wave Link's RPC protocol can **modify** a channel's send to a mix it is already routed to, but it **cannot add** a channel to a mix it isn't routed to (that's a Wave Link UI operation). The panel shows such mixes as dimmed/disabled toggles — route the channel to the mix in Wave Link once, and the toggle will work from then on.

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the dev server with hot reload (`tsx watch`) |
| `npm start` | Start the server without watching |
| `npm run typecheck` | Type-check the backend |
| `npm run build:companion` | Build the standalone Windows exe |
