import { useRef, useState } from 'react';

export function useAccountSignOut(onSignedOut: () => void) {
  const pending = useRef(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState('');

  async function signOut(): Promise<void> {
    if (pending.current) return;
    pending.current = true;
    setSigningOut(true);
    setError('');
    try {
      const result = await window.bimax.account.signOut();
      if (result.ok) onSignedOut();
      else setError(result.error);
    } catch {
      setError('Bimax could not sign out. Try again.');
    } finally {
      pending.current = false;
      setSigningOut(false);
    }
  }

  return { signOut, signingOut, error };
}
