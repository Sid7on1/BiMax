import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AccountProvider } from '../shared/account';

export const ACCOUNT_CALLBACK = 'http://127.0.0.1:47821/auth/callback';

export class AccountCancelled extends Error {}

/** One loopback listener, one state, one code. The verifier lives only in main-process memory. */
export async function authorizeInBrowser(origin: string, provider: AccountProvider,
  openExternal: (url: string) => Promise<void>, signal: AbortSignal): Promise<{ code: string; verifier: string }> {
  const callback = new URL(ACCOUNT_CALLBACK);
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  callback.searchParams.set('bimax_state', state);
  const authorization = new URL('/auth/v1/authorize', origin);
  authorization.searchParams.set('provider', provider);
  authorization.searchParams.set('redirect_to', callback.href);
  authorization.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
  authorization.searchParams.set('code_challenge_method', 's256');

  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new AccountCancelled()); return; }
    let settled = false;
    const finish = (error: Error | null, code?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      server.close();
      if (error || !code) reject(error ?? new Error('Sign-in did not return a code.'));
      else resolve({ code, verifier });
    };
    const cancel = (): void => finish(new AccountCancelled());
    const server = createServer((req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Connection', 'close');
      const target = req.url?.startsWith('/') && !req.url.startsWith('//') && req.url.length <= 8192
        ? new URL(req.url, callback.origin) : null;
      if (settled || req.method !== 'GET' || req.headers.host !== callback.host || target?.origin !== callback.origin
        || target.pathname !== callback.pathname || target.searchParams.getAll('bimax_state').length !== 1
        || target.searchParams.get('bimax_state') !== state) {
        res.writeHead(404).end('No Bimax sign-in is waiting for this request.');
        return;
      }
      if (target.searchParams.has('error')) {
        const error = target.searchParams.get('error');
        const errorCode = target.searchParams.get('error_code');
        if (error === 'access_denied') {
          res.end('Sign-in was cancelled. Return to Bimax to try again.');
          finish(new AccountCancelled());
          return;
        }
        const name = provider === 'google' ? 'Google' : 'GitHub';
        const message = error === 'server_error' || errorCode === 'unexpected_failure'
          ? `Bimax’s account service could not finish ${name} sign-in. Try again or sign in by email.`
          : `${name} sign-in failed. Try again or sign in by email.`;
        res.end(`${name} sign-in failed. Return to Bimax to try again or use email.`);
        finish(new Error(message));
        return;
      }
      const codes = target.searchParams.getAll('code');
      if (codes.length !== 1 || !/^[A-Za-z0-9_-]{1,4096}$/.test(codes[0])) {
        res.writeHead(400).end('This sign-in callback is incomplete.');
        return;
      }
      res.end('Bimax received the sign-in response. Return to the app to finish.');
      finish(null, codes[0]);
    });
    server.requestTimeout = 5_000;
    server.headersTimeout = 5_000;
    server.setTimeout(5_000, socket => socket.destroy());
    const timer = setTimeout(() => finish(new Error('Browser sign-in timed out. Try again.')), 5 * 60_000);
    signal.addEventListener('abort', cancel, { once: true });
    server.once('error', () => finish(new Error('Bimax could not open the local sign-in port. Try again or use email.')));
    server.listen(Number(callback.port), callback.hostname, () => {
      if (settled) { server.close(); return; }
      void openExternal(authorization.href).catch(() => finish(new Error('Bimax could not open your browser.')));
    });
  });
}
