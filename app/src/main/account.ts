import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ACCOUNT_AVATAR_ORIGINS } from '../shared/account';
import type { AccountProvider, AccountResult, AccountState, AccountUsage, AccountUser } from '../shared/account';
import { AccountCancelled, authorizeInBrowser } from './account.oauth';

const SUPABASE_URL = 'https://ougqqtvmmwqxlrnxncvf.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_yh1KbKXxA1P2q6OEa7VHwg_1XpqvM8k';
const GATEWAY_USAGE = 'https://bimax-gateway.sid7vish.workers.dev/v1/usage';
const UNAVAILABLE = 'Could not reach Bimax sign-in. Check your connection and try again.';
const KEYCHAIN = 'Bimax could not access secure session storage. Unlock your Keychain and try again.';
const OK: AccountResult = { ok: true };

interface Session { access: string; refresh: string; expires: number; user: AccountUser; profileLoaded?: boolean }
export interface AccountEncryption {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
  getSelectedStorageBackend(): string;
}

const validToken = (value: unknown): value is string => typeof value === 'string' && value.length <= 16_384 && /^[\x21-\x7e]+$/.test(value);
const validUserId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const emailOf = (input: unknown): string | null => typeof input === 'string' && input.trim().length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.trim()) ? input.trim() : null;
const fail = (error: string): AccountResult => ({ ok: false, error });

function avatarOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password && ACCOUNT_AVATAR_ORIGINS.some(origin => url.origin === origin)
      && url.protocol === 'https:') return url.href;
  } catch { /* Old or missing profile photos use the default icon. */ }
}

function profileOf(metadata: Record<string, unknown> | undefined): Pick<AccountUser, 'displayName' | 'avatarUrl'> {
  const name = metadata?.full_name ?? metadata?.name;
  const displayName = typeof name === 'string' ? name.trim() : '';
  const avatarUrl = avatarOf(metadata?.avatar_url) ?? avatarOf(metadata?.picture);
  return {
    ...(displayName && displayName.length <= 100 ? { displayName } : {}),
    ...(avatarUrl ? { avatarUrl } : {}),
  };
}

class AuthResponseError extends Error {
  constructor(readonly status: number, readonly code: unknown) { super(UNAVAILABLE); }
}

export class DesktopAccount {
  private cached: Session | null | undefined;
  private active: AbortController | null = null;
  private refreshing: Promise<Session | null> | null = null;
  private profileLookupGeneration: number | undefined;
  private generation = 0;

  constructor(private file: string, private encryption: AccountEncryption,
    private openExternal: (url: string) => Promise<void>, private changed: (state: AccountState) => void,
    private request: typeof fetch = fetch) {}

  private checkEncryption(): void {
    if (!this.encryption.isEncryptionAvailable() || (process.platform === 'linux'
      && this.encryption.getSelectedStorageBackend() === 'basic_text')) throw new Error(KEYCHAIN);
  }

  private read(): Session | null {
    if (this.cached !== undefined) return this.cached;
    let encrypted: Buffer;
    try { encrypted = readFileSync(this.file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return (this.cached = null);
      throw new Error(KEYCHAIN);
    }
    try {
      this.checkEncryption();
      if (encrypted.length > 64 * 1024) throw new Error(KEYCHAIN);
      const saved: Session = JSON.parse(this.encryption.decryptString(encrypted));
      if (!validToken(saved.access) || !validToken(saved.refresh) || !Number.isFinite(saved.expires) || !validUserId(saved.user?.id)) throw new Error(KEYCHAIN);
      return (this.cached = { access: saved.access, refresh: saved.refresh, expires: saved.expires,
        profileLoaded: saved.profileLoaded === true,
        user: { id: saved.user.id, email: emailOf(saved.user.email),
          ...profileOf({ name: saved.user.displayName, avatar_url: saved.user.avatarUrl }) } });
    } catch { throw new Error(KEYCHAIN); }
  }

  private write(session: Session): void {
    const temporary = this.file + '.' + randomUUID();
    try {
      this.checkEncryption();
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      writeFileSync(temporary, this.encryption.encryptString(JSON.stringify(session)), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, this.file);
      this.cached = session;
    } catch { throw new Error(KEYCHAIN); }
    finally { rmSync(temporary, { force: true }); }
    this.changed({ user: session.user });
  }

  private clear(): void {
    rmSync(this.file, { force: true });
    this.cached = null;
    this.changed({ user: null });
  }

  private async auth(route: string, body?: object, signal?: AbortSignal, access?: string): Promise<Record<string, any>> {
    const deadline = AbortSignal.timeout(15_000);
    const response = await this.request(SUPABASE_URL + '/auth/v1/' + route, {
      method: body ? 'POST' : 'GET', headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json',
        ...(access ? { Authorization: 'Bearer ' + access } : {}) },
      body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new AuthResponseError(response.status, data?.error_code ?? data?.code);
    return data ?? {};
  }

  private sessionFrom(data: Record<string, any>): Session {
    if (!validToken(data.access_token) || !validToken(data.refresh_token) || !validUserId(data.user?.id)) throw new Error(UNAVAILABLE);
    const expires = Number.isFinite(data.expires_at) ? data.expires_at * 1000 : Date.now() + data.expires_in * 1000;
    if (!Number.isFinite(expires) || expires <= Date.now()) throw new Error(UNAVAILABLE);
    return { access: data.access_token, refresh: data.refresh_token, expires, profileLoaded: true,
      user: { id: data.user.id, email: emailOf(data.user.email), ...profileOf(data.user.user_metadata) } };
  }

  private async currentSession(): Promise<Session | null> {
    const session = this.read();
    if (!session || session.expires > Date.now() + 60_000) return session;
    if (this.refreshing) return this.refreshing;
    const generation = this.generation;
    const work = (async (): Promise<Session | null> => {
      try {
        const next = this.sessionFrom(await this.auth('token?grant_type=refresh_token', { refresh_token: session.refresh }));
        if (generation !== this.generation) return null;
        if (next.user.id !== session.user.id) { this.clear(); return null; }
        this.write(next);
        return next;
      } catch (error) {
        if (generation !== this.generation) return null;
        if (error instanceof AuthResponseError && [400, 401, 403].includes(error.status)) { this.clear(); return null; }
        throw error;
      }
    })();
    this.refreshing = work;
    try { return await work; } finally { if (this.refreshing === work) this.refreshing = null; }
  }

  async state(): Promise<AccountState> {
    try {
      const session = await this.currentSession();
      if (session && !session.profileLoaded && this.profileLookupGeneration !== this.generation) {
        // Older encrypted sessions have no photo metadata. Refresh it without delaying Welcome.
        this.profileLookupGeneration = this.generation;
        void this.auth('user', undefined, undefined, session.access).then(user => {
          if (this.cached !== session || user.id !== session.user.id) return;
          this.write({ ...session, profileLoaded: true,
            user: { ...session.user, ...profileOf(user.user_metadata) } });
        }).catch(() => { /* A missing photo must never affect sign-in. */ });
      }
      return { user: session?.user ?? null };
    }
    catch (error) {
      const user = this.cached && this.cached.expires > Date.now() ? this.cached.user : null;
      return { user, error: error instanceof Error && error.message === KEYCHAIN ? KEYCHAIN : UNAVAILABLE };
    }
  }

  async providers(): Promise<Record<AccountProvider, boolean> | null> {
    try {
      const { external } = await this.auth('settings');
      return external && typeof external.google === 'boolean' && typeof external.github === 'boolean'
        ? { google: external.google, github: external.github } : null;
    } catch { return null; }
  }

  async sendCode(input: unknown): Promise<AccountResult> {
    const email = emailOf(input);
    if (!email) return fail('Enter a valid email address.');
    return this.perform(async signal => {
      await this.auth('otp', { email, create_user: true }, signal);
    });
  }

  async verifyCode(input: unknown, code: unknown): Promise<AccountResult> {
    const email = emailOf(input);
    if (!email || typeof code !== 'string' || !/^\d{6}$/.test(code)) return fail('Enter the 6-digit code from your email.');
    return this.perform(async signal => {
      const data = await this.auth('verify', { email, token: code, type: 'email' }, signal);
      signal.throwIfAborted();
      this.generation++;
      this.write(this.sessionFrom(data));
    });
  }

  async signIn(provider: unknown): Promise<AccountResult> {
    if (provider !== 'google' && provider !== 'github') return fail('Select Google or GitHub.');
    return this.perform(async signal => {
      const { code, verifier } = await authorizeInBrowser(SUPABASE_URL, provider, this.openExternal, signal);
      const data = await this.auth('token?grant_type=pkce', { auth_code: code, code_verifier: verifier }, signal);
      signal.throwIfAborted();
      this.generation++;
      this.write(this.sessionFrom(data));
    });
  }

  private async perform(action: (signal: AbortSignal) => Promise<void>): Promise<AccountResult> {
    if (this.active) return fail('A sign-in request is already in progress.');
    const controller = new AbortController();
    this.active = controller;
    try {
      const session = this.read();
      if (session && session.expires > Date.now()) return fail('Sign out before switching accounts.');
      this.checkEncryption();
      await action(controller.signal);
      return OK;
    } catch (error) {
      if (controller.signal.aborted || error instanceof AccountCancelled) return { ok: false, cancelled: true, error: 'Sign-in was cancelled.' };
      if (error instanceof AuthResponseError) {
        if (error.status === 429) return fail('Too many attempts. Wait a minute and try again.');
        if (error.code === 'otp_expired' || error.code === 'validation_failed' || error.status === 422) return fail('The code is incorrect or expired. Try again or request a new code.');
      }
      return fail(error instanceof Error && !(error instanceof TypeError) && error.name !== 'TimeoutError' ? error.message : UNAVAILABLE);
    } finally { if (this.active === controller) this.active = null; }
  }

  cancelSignIn(): void { this.active?.abort(); }

  async signOut(): Promise<AccountResult> {
    this.cancelSignIn();
    this.generation++;
    let session: Session | null = null;
    try { session = this.read(); } catch { /* Sign out can clear the local encrypted file even with Keychain locked. */ }
    try { this.clear(); } catch { return fail('Bimax could not remove the saved session. Try again.'); }
    if (session) {
      try {
        await this.request(SUPABASE_URL + '/auth/v1/logout?scope=local', {
          method: 'POST', headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + session.access },
          redirect: 'error', signal: AbortSignal.timeout(5_000),
        });
      } catch { /* Local sign-out already took effect. */ }
    }
    return OK;
  }

  async usage(): Promise<AccountUsage | null> {
    const generation = this.generation;
    try {
      const session = await this.currentSession();
      if (!session || generation !== this.generation) return null;
      const response = await this.request(GATEWAY_USAGE, {
        headers: { Authorization: 'Bearer ' + session.access }, redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return null;
      const { tokensUsed, tokenBudget, resetAt } = await response.json();
      if (generation !== this.generation || !Number.isSafeInteger(tokensUsed) || tokensUsed < 0
        || !Number.isSafeInteger(tokenBudget) || tokenBudget < 0 || typeof resetAt !== 'string' || !Number.isFinite(Date.parse(resetAt))) return null;
      return { tokensUsed, tokenBudget, resetAt };
    } catch { return null; }
  }
}
