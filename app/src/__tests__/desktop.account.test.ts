import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DesktopAccount, type AccountEncryption } from '../main/account';
import { ACCOUNT_CALLBACK } from '../main/account.oauth';
import { RENDERER_CSP } from '../main/security';
import { ACCOUNT_AVATAR_ORIGINS } from '../shared/account';

let directory: string;
let file: string;
const user = { id: 'f61dc38d-5cd3-4fdc-93e2-b061e2ff637b', email: 'fixture@example.test' };
const session = { user, expires_in: 3600, access_token: 'example.access.jwt', refresh_token: 'refresh-fixture-token' };
const encryptionKey = randomBytes(32);
const encryption: AccountEncryption = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'keychain',
  encryptString: value => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, nonce);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
  },
  decryptString: value => {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, value.subarray(0, 12));
    decipher.setAuthTag(value.subarray(12, 28));
    return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');
  },
};

beforeEach(() => { directory = mkdtempSync(path.join(os.tmpdir(), 'bimax-account-')); file = path.join(directory, 'session'); });
afterEach(() => rmSync(directory, { recursive: true, force: true }));

test('an expired session cannot unlock Desktop when refresh fails and can be replaced by sign-in', async () => {
  writeFileSync(file, encryption.encryptString(JSON.stringify({
    access: session.access_token, refresh: session.refresh_token, expires: Date.now() - 1_000, user,
  })));
  const account = new DesktopAccount(file, encryption, jest.fn(), jest.fn(), jest.fn(async url => {
    const endpoint = new URL(String(url));
    if (endpoint.pathname.endsWith('/token')) return Response.json({}, { status: 503 });
    if (endpoint.pathname.endsWith('/verify')) return Response.json(session);
    throw Error('Unexpected route');
  }));
  expect(await account.state()).toMatchObject({ user: null, error: expect.any(String) });
  expect(await account.verifyCode(user.email, '654321')).toEqual({ ok: true });
  expect(await account.state()).toEqual({ user });
});

test('email verification, encrypted relaunch, same account JWT for gateway, and local sign-out', async () => {
  const request = jest.fn(async (url: string | URL | Request, options?: RequestInit) => {
    const target = new URL(String(url));
    const payload = options?.body ? JSON.parse(String(options.body)) : null;
    if (target.pathname === '/auth/v1/otp') {
      expect(payload).toEqual({ email: user.email, create_user: true });
      return Response.json({});
    }
    if (target.pathname === '/auth/v1/verify') {
      expect(payload).toEqual({ email: user.email, token: payload.token, type: 'email' });
      return payload.token === '654321' ? Response.json(session) : Response.json({ error_code: 'otp_expired' }, { status: 403 });
    }
    expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer ' + session.access_token);
    if (target.pathname === '/v1/usage') return Response.json({ tokensUsed: 20, tokenBudget: 100, resetAt: '2027-01-01T00:00:00Z' });
    if (target.pathname === '/auth/v1/logout') {
      expect(target.searchParams.get('scope')).toBe('local');
      return new Response(null, { status: 204 });
    }
    throw Error('Unexpected route');
  });
  const instance = () => new DesktopAccount(file, encryption, jest.fn(), jest.fn(), request);
  const account = instance();
  expect(await account.state()).toEqual({ user: null });
  expect(await account.sendCode(user.email)).toEqual({ ok: true });
  expect(await account.verifyCode(user.email, 'bad')).toMatchObject({ ok: false });
  expect(await account.verifyCode(user.email, '000000')).toMatchObject({ ok: false, error: expect.stringMatching(/incorrect or expired/) });
  expect(existsSync(file)).toBe(false);
  expect(await account.verifyCode(user.email, '654321')).toEqual({ ok: true });
  expect(readFileSync(file).includes(Buffer.from(session.access_token))).toBe(false);
  const relaunched = instance();
  expect(await relaunched.state()).toEqual({ user });
  expect(await relaunched.usage()).toMatchObject({ tokensUsed: 20 });
  expect(await relaunched.signOut()).toEqual({ ok: true });
  expect(existsSync(file)).toBe(false);
  expect(await instance().state()).toEqual({ user: null });
  expect(await instance().usage()).toBeNull();
});

test('the browser callback rejects foreign state and exchanges the matching PKCE code once', async () => {
  let challenge = '';
  const avatarUrl = 'https://avatars.githubusercontent.com/u/178?v=4';
  const request = jest.fn(async (url, options) => {
    expect(String(url)).toMatch(/\/token\?grant_type=pkce$/);
    const { auth_code, code_verifier } = JSON.parse(String(options.body));
    expect(auth_code).toBe('fixture-code');
    expect(createHash('sha256').update(code_verifier).digest('base64url')).toBe(challenge);
    return Response.json({ ...session, user: { ...user, user_metadata: { full_name: 'Fixture User', avatar_url: avatarUrl } } });
  });
  const open = jest.fn(async address => {
    const url = new URL(address);
    expect(url.origin).toBe('https://ougqqtvmmwqxlrnxncvf.supabase.co');
    expect(url.pathname).toBe('/auth/v1/authorize');
    expect(url.searchParams.get('provider')).toBe('github');
    expect(url.searchParams.get('code_challenge_method')).toBe('s256');
    challenge = url.searchParams.get('code_challenge')!;
    const callback = new URL(url.searchParams.get('redirect_to')!);
    expect(callback.origin + callback.pathname).toBe(ACCOUNT_CALLBACK);
    const stale = await fetch(ACCOUNT_CALLBACK + '?bimax_state=wrong&code=fixture-code');
    expect(stale.status).toBe(404);
    callback.searchParams.append('code', 'duplicate');
    callback.searchParams.append('code', 'fixture-code');
    expect((await fetch(callback)).status).toBe(400);
    callback.searchParams.set('code', 'fixture-code');
    expect((await fetch(callback)).status).toBe(200);
  });
  const account = new DesktopAccount(file, encryption, open, jest.fn(), request);
  expect(await account.signIn('github')).toEqual({ ok: true });
  expect(request).toHaveBeenCalledTimes(1);
  expect(await account.state()).toEqual({ user: { ...user, displayName: 'Fixture User', avatarUrl } });
});

test('an older encrypted login loads the Google photo once and keeps it across relaunch', async () => {
  writeFileSync(file, encryption.encryptString(JSON.stringify({
    access: session.access_token, refresh: session.refresh_token, expires: Date.now() + 3_600_000, user,
  })));
  const avatarUrl = 'https://lh3.googleusercontent.com/a/fixture';
  const request = jest.fn(async (url: string | URL | Request, options?: RequestInit) => {
    expect(String(url)).toMatch(/\/auth\/v1\/user$/);
    expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer ' + session.access_token);
    return Response.json({ ...user, user_metadata: { name: 'Fixture User',
      avatar_url: 'https://lh3.googleusercontent.com.example.test/avatar', picture: avatarUrl } });
  });
  let publish!: (value: unknown) => void;
  const published = new Promise(resolve => { publish = resolve; });
  const account = new DesktopAccount(file, encryption, jest.fn(), publish, request);
  expect(await Promise.all([account.state(), account.state()])).toEqual([{ user }, { user }]);
  const profile = { user: { ...user, displayName: 'Fixture User', avatarUrl } };
  await expect(published).resolves.toEqual(profile);
  expect(await new DesktopAccount(file, encryption, jest.fn(), jest.fn(), request).state()).toEqual(profile);
  expect(request).toHaveBeenCalledTimes(1);
});

test('the production image policies agree on the permitted account photo origins', () => {
  const html = readFileSync(path.resolve(__dirname, '../renderer/index.html'), 'utf8');
  for (const policy of [RENDERER_CSP, html]) {
    const img = policy.match(/img-src [^;]+/)?.[0];
    expect(img?.split(' ').filter(source => source.startsWith('https:'))).toEqual(ACCOUNT_AVATAR_ORIGINS);
  }
  expect(RENDERER_CSP).toContain("connect-src 'self';");
});

test('a pending profile request cannot restore a signed-out account', async () => {
  writeFileSync(file, encryption.encryptString(JSON.stringify({
    access: session.access_token, refresh: session.refresh_token, expires: Date.now() + 3_600_000, user,
  })));
  let complete!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { complete = resolve; });
  const changed = jest.fn();
  const request = jest.fn(async (url: string | URL | Request) => String(url).endsWith('/auth/v1/user')
    ? pending : new Response(null, { status: 204 }));
  const account = new DesktopAccount(file, encryption, jest.fn(), changed, request);
  expect(await account.state()).toEqual({ user });
  expect(await account.signOut()).toEqual({ ok: true });
  complete(Response.json({ ...user, user_metadata: { picture: 'https://lh3.googleusercontent.com/a/fixture' } }));
  await new Promise(resolve => setImmediate(resolve));
  expect(changed.mock.calls).toEqual([[{ user: null }]]);
  expect(existsSync(file)).toBe(false);
});

test('cancelled OAuth closes the listener without exchanging a code or saving a session', async () => {
  const request = jest.fn();
  let account: DesktopAccount;
  const open = jest.fn(async () => account.cancelSignIn());
  account = new DesktopAccount(file, encryption, open, jest.fn(), request);
  expect(await account.signIn('google')).toMatchObject({ ok: false, cancelled: true });
  await expect(fetch(ACCOUNT_CALLBACK)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});

test('an OAuth server error names the provider without exposing the upstream description', async () => {
  const request = jest.fn();
  const description = 'Private upstream diagnostic';
  const open = jest.fn(async address => {
    const callback = new URL(new URL(address).searchParams.get('redirect_to')!);
    callback.searchParams.set('error', 'server_error');
    callback.searchParams.set('error_code', 'unexpected_failure');
    callback.searchParams.set('error_description', description);
    const browserMessage = await (await fetch(callback)).text();
    expect(browserMessage).toContain('Google sign-in failed');
    expect(browserMessage).not.toContain(description);
  });
  const account = new DesktopAccount(file, encryption, open, jest.fn(), request);
  expect(await account.signIn('google')).toEqual({
    ok: false, error: 'Bimax’s account service could not finish Google sign-in. Try again or sign in by email.',
  });
  await open.mock.results[0].value;
  await expect(fetch(ACCOUNT_CALLBACK)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});

test('session refresh is shared and cannot resurrect the login after sign-out', async () => {
  let completeRefresh!: (value: Response) => void;
  const refreshing = new Promise<Response>(resolve => { completeRefresh = resolve; });
  const request = jest.fn(async (url: string) => {
    if (url.endsWith('/verify')) return Response.json({ ...session, expires_in: 20 });
    if (url.includes('grant_type=refresh_token')) return refreshing;
    if (url.endsWith('/logout?scope=local')) return new Response(null, { status: 204 });
    throw Error('Unexpected route');
  });
  const account = new DesktopAccount(file, encryption, jest.fn(), jest.fn(), request as typeof fetch);
  expect(await account.verifyCode(user.email, '654321')).toEqual({ ok: true });
  const first = account.state();
  const duplicate = account.state();
  await account.signOut();
  completeRefresh(Response.json({ ...session, refresh_token: 'rotated-refresh-token' }));
  expect(await Promise.all([first, duplicate])).toEqual([{ user: null }, { user: null }]);
  expect(request.mock.calls.filter(([url]) => url.includes('grant_type=refresh_token'))).toHaveLength(1);
  expect(existsSync(file)).toBe(false);
});

test('unavailable Keychain blocks OTP before contacting the account service', async () => {
  const request = jest.fn();
  const account = new DesktopAccount(file, { ...encryption, isEncryptionAvailable: () => false }, jest.fn(), jest.fn(), request);
  expect(await account.sendCode(user.email)).toMatchObject({ ok: false, error: expect.stringMatching(/Keychain/) });
  expect(await account.verifyCode(user.email, '654321')).toMatchObject({ ok: false });
  expect(request).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});
