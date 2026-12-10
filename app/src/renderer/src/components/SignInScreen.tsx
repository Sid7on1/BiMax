import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, GitBranch, Globe2, LoaderCircle, Mail } from 'lucide-react';
import type { AccountProvider, AccountResult } from '../../../shared/account';
import { BrandMark } from './BrandMark';
import { Button } from './ui/button';

export function SignInScreen({ error: sessionError }: { error?: string }): React.ReactElement {
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [code, setCode] = useState('');
  const [work, setWork] = useState<'email' | 'verify' | 'browser' | null>(null);
  const [error, setError] = useState('');
  const [providers, setProviders] = useState<Record<AccountProvider, boolean> | null>(null);
  const [resendAt, setResendAt] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const otp = useRef<HTMLInputElement>(null);

  useEffect(() => {
    heading.current?.focus();
    let live = true;
    const account = window.bimax.account;
    void account.providers().then(value => { if (live) setProviders(value); }, () => {});
    return () => {
      live = false;
      void account.cancelSignIn().catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!resendAt) return;
    const timer = setTimeout(() => setResendAt(0), Math.max(0, resendAt - Date.now()));
    return () => clearTimeout(timer);
  }, [resendAt]);

  useEffect(() => { if (sentTo) otp.current?.focus(); }, [sentTo]);

  async function run(kind: NonNullable<typeof work>, request: () => Promise<AccountResult>, done?: () => void): Promise<void> {
    if (work) return;
    setWork(kind);
    setError('');
    try {
      const result = await request();
      if (result.ok) done?.();
      else if (!result.cancelled) setError(result.error);
    } catch {
      setError('Sign-in is unavailable. Try again.');
    } finally {
      setWork(null);
    }
  }

  async function askForCode(target: string): Promise<void> {
    await run('email', () => window.bimax.account.sendCode(target), () => {
      setSentTo(target);
      setCode('');
      setResendAt(Date.now() + 60_000);
    });
  }

  const availableProviders = (['google', 'github'] as const).filter(provider => providers?.[provider]);

  return <main className="bimax-sign-in-screen" aria-labelledby="bimax-sign-in-heading">
    <header className="bimax-sign-in-titlebar" aria-hidden="true" />
    <section className="bimax-sign-in-content">
      <div className="bimax-sign-in-heading">
        <BrandMark className="text-2xl" />
        <h1 ref={heading} id="bimax-sign-in-heading" tabIndex={-1}>Sign in to Bimax</h1>
        <p>Use the same account on your Mac and phone.</p>
      </div>
      <div className="bimax-sign-in-methods">
        {!sentTo && <>
          {availableProviders.length > 0 && <div className="bimax-sign-in-providers">
            {availableProviders.map(provider => {
              const label = provider === 'google' ? 'Google' : 'GitHub';
              return <Button key={provider} variant="outline" size="lg" disabled={!!work} className="w-full justify-center"
                onClick={() => void run('browser', () => window.bimax.account.signIn(provider))}>
                {provider === 'google' ? <Globe2 size={15} aria-hidden /> : <GitBranch size={15} aria-hidden />} Continue with {label}
              </Button>;
            })}
          </div>}
          {work === 'browser' && <div role="status" className="flex items-center justify-between gap-2 text-xs text-dim">
            <span className="flex items-center gap-2"><LoaderCircle size={13} className="motion-safe:animate-spin" aria-hidden /> Waiting for your browser</span>
            <Button size="sm" variant="ghost" onClick={() => void window.bimax.account.cancelSignIn()}>Cancel</Button>
          </div>}
        </>}

        {sentTo ? <form className="grid gap-3" onSubmit={event => {
          event.preventDefault();
          void run('verify', () => window.bimax.account.verifyCode(sentTo, code));
        }}>
          <p className="break-all text-xs text-dim">Enter the code sent to {sentTo}.</p>
          <label className="bimax-account-field">6-digit code
            <input ref={otp} inputMode="numeric" autoComplete="one-time-code" value={code} maxLength={6}
              onChange={event => setCode(event.target.value.replace(/\D/g, ''))} disabled={!!work} />
          </label>
          <Button type="submit" variant="accent" size="lg" disabled={!!work || code.length !== 6}>{work === 'verify' ? 'Verifying…' : 'Verify code'} <ArrowRight size={14} aria-hidden /></Button>
          <div className="flex flex-wrap justify-between gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={!!work} onClick={() => { setSentTo(''); setCode(''); setError(''); }}><ArrowLeft size={13} aria-hidden /> Change email</Button>
            <Button type="button" size="sm" variant="ghost" disabled={!!work || resendAt > Date.now()} onClick={() => void askForCode(sentTo)}>Resend code</Button>
          </div>
        </form> : <form className="grid gap-3" onSubmit={event => { event.preventDefault(); void askForCode(email.trim()); }}>
          <label className="bimax-account-field">Email address
            <input type="email" autoComplete="email" placeholder="you@example.com" spellCheck={false} value={email}
              onChange={event => setEmail(event.target.value)} disabled={!!work} required />
          </label>
          <Button type="submit" variant="accent" size="lg" disabled={!!work || !email.trim()}><Mail size={14} aria-hidden /> {work === 'email' ? 'Sending…' : 'Send a sign-in code'}</Button>
        </form>}
        {(error || sessionError) && <p className="text-sm text-rust" role="alert">{error || sessionError}</p>}
      </div>
    </section>
  </main>;
}
