import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Widget theme colors (CSS variables). All values are hex colors.
 */
export interface ThemeConfig {
  bg: string;
  panel: string;
  panel2: string;
  border: string;
  text: string;
  textDim: string;
  accent: string;
  accent2: string;
  /** Text color used on accent-colored elements (e.g. active mix buttons). */
  accentText: string;
  danger: string;
  faderTrack: string;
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

export const DEFAULT_THEME: ThemeConfig = {
  bg: '#0e0e0e',
  panel: '#161616',
  panel2: '#1e1e1e',
  border: '#2c2c2c',
  text: '#e8e8e8',
  textDim: '#9a9a9a',
  accent: '#c9c9c9',
  accent2: '#e6e6e6',
  accentText: '#111111',
  danger: '#d9534f',
  faderTrack: '#2c2c2c',
};

const DEFAULT_CONFIG: CompanionConfig = {
  port: 3000,
  hiddenChannels: [],
  hiddenMixes: [],
  mixAliases: {},
  theme: { ...DEFAULT_THEME },
};

/**
 * Resolve the directory that holds config.json.
 * - Packaged (pkg / node-sea): next to the .exe
 * - Dev (tsx): project root
 */
export function configDir(): string {
  const exe = process.execPath.toLowerCase();
  if (exe.endsWith('.exe') && !exe.includes('node.exe') && !exe.includes('nodejs')) {
    return dirname(process.execPath);
  }
  return join(dirname(fileURLToPath(import.meta.url)), '..');
}

export function configPath(): string {
  return join(configDir(), 'config.json');
}

export function loadConfig(): CompanionConfig {
  const path = configPath();
  try {
    if (existsSync(path)) {
      const raw = JSON.parse(readFileSync(path, 'utf-8'));
      return {
        ...DEFAULT_CONFIG,
        ...raw,
        port: normalizePort(raw.port),
        mixAliases: sanitizeMixAliases(raw.mixAliases),
        theme: { ...DEFAULT_THEME, ...(raw.theme ?? {}) },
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
 * Validate/merge a partial theme object. Invalid values fall back to defaults.
 */
export function sanitizeTheme(partial: Record<string, unknown>): ThemeConfig {
  const out: ThemeConfig = { ...DEFAULT_THEME };
  for (const key of Object.keys(DEFAULT_THEME) as Array<keyof ThemeConfig>) {
    const value = partial[key];
    if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) {
      out[key] = value;
    }
  }
  return out;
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
