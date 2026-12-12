import { app, safeStorage } from 'electron';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { PROVIDER_LABEL } from '../../../src/protocol/protocol';

/**
 * Provider credentials owned by Bimax for Mac.
 *
 * Only ciphertext is written to Application Support. On macOS Electron's safeStorage key is held
 * by Keychain, so a renderer compromise cannot read a plaintext secrets file and the key never
 * crosses the engine's NDJSON protocol. The decrypted values live only in main-process memory and
 * are copied into a newly spawned engine's environment.
 *
 * A provider may hold SEVERAL keys. The engine rotates them as one pool (hybrid round robin,
 * `src/credits/api.key.manager.ts`), which is how a low per-key rate limit stops being fatal. They
 * reach the engine as the comma-separated `<PROVIDER>_API_KEY` the engine has always accepted, with
 * the provider's per-key requests-per-minute limit beside it as `<PROVIDER>_API_KEY_RPM`.
 */

const PROVIDER_ENV: Record<string, string> = {
  nvidia: 'NVIDIA_API_KEY',
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  google: 'GOOGLE_API_KEY',
};

/** More keys than this is a paste gone wrong, not a pool. */
export const MAX_KEYS_PER_PROVIDER = 32;
/** The largest per-key limit anyone will type; beyond it pacing is meaningless. */
const MAX_RPM = 100_000;

interface StoredProviderCredentials {
  version: 1;
  activeProvider?: string;
  baseURL?: string;
  baseURLs?: Record<string, string>;
  /** One ciphertext per key. A plain string is the single-key form written before key pools. */
  encrypted: Record<string, string | string[]>;
  /** Per-provider requests-per-minute limit for EACH key; absent = the engine's default. */
  rpm?: Record<string, number>;
}

export interface ProviderCredentialStatus {
  name: string;
  label: string;
  apiKeyEnv: string;
  hasKey: boolean;
  /** Number of keys in this provider's pool. */
  keyCount: number;
  /** Last four characters of each key, in pool order, for telling them apart. */
  keyHints: string[];
  /** The last key's hint — kept for callers written before key pools. */
  keyHint?: string;
  /** The saved per-key limit, when the person set one. */
  rpm?: number;
  storage: 'keychain' | 'none' | 'unavailable';
  baseURL?: string;
  active: boolean;
}

type Credentials = { activeProvider: string; keys: Map<string, string[]>; rpmLimits: Map<string, number>; endpoints: Map<string, string> };
const empty = (): Credentials => ({ activeProvider: '', keys: new Map(), rpmLimits: new Map(), endpoints: new Map() });
let current: Credentials | undefined;

function storePath(): string {
  return path.join(app.getPath('userData'), 'provider-credentials.v1.json');
}

// Local runtimes use the engine's fixed loopback presets. They never own
// hosted credentials or accept an endpoint supplied by the renderer.
function localRuntime(name: string) { return name === 'ollama' || name === 'lmstudio'; }
function hosted(name: string) { return Object.prototype.hasOwnProperty.call(PROVIDER_ENV, name); }

function assertProvider(name: string): string {
  const normalized = String(name || '').trim().toLowerCase();
  if (!hosted(normalized)) throw new Error(`Unsupported provider "${name}".`);
  return normalized;
}

function keyHint(value: string): string {
  return value.length >= 12 ? `…${value.slice(-4)}` : '…';
}

/**
 * Split a paste into keys. People paste one key, or several separated by newlines, commas or
 * spaces; a key itself never contains any of those (and the engine splits on commas).
 */
export function splitKeys(raw: string): string[] {
  return String(raw || '').split(/[\s,]+/).map((k) => k.trim()).filter(Boolean);
}

function displayableEndpoint(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !/\s/.test(value)) return value;
  } catch { /* Keep legacy values on disk without displaying embedded credentials. */ }
  return undefined;
}

/** Load once after Electron is ready. A corrupt/unreadable store fails closed with no secrets. */
export function loadProviderCredentials(): boolean {
  if (current) return true;
  const next = empty();
  try {
    const stored = JSON.parse(readFileSync(storePath(), 'utf8')) as StoredProviderCredentials;
    if (stored?.version !== 1 || !stored.encrypted || typeof stored.encrypted !== 'object' || Array.isArray(stored.encrypted)) return false;
    const active = String(stored.activeProvider ?? '');
    next.activeProvider = hosted(active) || localRuntime(active) ? active : '';
    if (hosted(next.activeProvider) && typeof stored.baseURL === 'string' && stored.baseURL) next.endpoints.set(next.activeProvider, stored.baseURL);
    for (const [name, value] of Object.entries(stored.baseURLs ?? {})) {
      if (hosted(name) && typeof value === 'string' && value) next.endpoints.set(name, value);
    }
    if (stored.rpm && typeof stored.rpm === 'object') {
      for (const [name, value] of Object.entries(stored.rpm)) {
        if (hosted(name) && Number.isInteger(value) && value >= 0 && value <= MAX_RPM) next.rpmLimits.set(name, value);
      }
    }
    const encrypted = Object.entries(stored.encrypted)
      .map(([name, value]) => [name, (Array.isArray(value) ? value : [value]).filter((v) => typeof v === 'string')] as const)
      .filter(([name, values]) => hosted(name) && values.length > 0);
    // An empty store still remembers the selected provider, but has nothing to decrypt. Calling
    // safeStorage.isEncryptionAvailable() here asks Keychain for Electron's storage key anyway.
    // After an ad-hoc local update macOS can block that lookup behind an authorization exchange
    // before Bimax has created a window, which looks exactly like an app that never launched.
    // Avoid Keychain entirely until ciphertext actually exists.
    if (encrypted.length && !safeStorage.isEncryptionAvailable()) return false;
    for (const [name, values] of encrypted) {
      const decrypted = values
        .map((encoded) => safeStorage.decryptString(Buffer.from(encoded, 'base64')).trim())
        .filter(Boolean);
      if (decrypted.length !== values.length) return false;
      next.keys.set(name, [...new Set(decrypted)].slice(0, MAX_KEYS_PER_PROVIDER));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
  }
  current = next;
  return true;
}

function editCredentials(): Credentials {
  if (!loadProviderCredentials() || !current) throw new Error('Saved provider credentials are unavailable. Unlock Keychain or repair the saved store before editing.');
  return { activeProvider: current.activeProvider, keys: new Map(current.keys), rpmLimits: new Map(current.rpmLimits), endpoints: new Map(current.endpoints) };
}

function persist(next: Credentials): void {
  if (next.keys.size && !safeStorage.isEncryptionAvailable()) {
    throw new Error('macOS Keychain is unavailable. Bimax did not save the API key.');
  }
  const file = storePath();
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try { chmodSync(path.dirname(file), 0o700); } catch { /* best effort on non-POSIX volumes */ }
  const encrypted: Record<string, string[]> = {};
  for (const [name, values] of next.keys) {
    encrypted[name] = values.map((value) => safeStorage.encryptString(value).toString('base64'));
  }
  const payload: StoredProviderCredentials = {
    version: 1,
    ...(next.activeProvider ? { activeProvider: next.activeProvider } : {}),
    ...(next.endpoints.size ? { baseURLs: Object.fromEntries(next.endpoints) } : {}),
    encrypted,
    ...(next.rpmLimits.size ? { rpm: Object.fromEntries(next.rpmLimits) } : {}),
  };
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
    current = next;
  } finally {
    try { rmSync(tmp, { force: true }); } catch { /* The published record is independent of temporary-file cleanup. */ }
  }
}

/**
 * Select a provider and optionally ADD keys to its pool (never replaces the keys already saved),
 * set its custom endpoint, and set its per-key requests-per-minute limit (0 = no limit).
 */
export function configureProviderCredential(input: { name: string; apiKey?: string; baseURL?: string; rpm?: number }): void {
  if (localRuntime(input.name)) {
    if (input.apiKey !== undefined || input.baseURL !== undefined || input.rpm !== undefined)
      throw new Error('Select a detected local runtime without provider credentials or an endpoint.');
    const next = editCredentials();
    next.activeProvider = input.name;
    persist(next);
    return;
  }
  const name = assertProvider(input.name);
  const added = splitKeys(String(input.apiKey || ''));
  const baseURL = String(input.baseURL || '').trim();
  for (const key of added) {
    if (key.length < 8 || key.length > 8192) throw new Error('An API key length is invalid.');
  }
  if (baseURL && !displayableEndpoint(baseURL)) throw new Error('Use an HTTPS endpoint without embedded credentials, a query or a fragment.');
  if (input.rpm !== undefined && !(Number.isInteger(input.rpm) && input.rpm >= 0 && input.rpm <= MAX_RPM)) {
    throw new Error(`Requests per minute must be a whole number from 0 to ${MAX_RPM}.`);
  }
  const next = editCredentials();
  if (added.length) {
    const pool = [...new Set([...(next.keys.get(name) ?? []), ...added])];
    if (pool.length > MAX_KEYS_PER_PROVIDER) throw new Error(`A provider can hold at most ${MAX_KEYS_PER_PROVIDER} keys.`);
    next.keys.set(name, pool);
  }
  if (input.rpm !== undefined) next.rpmLimits.set(name, input.rpm);
  if (input.baseURL !== undefined) {
    if (baseURL) next.endpoints.set(name, baseURL);
    else next.endpoints.delete(name);
  }
  next.activeProvider = name;
  persist(next);
}

/** Remove one key from a provider's pool by its position in `keyHints`. */
export function removeProviderKey(input: { name: string; index: number }): void {
  const credentials = editCredentials();
  const name = assertProvider(input.name);
  const pool = credentials.keys.get(name) ?? [];
  if (!Number.isInteger(input.index) || input.index < 0 || input.index >= pool.length) {
    throw new Error('That key is no longer saved.');
  }
  const next = pool.filter((_, i) => i !== input.index);
  if (next.length) credentials.keys.set(name, next);
  else credentials.keys.delete(name);
  persist(credentials);
}

/** Decrypted only at the engine spawn boundary; never returned through IPC. */
export function providerCredentialEnvironment(): Record<string, string> {
  loadProviderCredentials();
  const { keys, rpmLimits, activeProvider, endpoints } = current ?? empty();
  if (localRuntime(activeProvider)) return { BIMAX_DESKTOP_PROVIDER: activeProvider };
  const activeBaseURL = endpoints.get(activeProvider);
  const env: Record<string, string> = {};
  for (const [name, values] of keys) env[PROVIDER_ENV[name]] = values.join(',');
  for (const [name, rpm] of rpmLimits) env[`${PROVIDER_ENV[name]}_RPM`] = String(rpm);
  if (activeProvider) env.BIMAX_DESKTOP_PROVIDER = activeProvider;
  if (activeBaseURL) env.BIMAX_DESKTOP_PROVIDER_BASE_URL = activeBaseURL;
  return env;
}

export function providerCredentialStatuses(): ProviderCredentialStatus[] {
  const available = loadProviderCredentials();
  const { keys, rpmLimits, activeProvider, endpoints } = current ?? empty();
  return Object.entries(PROVIDER_ENV).map(([name, apiKeyEnv]) => {
    const pool = keys.get(name) ?? [];
    const baseURL = displayableEndpoint(endpoints.get(name));
    const hints = pool.map(keyHint);
    return {
      name,
      label: PROVIDER_LABEL[name] || name,
      apiKeyEnv,
      hasKey: pool.length > 0,
      keyCount: pool.length,
      keyHints: hints,
      ...(hints.length ? { keyHint: hints[hints.length - 1] } : {}),
      ...(rpmLimits.has(name) ? { rpm: rpmLimits.get(name)! } : {}),
      storage: !available ? 'unavailable' : pool.length ? 'keychain' : 'none',
      ...(baseURL ? { baseURL } : {}),
      active: name === activeProvider,
    };
  });
}
