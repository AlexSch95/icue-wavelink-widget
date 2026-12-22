// ---------------------------------------------------------------------------
// WaveLinkify — widget logic (channels + faders + mix toggles only)
// ---------------------------------------------------------------------------

const state = {
  channels: [],
  mixes: [],
  hiddenMixes: [],
  levelMeters: {},
};

// Elements currently being dragged — we don't fight the user while they drag.
const dragging = new Set();

const channelsEl = document.querySelector('#channels');

// --- WebSocket ---

let ws = null;
let reconnectDelay = 1000;

function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);

  ws.onopen = () => {
    reconnectDelay = 1000;
  };

  ws.onmessage = async (evt) => {
    // evt.data can be a string, a Blob, or an ArrayBuffer depending on the
    // frame type — normalize it to text before parsing.
    let text;
    if (typeof evt.data === 'string') {
      text = evt.data;
    } else if (evt.data instanceof Blob) {
      text = await evt.data.text();
    } else {
      text = new TextDecoder().decode(evt.data);
    }
    try {
      handleMessage(JSON.parse(text));
    } catch (err) {
      console.error('Invalid WebSocket message:', text, err);
    }
  };

  ws.onclose = () => {
    setTimeout(connectWs, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 1.5, 10000);
  };

  ws.onerror = () => ws.close();
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'state':
      state.channels = msg.state.channels;
      state.mixes = msg.state.mixes;
      state.hiddenMixes = msg.state.hiddenMixes || [];
      state.levelMeters = msg.state.levelMeters || {};
      render();
      updateLevelMeters(state.levelMeters);
      break;
    case 'channelChanged':
      if (msg.channel) {
        const idx = state.channels.findIndex((c) => c.id === msg.channel.id);
        if (idx >= 0) state.channels[idx] = msg.channel;
        else state.channels.push(msg.channel);
      }
      updateChannelStrip(msg.id);
      break;
    case 'levelMeterChanged':
      if (msg.levelMeters) updateLevelMeters(msg.levelMeters);
      break;
    case 'themeChanged':
      reloadTheme();
      break;
  }
}

// Re-fetch theme.css with a cache-buster so color changes apply immediately.
function reloadTheme() {
  const link = document.querySelector('link[href^="theme.css"]');
  if (link) link.href = `theme.css?v=${Date.now()}`;
}

// --- Rendering ---

function render() {
  channelsEl.innerHTML = '';
  if (state.channels.length === 0) {
    channelsEl.innerHTML = '<div class="empty">No channels found.</div>';
    return;
  }
  for (const channel of state.channels) {
    channelsEl.appendChild(buildChannelStrip(channel));
  }
  // Drop level-meter state for channels that no longer exist.
  const ids = new Set(state.channels.map((c) => c.id));
  for (const id in meters) if (!ids.has(id)) delete meters[id];
}

function buildChannelStrip(channel) {
  const strip = el('div', 'strip' + (channel.isMuted ? ' muted' : ''));
  strip.dataset.channelId = channel.id;

  // Channel icon supplied by Wave Link (base64 PNG in image.imgData).
  if (channel.image?.imgData) {
    const icon = el('div', 'strip-icon');
    const img = el('img');
    img.src = `data:image/png;base64,${channel.image.imgData}`;
    img.alt = channel.name;
    img.title = channel.name;
    icon.appendChild(img);
    strip.appendChild(icon);
  }
  strip.appendChild(el('div', 'strip-name', channel.name));
  strip.appendChild(buildFader(channel.id, channel.level));

  // Mix routing toggles: "hear this channel in mix X?"
  const toggles = el('div', 'mix-toggles');
  for (const mix of state.mixes) {
    if (state.hiddenMixes.includes(mix.id)) continue;
    toggles.appendChild(buildMixToggle(channel.id, mix));
  }
  strip.appendChild(toggles);

  return strip;
}

function buildFader(id, value) {
  const wrap = el('div', 'fader-wrap');
  const input = el('input', 'fader');
  input.type = 'range';
  input.min = '0';
  input.max = '1';
  input.step = '0.01';
  input.value = String(value);
  input.dataset.fader = `channel:${id}`;
  // Level meter fill (0-100%). Updated live from Wave Link's meters.
  input.style.setProperty('--level', '0%');
  // Register the element so the smoothing loop can update it by reference.
  const m = meters[id] || (meters[id] = { target: 0, display: 0, el: null });
  m.el = input;

  const label = el('div', 'fader-value', pct(value));
  label.dataset.faderLabel = `channel:${id}`;

  input.addEventListener('pointerdown', () => dragging.add(input));
  input.addEventListener('pointerup', () => dragging.delete(input));
  input.addEventListener('input', () => {
    label.textContent = pct(Number(input.value));
    throttleSend(() => api(`/api/channel/${id}/level`, { level: Number(input.value) }));
  });

  wrap.appendChild(input);
  wrap.appendChild(label);
  return wrap;
}

function buildMixToggle(channelId, mix) {
  const routed = isRouted(channelId, mix.id);
  const audible = isAudible(channelId, mix.id);
  const displayName = mix.displayName || mix.name;
  const btn = el('button', 'mix-toggle' + (audible ? ' active' : ''));
  btn.dataset.mixToggle = `${channelId}:${mix.id}`;
  btn.textContent = displayName;

  if (!routed) {
    // Wave Link's protocol can't add a channel to a mix it isn't routed to.
    btn.disabled = true;
    btn.title = `"${displayName}" is not routed to this channel — add it in Wave Link first`;
  } else {
    btn.title = `Hear this channel in "${displayName}"`;
    btn.addEventListener('click', () => {
      const next = !isAudible(channelId, mix.id);
      btn.classList.toggle('active', next);
      api(`/api/channel/${channelId}/mix/${mix.id}/toggle`, { audible: next });
    });
  }

  return btn;
}

// --- Live updates (no full re-render) ---

function updateChannelStrip(id) {
  const channel = state.channels.find((c) => c.id === id);
  if (!channel) return;

  const strip = channelsEl.querySelector(`.strip[data-channel-id="${id}"]`);
  if (!strip) return;

  strip.classList.toggle('muted', channel.isMuted);

  const fader = strip.querySelector(`input[data-fader="channel:${id}"]`);
  if (fader && !dragging.has(fader)) {
    fader.value = String(channel.level);
    const label = strip.querySelector(`[data-fader-label="channel:${id}"]`);
    if (label) label.textContent = pct(channel.level);
  }

  // Update mix toggle states
  for (const mix of state.mixes) {
    const toggle = strip.querySelector(`[data-mix-toggle="${id}:${mix.id}"]`);
    if (toggle) {
      toggle.classList.toggle('active', isAudible(id, mix.id));
      toggle.disabled = !isRouted(id, mix.id);
    }
  }
}

// --- Helpers ---

/**
 * A channel is "routed" to a mix when it has a send entry for that mix.
 */
function isRouted(channelId, mixId) {
  const channel = state.channels.find((c) => c.id === channelId);
  return !!channel?.mixes?.some((m) => m.id === mixId);
}

/**
 * A channel is "audible" in a mix when it has a send level > 0 and that
 * send is not muted.
 */
function isAudible(channelId, mixId) {
  const channel = state.channels.find((c) => c.id === channelId);
  const mix = channel?.mixes?.find((m) => m.id === mixId);
  return !!mix && mix.level > 0 && !mix.isMuted;
}

// --- Smoothed level meters (VU-style: fast attack, slow release) ---

// Per channel: { target, display, el }. `target` comes from WebSocket
// updates (~20/s); `display` is eased toward it every animation frame so the
// fader fill doesn't jump around.
const meters = {};
let meterRafId = null;

// Called from WS updates — just record the target (cheap, no DOM work).
function updateLevelMeters(levelMeters) {
  const channels = levelMeters?.channels || [];
  for (const meter of channels) {
    const id = meter.id;
    // SDK reports 0..1, scale to a 0..100% CSS fill; mono = max(L, R).
    const mono = Math.max(meter.levelLeftPercentage || 0, meter.levelRightPercentage || 0) * 100;
    if (!meters[id]) meters[id] = { target: mono, display: mono, el: null };
    else meters[id].target = mono;
  }
  startMeterLoop();
}

function startMeterLoop() {
  if (meterRafId == null) meterRafId = requestAnimationFrame(meterTick);
}

function meterTick() {
  meterRafId = null;
  let active = false;
  for (const id in meters) {
    const m = meters[id];
    const diff = m.target - m.display;
    if (Math.abs(diff) < 0.4) {
      m.display = m.target;
    } else {
      // Rise fast, fall slow — keeps it responsive but smooth.
      const alpha = diff > 0 ? 0.45 : 0.1;
      m.display += diff * alpha;
      active = true;
    }
    if (m.el) m.el.style.setProperty('--level', `${Math.round(m.display)}%`);
  }
  // Stop rendering once everything is settled (saves CPU when idle).
  if (active) meterRafId = requestAnimationFrame(meterTick);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function pct(value) {
  return `${Math.round(Number(value) * 100)}%`;
}

// Throttle rapid fader movements to at most one request per 60ms.
let pendingSend = null;
function throttleSend(fn) {
  if (pendingSend) return;
  pendingSend = setTimeout(() => {
    pendingSend = null;
    fn();
  }, 60);
}

async function api(path, body) {
  try {
    await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    console.error('API request failed:', path, err);
  }
}

// --- Boot ---

connectWs();
