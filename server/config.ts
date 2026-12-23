import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The base colors a user can configure. Everything else is derived from these
 * three, so the settings page stays simple (3 pickers + presets).
 */
export interface ThemeInput {
  bg: string;
  accent: string;
  text: string;
}

/**
 * Widget theme colors (CSS variables). All values are hex colors.
 * `panel` … `faderTrack` are derived automatically from the base colors.
 */
export interface ThemeConfig extends ThemeInput {
  panel: string;
  panel2: string;
  border: string;
  textDim: string;
  accent2: string;
  /** Text color used on accent-colored elements (e.g. active mix buttons). */
  accentText: string;
  danger: string;
  faderTrack: string;
}

// --- Color helpers (hex only) ---

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** Mix color a toward color b by t (0 = a, 1 = b). */
function mix(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

/** Bruce Lindbloom relative luminance, 0..1 (dark -> light). */
function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex)
    .map((v) => v / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Derive the full widget theme from the three user-facing base colors.
 * Keeping the math here means users only ever tune 3 colors.
 */
export function deriveTheme(input: ThemeInput): ThemeConfig {
  const bg = input.bg;
  const accent = input.accent;
  const text = input.text;
  const border = mix(bg, '#ffffff', 0.16);
  return {
    bg,
    accent,
    text,
    panel: mix(bg, '#ffffff', 0.05),
    panel2: mix(bg, '#ffffff', 0.1),
    border,
    textDim: mix(text, bg, 0.42),
    accent2: mix(accent, '#ffffff', 0.28),
    accentText: luminance(accent) > 0.5 ? '#0f0f0f' : '#f4f4f4',
    danger: '#e5484d',
    faderTrack: border,
  };
}

/**
 * Companion configuration, stored as `config.json` next to the executable
 * (or in the project root during development).
 */
export interface CompanionConfig {
  port: number;
  /** Placeholder for future "hide channel" feature. */
  hiddenChannels: string[];
  /** Placeholder for future "hide mix" feature. */
  hiddenMixes: string[];
  /**
   * Display aliases for mixes, keyed by mix id.
   * When set, the widget shows this name instead of the mix's real name.
   */
  mixAliases: Record<string, string>;
  theme: ThemeConfig;
}

/** Default neutral dark theme ("Graphite"). */
export const DEFAULT_THEME: ThemeConfig = deriveTheme({
  bg: '#0f0f10',
  accent: '#e2e2e4',
  text: '#f2f2f4',
});

const DEFAULT_CONFIG: CompanionConfig = {
  port: 3000,
  hiddenChannels: [],
  hiddenMixes: [],
  mixAliases: {},
  theme: { ...DEFAULT_THEME },
};

function isPackaged(): boolean {
  const exe = process.execPath.toLowerCase();
  return exe.endsWith('.exe') && !exe.includes('node.exe') && !exe.includes('nodejs');
}

/**
 * Resolve the directory that holds config.json. Always a per-user location so
 * the app is fully portable — nothing is written next to the exe.
 */
export function configDir(): string {
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || join(os.homedir(), 'AppData', 'Roaming');
    return join(base, 'WaveLinkify');
  }
  return join(os.homedir(), '.wavelinkify');
}

export function configPath(): string {
  return join(configDir(), 'config.json');
}

/**
 * On first run, copy a legacy config.json (next to the exe, or the project
 * root in dev) into AppData, then delete it so the folder stays "only the exe".
 */
function migrateLegacyConfig(target: string): void {
  const candidates = [join(dirname(process.execPath), 'config.json')];
  if (!isPackaged()) {
    candidates.push(join(dirname(fileURLToPath(import.meta.url)), '..', 'config.json'));
  }
  for (const cand of candidates) {
    if (!existsSync(cand)) continue;
    try {
      copyFileSync(cand, target);
      unlinkSync(cand);
      console.log(`[config] Migrated settings: ${cand} -> ${target}`);
      return;
    } catch (err) {
      console.error(`[config] Could not migrate ${cand}:`, err);
    }
  }
}

export function loadConfig(): CompanionConfig {
  const dir = configDir();
  mkdirSync(dir, { recursive: true });
  const path = configPath();
  if (!existsSync(path)) migrateLegacyConfig(path);
  try {
    if (existsSync(path)) {
      const raw = JSON.parse(readFileSync(path, 'utf-8'));
      return {
        ...DEFAULT_CONFIG,
        ...raw,
        port: normalizePort(raw.port),
        mixAliases: sanitizeMixAliases(raw.mixAliases),
        theme: sanitizeTheme(raw.theme ?? {}),
      };
    }
  } catch (err) {
    console.error(`[config] Could not read ${path}:`, err);
  }
  return { ...DEFAULT_CONFIG, theme: { ...DEFAULT_THEME } };
}

export function saveConfig(config: CompanionConfig): void {
  const path = configPath();
  writeFileSync(path, JSON.stringify(config, null, 2), 'utf-8');
}

/**
 * Resolve the effective port: CLI `--port` > config.json > default.
 */
export function resolvePort(config: CompanionConfig): number {
  const cliIndex = process.argv.indexOf('--port');
  if (cliIndex >= 0 && process.argv[cliIndex + 1]) {
    return normalizePort(Number(process.argv[cliIndex + 1]));
  }
  return config.port;
}

/**
 * Validate the three base colors of a partial theme and derive the full
 * widget theme from them. Invalid/unknown values fall back to defaults.
 */
export function sanitizeTheme(partial: Record<string, unknown>): ThemeConfig {
  const input: ThemeInput = {
    bg: DEFAULT_THEME.bg,
    accent: DEFAULT_THEME.accent,
    text: DEFAULT_THEME.text,
  };
  for (const key of Object.keys(input) as Array<keyof ThemeInput>) {
    const value = partial[key];
    if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) {
      input[key] = value;
    }
  }
  return deriveTheme(input);
}

/**
 * Merge a partial/raw mix alias map. Only string->string entries are kept.
 */
export function sanitizeMixAliases(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, alias] of Object.entries(value as Record<string, unknown>)) {
    if (typeof alias === 'string' && alias.trim() !== '') {
      out[key] = alias.trim();
    }
  }
  return out;
}

function normalizePort(value: unknown): number {
  const n = Number(value);
  if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
  return DEFAULT_CONFIG.port;
}
