import { EventEmitter } from 'node:events';
import {
  WaveLinkController,
  type Channel,
  type LevelMeters,
  type Mix,
} from '@darrellvs/node-wave-link-sdk';

/**
 * A mix with an optional resolved display name (from the user's config
 * aliases). Falls back to the real mix name when no alias is set.
 */
export type DisplayMix = Mix & { displayName: string };

/**
 * A snapshot of everything the web panel needs to render.
 */
export interface PanelState {
  connected: boolean;
  channels: Channel[];
  mixes: DisplayMix[];
  /** Mix ids the user chose to hide in the widget. */
  hiddenMixes: string[];
  levelMeters: LevelMeters;
}

export type BridgeEvent =
  | { type: 'connection'; connected: boolean }
  | { type: 'state'; state: PanelState }
  | { type: 'channelChanged'; id: string; changedProperties: string[] }
  | { type: 'mixChanged'; id: string }
  | { type: 'levelMeterChanged'; levelMeters: LevelMeters }
  | { type: 'themeChanged' };

/**
 * Thin wrapper around the Wave Link SDK that:
 *  - owns the connection lifecycle
 *  - subscribes to level meters on connect
 *  - exposes a small, typed mutation API
 *  - re-emits SDK events in a serializable form for the web layer
 */
export class WaveLinkBridge extends EventEmitter {
  private sdk: WaveLinkController;
  private mixAliases: Record<string, string> = {};
  private hiddenMixes: string[] = [];
  private lastMeterEmit = 0;
  private subscribedChannels = new Set<string>();
  private subscribedMixes = new Set<string>();

  constructor() {
    super();
    this.sdk = new WaveLinkController();
    this.registerSdkEvents();
  }

  /**
   * Set the display aliases for mixes (keyed by mix id). Used to render a
   * friendly name in the widget instead of the real Wave Link mix name.
   */
  public setMixAliases(aliases: Record<string, string>): void {
    this.mixAliases = aliases;
  }

  /** Set which mix ids should be hidden in the widget. */
  public setHiddenMixes(ids: string[]): void {
    this.hiddenMixes = ids;
  }

  public start() {
    this.sdk.connect();
  }

  public stop() {
    this.sdk.disconnect();
  }

  // --- State ---

  public getState(): PanelState {
    return {
      connected: this.sdk.isConnected(),
      channels: this.sdk.getChannels(),
      mixes: this.sdk.getMixes().map((mix) => ({
        ...mix,
        displayName: this.mixAliases[mix.id] || mix.name,
      })),
      hiddenMixes: this.hiddenMixes,
      levelMeters: this.sdk.getLevelMeters(),
    };
  }

  // --- Mutations ---

  public setChannelLevel(id: string, level: number) {
    this.sdk.setChannel({ id, level: clamp01(level) });
  }

  public setChannelMixLevel(channelId: string, mixId: string, level: number) {
    this.sdk.setChannel({ id: channelId, mixes: [{ id: mixId, level: clamp01(level) }] });
  }

  public setChannelMixMuted(channelId: string, mixId: string, muted: boolean) {
    this.sdk.setChannel({ id: channelId, mixes: [{ id: mixId, isMuted: muted }] });
  }

  /**
   * Toggle whether a channel is audible in a mix.
   * "Off" mutes the send (level stays untouched); "on" unmutes it.
   * Only if the send is at level 0 do we restore it to 1 so it is actually heard.
   */
  public setChannelMixAudible(channelId: string, mixId: string, audible: boolean) {
    const channel = this.sdk.getChannelById(channelId);
    const mix = channel?.mixes.find((m) => m.id === mixId);

    if (audible) {
      if (mix && mix.level > 0) {
        // Unmute only — keep the user's send level.
        this.sdk.setChannel({ id: channelId, mixes: [{ id: mixId, isMuted: false }] });
      } else {
        // Send is at level 0 (or missing) — restore it so it's actually heard.
        this.sdk.setChannel({ id: channelId, mixes: [{ id: mixId, level: 1, isMuted: false }] });
      }
    } else {
      // Mute only — never touch the send level.
      this.sdk.setChannel({ id: channelId, mixes: [{ id: mixId, isMuted: true }] });
    }
  }

  public setMixLevel(id: string, level: number) {
    this.sdk.setMix({ id, level: clamp01(level) });
  }

  public setMixMuted(id: string, muted: boolean) {
    this.sdk.setMix({ id, isMuted: muted });
  }

  // --- SDK wiring ---

  /** Subscribe a channel's VU meter once (skip if already subscribed). */
  private subscribeChannelMeter(id: string): void {
    if (!this.subscribedChannels.has(id)) {
      this.subscribedChannels.add(id);
      this.sdk.subscribeLevelMeter('channel', id);
    }
  }

  /** Subscribe a mix's VU meter once (skip if already subscribed). */
  private subscribeMixMeter(id: string): void {
    if (!this.subscribedMixes.has(id)) {
      this.subscribedMixes.add(id);
      this.sdk.subscribeLevelMeter('mix', id);
    }
  }

  private subscribeAllMeters(): void {
    for (const channel of this.sdk.getChannels()) this.subscribeChannelMeter(channel.id);
    for (const mix of this.sdk.getMixes()) this.subscribeMixMeter(mix.id);
  }

  private registerSdkEvents() {
    this.sdk.on('ready', () => {
      this.subscribeAllMeters();
      this.emit('connection', { connected: true });
      this.emit('state', { state: this.getState() });
    });

    this.sdk.on('disconnected', () => {
      this.emit('connection', { connected: false });
    });

    // Channels/mixes can be added later (e.g. a new "Browser" channel). Sync
    // their meters so the faders animate, and push a fresh snapshot so the
    // widget renders the new items.
    this.sdk.on('channelsChanged', () => {
      this.subscribeAllMeters();
      this.emit('state', { state: this.getState() });
    });

    this.sdk.on('mixesChanged', () => {
      this.subscribeAllMeters();
      this.emit('state', { state: this.getState() });
    });

    this.sdk.on('channelChanged', (id: string, _mixIds: string[] | undefined, changedProperties: string[]) => {
      // A brand-new channel sometimes only arrives via channelChanged —
      // subscribe its meter too, just in case.
      this.subscribeChannelMeter(id);
      // Include the authoritative, up-to-date channel so the panel can stay in sync.
      const channel = this.sdk.getChannelById(id);
      this.emit('channelChanged', { type: 'channelChanged', id, changedProperties, channel });
    });

    this.sdk.on('mixChanged', (id: string) => {
      this.subscribeMixMeter(id);
      this.emit('mixChanged', { id });
    });

    this.sdk.on('levelMeterChanged', () => {
      // Throttle to ~20 updates/sec; the meters change far more often than
      // the widget needs them for a smooth VU display.
      const now = Date.now();
      if (now - this.lastMeterEmit < 50) return;
      this.lastMeterEmit = now;
      this.emit('levelMeterChanged', {
        type: 'levelMeterChanged',
        levelMeters: this.sdk.getLevelMeters(),
      });
    });
  }
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
