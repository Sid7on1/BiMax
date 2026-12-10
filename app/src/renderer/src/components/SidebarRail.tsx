import React, { useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronRight, CircleHelp, Gauge, House, KeyRound, LogOut, Palette, Settings2 } from 'lucide-react';
import type { AccountUser } from '../../../shared/account';
import { APPEARANCES, type Appearance } from '../appearance';
import { useAccountSignOut } from '../useAccountSignOut';
import { AccountAvatar } from './AccountAvatar';
import { UsagePopover } from './UsagePopover';
import { SeedMenu, SeedMenuItem, SeedMenuSeparator } from './ui/morph/SeedMenu';

export const PROFILE_BUTTON_ID = 'sidebar-profile';

interface SidebarRailProps {
  user: AccountUser;
  home: boolean;
  appearance: Appearance;
  onHome: () => void;
  onAppearance: (appearance: Appearance) => void;
  onOpenSettings: () => void;
  onOpenUsage: () => void;
  onOpenProviders: () => void;
  onEnter?: () => void;
  onLeave?: () => void;
}

export function SidebarRail({ user, home, appearance, onHome, onAppearance, onOpenSettings, onOpenUsage, onOpenProviders, onEnter, onLeave }: SidebarRailProps): React.ReactElement {
  return (
    <nav aria-label="Main navigation" className="sidebar-rail" onMouseEnter={onEnter} onMouseLeave={onLeave}>
      <button type="button" className="sidebar-rail-button no-drag" title="Home" aria-label="Home"
        aria-current={home ? 'page' : undefined} onClick={onHome}>
        <House size={19} aria-hidden />
      </button>
      <div className="sidebar-rail-bottom">
        <UsagePopover onManageUsage={onOpenUsage} onManageProviders={onOpenProviders} />
        <SeedMenu label="Profile" triggerId={PROFILE_BUTTON_ID} motion="standard" width={222}
          triggerClassName="sidebar-rail-button sidebar-profile no-drag"
          trigger={() => <AccountAvatar key={user.avatarUrl} src={user.avatarUrl} className="sidebar-profile-avatar" iconSize={13} />}>
          {close => <ProfileMenu user={user} appearance={appearance} onAppearance={onAppearance}
            onOpenSettings={onOpenSettings} onOpenUsage={onOpenUsage} onOpenProviders={onOpenProviders} close={close} />}
        </SeedMenu>
      </div>
    </nav>
  );
}

function ProfileMenu({ user, appearance, onAppearance, onOpenSettings, onOpenUsage, onOpenProviders, close }:
  Pick<SidebarRailProps, 'user' | 'appearance' | 'onAppearance' | 'onOpenSettings' | 'onOpenUsage' | 'onOpenProviders'> & { close: () => void },
): React.ReactElement {
  const { signOut, signingOut, error } = useAccountSignOut(close);
  const [themes, setThemes] = useState(false);
  const themeEntry = useRef<HTMLDivElement>(null);
  const themeOptions = useRef<HTMLDivElement>(null);
  const showThemes = (open: boolean): void => {
    setThemes(open);
    requestAnimationFrame(() => {
      const target = open ? themeOptions.current?.querySelector<HTMLElement>('[aria-checked="true"]')
        : themeEntry.current?.querySelector('button');
      target?.focus();
    });
  };
  const choose = (action: () => void) => () => { close(); action(); };

  return themes ? <div role="group" aria-label="Themes" ref={themeOptions}>
    <SeedMenuItem label="Back to Profile" icon={<ArrowLeft size={15} aria-hidden />} onClick={() => showThemes(false)} />
    <SeedMenuSeparator />
    {APPEARANCES.map(theme => <SeedMenuItem key={theme.id} label={theme.label} checked={appearance === theme.id}
      trailing={appearance === theme.id ? <Check size={13} aria-hidden /> : undefined}
      onClick={choose(() => {
        onAppearance(theme.id);
        document.getElementById(PROFILE_BUTTON_ID)?.focus();
      })} />)}
  </div> : <>
    {user.email && <>
      <p className="truncate px-2.5 pt-1.5 pb-0.5 text-xs text-dim" title={user.email}>{user.email}</p>
      <SeedMenuSeparator />
    </>}
    <SeedMenuItem label="Settings" icon={<Settings2 size={15} aria-hidden />} onClick={choose(onOpenSettings)} />
    <div ref={themeEntry}>
      <SeedMenuItem label="Themes" icon={<Palette size={15} aria-hidden />}
        trailing={<ChevronRight size={13} aria-hidden />} onClick={() => showThemes(true)} />
    </div>
    <SeedMenuItem label="Help" icon={<CircleHelp size={15} aria-hidden />} disabled onClick={close} />
    <SeedMenuSeparator />
    <SeedMenuItem label="API keys" icon={<KeyRound size={15} aria-hidden />} onClick={choose(onOpenProviders)} />
    <SeedMenuItem label="Usage" icon={<Gauge size={15} aria-hidden />} onClick={choose(onOpenUsage)} />
    <SeedMenuSeparator />
    {error && <p role="alert" className="px-2.5 py-1 text-xs text-rust [overflow-wrap:anywhere]">{error}</p>}
    <SeedMenuItem label={signingOut ? 'Signing out…' : 'Sign out'} icon={<LogOut size={15} aria-hidden />}
      disabled={signingOut} onClick={() => void signOut()} />
  </>;
}
