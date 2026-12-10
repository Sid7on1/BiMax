import React from 'react';
import { LogOut } from 'lucide-react';
import type { AccountUser } from '../../../shared/account';
import { useAccountSignOut } from '../useAccountSignOut';
import { AccountAvatar } from './AccountAvatar';
import { Button } from './ui/button';

export function AccountDetails({ user, onSignedOut }: { user: AccountUser; onSignedOut: () => void }): React.ReactElement {
  const { signOut, signingOut, error } = useAccountSignOut(onSignedOut);

  return <>
    <section className="settings-capability-hero" aria-label="Signed-in account">
      <AccountAvatar key={user.avatarUrl} src={user.avatarUrl} className="settings-account-avatar" iconSize={23} />
      <div className="min-w-0">
        <h3>{user.displayName || 'Signed in to Bimax'}</h3>
        {user.email && <p className="break-all">{user.email}</p>}
      </div>
    </section>
    <section className="settings-section" aria-label="Sign-in session">
      <h3>On this Mac</h3>
      <div className="settings-panel">
        <div className="settings-row">
          <div className="settings-row-copy"><strong>Sign out</strong><p>Your local projects and chats stay on this Mac.</p></div>
          <Button size="sm" variant="outline" disabled={signingOut} onClick={() => void signOut()}>
            <LogOut size={14} aria-hidden />{signingOut ? 'Signing out…' : 'Sign out'}
          </Button>
        </div>
        {error && <p className="settings-message" role="alert">{error}</p>}
      </div>
    </section>
  </>;
}
