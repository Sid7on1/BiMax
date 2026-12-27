import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Activity, ArrowRight, AudioLines, BookOpen, Bot, Cable, Check, ChevronDown, Cpu, FlaskConical, Globe2,
  Keyboard, KeyRound, Search, Settings2, Shield, TerminalSquare, X, Gauge, UserRound,
} from 'lucide-react';
import { AccountDetails } from './AccountDetails';
import { QuickBarLesson } from './ProjectWelcome';
import { Button } from './ui/button';
import { VoiceSettings } from './VoiceSettings';
import { MobileSettings } from './MobileSettings';
import { SkillsSettings } from './SkillsSettings';
import { McpSettings } from './McpSettings';
import { ExtensionMarket } from './ExtensionMarket';
import { MachineDiagnostics } from './MachineHealthDialog';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { cn } from '../lib/cn';
import type { EngineConfig } from '../protocol';
import type { Phase9View } from '../usePhase9';
import type { CapabilityNotice } from '../engine.state';
import { applyMotionPreference } from '../motion.preference';
import { mediaKind, type MediaKind, type MediaModels } from '../../../shared/media.models';
import type { EngineCatalog } from '../protocol';
import { ReflexShadow } from './ReflexShadow';
import { ReflexChoices } from './ReflexChoices';
import { TokenUsageSettings } from './TokenUsageSettings';
import { PROFILE_BUTTON_ID } from './SidebarRail';
import { USAGE_BUTTON_ID } from './UsagePopover';
import { APPEARANCES, type Appearance } from '../appearance';
import type { AccountUser } from '../../../shared/account';
import './settings.css';

type Control =
  | { kind: 'toggle' }
  | { kind: 'select'; options: { value: string; label: string }[] }
  | { kind: 'number'; min?: number; max?: number; step?: number; placeholder?: string; emptyUnset?: boolean };

interface Item { key: keyof EngineConfig; label: string; desc: string; control: Control }
type PageId = 'general' | 'providers' | 'model' | 'usage' | 'voice' | 'environment' | 'alchemist' | 'autonomy' | 'safety' | 'mobile' | 'account' | 'shortcuts' | 'skills' | 'mcp' | 'installed' | 'updates' | 'support';
interface Page { id: PageId; label: string; icon: React.ReactNode; subtitle: string; items: Item[] }

const SPENDING_ITEMS: Item[] = [
  { key: 'spendDailyCapUsd', label: 'Daily spending cap', desc: 'Maximum daily model spend on this Mac in US dollars. Zero disables the cap. Leave blank to use the environment setting, if any.', control: { kind: 'number', min: 0, step: 1, placeholder: 'Off by default', emptyUnset: true } },
  { key: 'spendTaskShareUsd', label: 'Daily spending cap per task', desc: 'Maximum daily model spend for one task in US dollars. Zero disables this cap.', control: { kind: 'number', min: 0, step: 0.5, placeholder: '0', emptyUnset: true } },
];

const PAGES: Page[] = [
  { id: 'providers', label: 'Providers', icon: <KeyRound size={15} />, subtitle: 'API connections and credentials', items: [] },
  {
    id: 'model', label: 'Chat model', icon: <Cpu size={15} />, subtitle: 'The model used for chat and coding',
    items: [
      { key: 'reasoningEffort', label: 'Reasoning effort', desc: 'How long a reasoning model thinks before it answers. Sent only to models that accept it.', control: { kind: 'select', options: [{ value: '', label: 'Off' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] } },
      { key: 'contextMode', label: 'Tool context', desc: 'Smart loads tools on demand; Full sends the complete tool set.', control: { kind: 'select', options: [{ value: 'smart', label: 'Smart · deferred' }, { value: 'full', label: 'Full · all tools' }] } },
      { key: 'contextWindowTokens', label: 'Context window', desc: 'Actual model context in tokens. Zero uses the conservative default.', control: { kind: 'number', min: 0, step: 1000, placeholder: '0 · auto' } },
      { key: 'temperature', label: 'Temperature', desc: 'Sampling temperature for the main loop.', control: { kind: 'number', min: 0, max: 2, step: 0.1 } },
      { key: 'topP', label: 'Top-p', desc: 'Nucleus sampling cap.', control: { kind: 'number', min: 0, max: 1, step: 0.05 } },
      { key: 'maxTokens', label: 'Max output tokens', desc: 'Per-response output budget.', control: { kind: 'number', min: 256, step: 256 } },
      { key: 'parallelToolCalls', label: 'Parallel tool calls', desc: 'Allow compatible models to batch independent tool calls.', control: { kind: 'toggle' } },
    ],
  },
  { id: 'usage', label: 'Usage & limits', icon: <Gauge size={15} />, subtitle: 'Token limits and usage by model, chat, and run', items: SPENDING_ITEMS },
  {
    id: 'general', label: 'General', icon: <Settings2 size={15} />, subtitle: 'Appearance, notifications and project behavior',
    items: [
      { key: 'notificationBell', label: 'Notification bell', desc: 'Play a sound when a turn finishes while Bimax is in the background.', control: { kind: 'toggle' } },
      { key: 'autoIndex', label: 'Build code maps automatically', desc: 'Prepare the visual code map when a project opens.', control: { kind: 'toggle' } },
      { key: 'reducedMotion', label: 'Reduce motion', desc: 'Prefer quiet fades and short state transitions throughout Bimax.', control: { kind: 'toggle' } },
    ],
  },
  { id: 'account', label: 'Account', icon: <UserRound size={15} />, subtitle: 'Your Bimax account on this Mac', items: [] },
  { id: 'mobile', label: 'Phone connection', icon: <Globe2 size={15}/>, subtitle: 'Pair, connect and revoke your phone', items: [] },
  { id: 'voice', label: 'Voice', icon: <AudioLines size={15} />, subtitle: 'How Bimax sounds in talk mode', items: [] },
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: <Keyboard size={15} />, subtitle: 'Open projects, chats and the quick task bar', items: [] },
  { id: 'environment', label: 'Environment', icon: <TerminalSquare size={15} />, subtitle: 'Runtimes, SDKs and local developer services', items: [] },
  { id: 'alchemist', label: 'ML Alchemist', icon: <FlaskConical size={15} />, subtitle: 'Measured local-model experiments and compression', items: [] },
  {
    id: 'autonomy', label: 'Agent behavior', icon: <Bot size={15} />, subtitle: 'Depth, parallel work and verification',
    items: [
      { key: 'subAgentsEnabled', label: 'Allow sub-agents', desc: 'Delegate independent work. Turning this off prevents new assignments and lets active workers finish.', control: { kind: 'toggle' } },
      { key: 'maxSubAgents', label: 'Parallel workers', desc: 'Maximum simultaneous sub-agents.', control: { kind: 'number', min: 1, max: 4, step: 1 } },
      { key: 'maxToolIterations', label: 'Max tool iterations', desc: 'Per-turn budget for autonomous tool loops.', control: { kind: 'number', min: 1, max: 500, step: 5 } },
      { key: 'taskCheckRetries', label: 'Retries after a failed check', desc: 'How many more tries a task gets when its completion check fails, before it stops as not done.', control: { kind: 'number', min: 0, max: 10, step: 1 } },
      { key: 'taskMaxMinutes', label: 'Time limit per run', desc: 'Minutes one run of a task may take before Bimax stops it. Zero means no limit.', control: { kind: 'number', min: 0, max: 1440, step: 5, placeholder: '0 · no limit' } },
      { key: 'selfCritic', label: 'Self-critic pass', desc: 'Review each result before it reaches you.', control: { kind: 'toggle' } },
      { key: 'adversarialVerify', label: 'Adversarial verify', desc: 'Run an additional full-model challenge pass.', control: { kind: 'toggle' } },
      { key: 'autoVerify', label: 'Auto-verify edits', desc: 'Feed typecheck failures back into the active loop.', control: { kind: 'toggle' } },
      { key: 'gitAutoCommit', label: 'Git auto-commit', desc: 'Commit after successful agent edits and record the result.', control: { kind: 'toggle' } },
    ],
  },
  {
    id: 'safety', label: 'Agent safety', icon: <Shield size={15} />, subtitle: 'Approval defaults and the shell boundary',
    items: [
      { key: 'diffApproval', label: 'Diff approval', desc: 'Surface every mutating edit and wait for approval.', control: { kind: 'toggle' } },
      { key: 'blastGate', label: 'Blast-radius gate', desc: 'Confirm edits touching high-impact code symbols.', control: { kind: 'toggle' } },
      { key: 'sandboxBash', label: 'Sandboxed shell', desc: 'Desktop project commands run through the macOS sandbox.', control: { kind: 'toggle' } },
    ],
  },
  { id: 'mcp', label: 'MCP Servers', icon: <Cable size={15} />, subtitle: 'Connect and approve external tools for your project', items: [] },
  { id: 'skills', label: 'Skills', icon: <BookOpen size={15} />, subtitle: 'Manage reusable project and personal instructions', items: [] },
  { id: 'installed', label: 'Installed', icon: <Check size={15} />, subtitle: 'Manage installed servers and skills', items: [] },
  { id: 'updates', label: 'Extension updates', icon: <ArrowRight size={15} />, subtitle: 'Review new versions of installed extensions', items: [] },
  { id: 'support', label: 'Support', icon: <Activity size={15} />, subtitle: 'App health and diagnostics', items: [
    { key: 'verbose', label: 'Diagnostic detail', desc: 'Include more troubleshooting information in local engine logs.', control: { kind: 'toggle' } },
  ] },
];

const NAV_GROUPS: { label: string; pages: [PageId, ...PageId[]] }[] = [
  { label: 'General', pages: ['general', 'shortcuts'] },
  { label: 'Models & usage', pages: ['model', 'providers', 'usage'] },
  { label: 'Agent defaults', pages: ['safety', 'autonomy'] },
  { label: 'Extensions', pages: ['mcp', 'skills', 'installed', 'updates'] },
  { label: 'Account & devices', pages: ['account', 'mobile', 'voice'] },
  { label: 'Support', pages: ['support', 'environment', 'alchemist'] },
];

const PAGE_SCOPE: Record<PageId, string> = {
  general: 'This Mac', shortcuts: 'This Mac', providers: 'This Mac · Keychain', model: 'This Mac · active model',
  usage: 'This Mac · per-run limits', autonomy: 'Default for projects', safety: 'Default for projects',
  mcp: 'Personal and project', skills: 'Personal and project', installed: 'Personal and project', updates: 'Personal and project',
  account: 'Signed-in account', mobile: 'This Mac · paired devices', voice: 'This Mac',
  environment: 'Current environment', alchemist: 'Current environment', support: 'This Mac',
};

const SEARCH_TERMS: Partial<Record<PageId, string>> = {
  account: 'profile email sign out',
  general: 'appearance theme light dark reduce motion',
  providers: 'api key pool credentials nvidia',
  usage: 'token limits budget spending',
  safety: 'approvals permissions ask before changes sandbox',
  shortcuts: 'quick task keyboard hotkey',
  support: 'health crash logs diagnostic resources hardware',
  skills: 'skill.md import workflow recipes instructions',
  mcp: 'connect integrations servers command stdio http tools extensions',
};

export function SettingsDialog({
  open, onClose, onOpenModels, onOpenProviders, phase9, configGet, configSet, catalogGet,
  appearance, onAppearance, account, quickShortcut, quickShortcutAvailable = true,
  notices = [], capabilityNotices = [], engineAvailable = true, startAtUsage = false, projectRoot = '',
}: {
  projectRoot?: string;
  engineAvailable?: boolean;
  startAtUsage?: boolean;
  account?: AccountUser;
  quickShortcut?: string;
  quickShortcutAvailable?: boolean;
  notices?: import("../../../../../src/protocol/protocol").EngineNotice[];
  capabilityNotices?: CapabilityNotice[];
  open: boolean;
  appearance: Appearance;
  onAppearance: (appearance: Appearance) => void;
  onClose: () => void;
  onOpenModels: () => void;
  onOpenProviders: () => void;
  phase9: Phase9View;
  configGet: () => Promise<EngineConfig>;
  configSet: (patch: EngineConfig) => Promise<EngineConfig>;
  catalogGet: (refresh?: boolean) => Promise<EngineCatalog>;
}): React.ReactElement {
  const [page, setPage] = useState<PageId>('general');
  const [search, setSearch] = useState('');
  const [showMedia, setShowMedia] = useState(false);
  const [target, setTarget] = useState<keyof EngineConfig>();
  const [cfg, setCfg] = useState<EngineConfig | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveState, setSaveState] = useState<'idle' | 'pending' | 'saved'>('idle');
  const contentRef = useRef<HTMLDivElement>(null);
  const focusOwner = useRef<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const confirmedConfig = useRef<EngineConfig>({});
  const saves = useRef(new Map<keyof EngineConfig, symbol>());
  const generation = useRef(0);

  useLayoutEffect(() => {
    generation.current++;
    debounceRef.current.forEach(clearTimeout);
    debounceRef.current.clear();
    saves.current.clear();
    setSaveState('idle');
    setSaveError('');
  }, [projectRoot, engineAvailable]);

  useLayoutEffect(() => {
    if (open && startAtUsage) {
      setPage('usage');
      setSearch('');
      setShowMedia(false);
      setTarget(undefined);
    }
  }, [open, startAtUsage]);

  useLayoutEffect(() => {
    if (!target) return;
    const row = contentRef.current?.querySelector('[data-settings-match]');
    row?.scrollIntoView({ block: 'nearest' });
    row?.querySelector<HTMLElement>('input:enabled, select:enabled, button:enabled')?.focus({ preventScroll: true });
  }, [page, target]);

  useEffect(() => {
    if (!open) return undefined;
    if (!engineAvailable) {
      setCfg({});
      setUnsupported(true);
      return undefined;
    }
    let current=true;
    setCfg(null); setUnsupported(false);
    void configGet().then((value) => {
      if(!current)return;
      setUnsupported(Object.keys(value).length === 0);
      confirmedConfig.current = value;
      setCfg(value);
      if (typeof value.reducedMotion === 'boolean') applyMotionPreference(value.reducedMotion);
    }).catch(()=>{if(current){setCfg({});setUnsupported(true);}});
    return()=>{current=false;};
  }, [open, configGet, engineAvailable, projectRoot]);

  useEffect(() => () => {
    debounceRef.current.forEach((timer) => clearTimeout(timer));
    debounceRef.current.clear();
  }, []);

  const apply = (key: keyof EngineConfig, value: unknown, debounceMs = 0): void => {
    setSaveError('');
    setSaveState('pending');
    const token = Symbol();
    const owner = generation.current;
    saves.current.set(key, token);
    setCfg((current) => ({ ...(current ?? {}), [key]: value }) as EngineConfig);
    const timers = debounceRef.current;
    const previous = timers.get(key as string);
    if (previous) clearTimeout(previous);
    const save = (): void => {
      timers.delete(key as string);
      void configSet({ [key]: value } as EngineConfig).then((canonical) => {
        if (generation.current !== owner || saves.current.get(key) !== token) return;
        const effective = { [key]: canonical[key], settingSources: canonical.settingSources ?? confirmedConfig.current.settingSources };
        confirmedConfig.current = { ...confirmedConfig.current, ...effective };
        setCfg(current => ({ ...current, ...effective }));
        saves.current.delete(key);
        if (saves.current.size === 0) setSaveState('saved');
        if (key === 'reducedMotion') applyMotionPreference(Boolean(canonical[key]));
      }).catch(async () => {
        const effective = await configGet().catch(() => confirmedConfig.current);
        if (generation.current !== owner || saves.current.get(key) !== token) return;
        saves.current.delete(key);
        setCfg(current => ({ ...current, [key]: effective[key] }));
        if (!saves.current.size) setSaveState('idle');
        setSaveError('Could not save the change. Try again.');
      });
    };
    if (debounceMs > 0) timers.set(key as string, setTimeout(save, debounceMs)); else save();
  };

  const q = search.trim().toLowerCase();
  const matches = (value: string): boolean => q.split(/\s+/).every(term => value.toLowerCase().includes(term));
  const currentPage = PAGES.find((entry) => entry.id === page) ?? PAGES[0];
  const currentGroup = NAV_GROUPS.find(group => group.pages.includes(page));
  const results = q ? PAGES.flatMap(entry => {
    const items = entry.items.filter(item => matches(`${item.label} ${item.desc}`));
    const sections = `${entry.label} ${entry.subtitle} ${SEARCH_TERMS[entry.id] ?? ''}`;
    return items.length || matches(sections) ? [{ entry, items }] : [];
  }) : [];
  const showPage = (id: PageId, setting?: keyof EngineConfig): void => {
    setPage(id);
    setSearch('');
    setShowMedia(false);
    setTarget(setting);
  };
  const rows = (items: Item[]) => items.map(item => (
    <SettingRow key={item.key} item={item} cfg={cfg ?? {}} onApply={apply}
      highlighted={target === item.key} disabled={unsupported || !cfg} enforced={item.key === 'sandboxBash' && Boolean(projectRoot)} />
  ));
  const engineHint = unsupported && <p role="status" className="settings-message">Open a project with a ready engine to change these settings.</p>;

  let content: React.ReactNode;
  switch (page) {
    case 'providers':
      content = <>
        <ProviderKeySummary />
        <ActionCard icon={<KeyRound size={18} />} title="Provider connections"
          description="Add API keys and manage provider pools. Saved credentials are protected by macOS Keychain."
          action="Manage providers" onClick={onOpenProviders} />
      </>;
      break;
    case 'model': {
      const [reasoning, toolContext, ...advanced] = currentPage.items;
      content = <>
        <ActionCard icon={<Cpu size={18} />} title={cfg?.model || 'Current chat model'}
          description={cfg?.model ? 'Used for new chat and coding requests.' : engineAvailable
            ? (cfg ? 'Choose a model from your provider.' : 'Loading model…') : 'Open a project to choose a chat model.'}
          action="Choose model" onClick={engineAvailable && cfg?.settingSources?.model !== 'env' ? onOpenModels : undefined} />
        {engineHint}
        <ReflexChoices />
        <SettingsGroup title="Reasoning and context">{rows([reasoning, toolContext])}</SettingsGroup>
        <details className="settings-disclosure" open={advanced.some(item => item.key === target) || undefined}>
          <summary>Advanced model settings</summary>
          <div>{rows(advanced)}</div>
        </details>
        <details className="settings-disclosure" onToggle={event => setShowMedia(event.currentTarget.open)}>
          <summary>Image and video models</summary>
          {open && showMedia && <MediaModelSettings catalogGet={catalogGet} engineAvailable={engineAvailable} />}
        </details>
      </>;
      break;
    }
    case 'usage':
      content = <>
        {open && <TokenUsageSettings />}
        <details className="settings-disclosure" open={SPENDING_ITEMS.some(item => item.key === target) || undefined}>
          <summary>Dollar spending caps</summary>
          <div>{engineHint}{rows(SPENDING_ITEMS)}</div>
        </details>
        {notices.length > 0 && <SettingsGroup title="Usage estimates">
          {notices.map(notice => <p className="settings-message" key={notice.id}>{notice.text}</p>)}
        </SettingsGroup>}
      </>;
      break;
    case 'general': {
      const [notification, indexing, motion] = currentPage.items;
      content = <>
        <AppearanceSettings appearance={appearance} onAppearance={onAppearance} />
        {engineHint}
        <SettingsGroup title="Interface and notifications">{rows([motion, notification])}</SettingsGroup>
        <SettingsGroup title="Projects">{rows([indexing])}</SettingsGroup>
      </>;
      break;
    }
    case 'account':
      content = account ? <AccountDetails user={account} onSignedOut={onClose} /> : <p role="status" className="settings-message">Account details are unavailable.</p>;
      break;
    case 'shortcuts':
      content = <ShortcutSettings shortcut={quickShortcut ?? '⌘2'} available={quickShortcutAvailable} onOpenTask={onClose} />;
      break;
    case 'mobile':
      content = <MobileSettings />;
      break;
    case 'voice':
      content = <VoiceSettings />;
      break;
    case 'environment':
    case 'alchemist':
      content = <CapabilitySettings page={page} phase9={phase9}
        onOpenModels={engineAvailable ? onOpenModels : undefined} onOpenHealth={() => showPage('support')} />;
      break;
    case 'skills':
      content = open && <ExtensionMarket key={'skills:' + projectRoot} project={projectRoot} kind="skill" />;
      break;
    case 'mcp':
      content = open && <ExtensionMarket key={'mcp:' + projectRoot} project={projectRoot} kind="mcp" onInstalled={() => showPage('installed')} />;
      break;
    case 'installed':
      content = open && <React.Fragment key={'installed:' + projectRoot}>
        <McpSettings project={projectRoot} ready={engineAvailable} />
        <SkillsSettings root={projectRoot} />
      </React.Fragment>;
      break;
    case 'updates':
      content = open && <ExtensionMarket key={'updates:' + projectRoot} project={projectRoot} kind="updates" />;
      break;
    case 'support':
      content = <>
        <MachineDiagnostics phase9={phase9} notices={capabilityNotices} />
        <SettingsGroup title="Logging">{engineHint}{rows(currentPage.items)}</SettingsGroup>
      </>;
      break;
    case 'autonomy':
      content = <>
        {engineHint}
        <SettingsGroup title="Sub-agents">
          {rows(currentPage.items.slice(0, 1))}
          <WorkerLimit cfg={cfg ?? {}} disabled={unsupported || cfg?.subAgentsEnabled !== true}
            highlighted={target === 'maxSubAgents'} onChange={limit => apply('maxSubAgents', limit)} />
        </SettingsGroup>
        <details className="settings-disclosure" open={currentPage.items.slice(2, 5).some(item => item.key === target) || undefined}>
          <summary>Run budgets</summary>
          <div>{rows(currentPage.items.slice(2, 5))}</div>
        </details>
        <SettingsGroup title="Verification">{rows(currentPage.items.slice(5, 8))}</SettingsGroup>
        <SettingsGroup title="Git automation">{rows(currentPage.items.slice(8))}</SettingsGroup>
      </>;
      break;
    case 'safety':
      content = <>
        <p className="settings-message">Use the chat’s approval menu to change how that conversation asks for permission.</p>
        {engineHint}
        <SettingsGroup title="Approvals and impact">{rows(currentPage.items.slice(0, 2))}</SettingsGroup>
        <SettingsGroup title="Shell boundary">{rows(currentPage.items.slice(2))}</SettingsGroup>
      </>;
      break;
  }

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!value) onClose(); }}>
      <DialogContent aria-describedby={undefined} data-seed-trigger={startAtUsage ? USAGE_BUTTON_ID : PROFILE_BUTTON_ID}
        onOpenAutoFocus={event => {
          focusOwner.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          event.preventDefault();
          searchRef.current?.focus();
        }} onCloseAutoFocus={event => {
          const owner = focusOwner.current;
          if (owner?.isConnected && owner !== document.body) { event.preventDefault(); owner.focus(); }
        }} className="settings-shell flex h-[min(760px,calc(100vh-32px))] w-[min(980px,calc(100vw-32px))] max-w-none flex-row gap-0 overflow-hidden p-0">
        <nav className="settings-nav" aria-label="Settings sections">
          <div className="settings-nav-header">
            <div className="settings-nav-title"><Settings2 size={16} aria-hidden /> Settings</div>
            <div className="settings-search">
              <Search size={14} aria-hidden />
              <input ref={searchRef} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search settings" aria-label="Search settings" />
              {search && <button type="button" onClick={() => setSearch('')} aria-label="Clear search"><X size={13} aria-hidden /></button>}
            </div>
          </div>
          <div className="settings-nav-groups">
            {NAV_GROUPS.map(group => (
              <button key={group.label} type="button" className="settings-nav-item" data-reflex-nav={group.label} data-category={group.pages[0]}
                aria-current={!q && group === currentGroup ? 'true' : undefined}
                onClick={() => showPage(group === currentGroup ? page : group.pages[0])}>
                <span aria-hidden>{PAGES.find(entry => entry.id === group.pages[0])?.icon}</span>
                <span className="min-w-0 flex-1">{group.label}</span>
              </button>
            ))}
          </div>
          <ReflexShadow />
        </nav>

        <div className="settings-content">
          <header className="settings-heading">
            <span className="settings-page-icon" data-category={currentGroup?.pages[0]} aria-hidden>{q ? <Search size={21} /> : currentPage.icon}</span>
            <div className="min-w-0 flex-1">
              <DialogTitle>{q ? 'Search results' : currentPage.label}</DialogTitle>
              <p>{q ? `Matches for “${search.trim()}”` : currentPage.subtitle}</p>
            </div>
            {!q && <span className="settings-page-scope" title={PAGE_SCOPE[page]}>{PAGE_SCOPE[page]}</span>}
            <button onClick={onClose} title="Close" aria-label="Close settings" className="settings-close"><X size={17} aria-hidden /></button>
          </header>
          {!q && currentGroup && (
            <nav className="settings-subnav" aria-label={`${currentGroup.label} pages`}>
              {currentGroup.pages.map(id => (
                <button key={id} type="button" className="settings-subnav-item" data-reflex-nav={PAGES.find(entry => entry.id === id)?.label}
                  aria-current={page === id ? 'page' : undefined} onClick={() => showPage(id)}>
                  {PAGES.find(entry => entry.id === id)?.label}
                </button>
              ))}
            </nav>
          )}

          <div ref={contentRef} key={q ? 'search' : page} className="settings-page">
            {saveError && <p role="alert" className="settings-message text-rust">{saveError}</p>}
            <p role="status" className="settings-save-status">{saveState === 'pending' ? 'Saving changes…' : saveState === 'saved' && !saveError ? 'Changes saved' : ''}</p>
            {q ? (
              <div className="settings-search-results">
                {results.map(({ entry, items }) => <ActionCard key={entry.id} icon={entry.icon} title={entry.label}
                  description={items.length ? items.map(item => item.label).join(' · ') : entry.subtitle}
                  action="Open" onClick={() => showPage(entry.id, items[0]?.key)} />)}
                {results.length === 0 && <p role="status" className="settings-message">No settings match your search.</p>}
              </div>
            ) : content}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SettingsGroup({ title, children }: { title: string; children: React.ReactNode }): React.ReactElement {
  return <section className="settings-section" aria-label={title}>
    <h3>{title}</h3>
    <div className="settings-panel">{children}</div>
  </section>;
}

function AppearanceSettings({ appearance, onAppearance }: {
  appearance: Appearance; onAppearance: (value: Appearance) => void;
}): React.ReactElement {
  return <fieldset className="settings-section">
    <legend>Appearance</legend>
    <div className="settings-appearance">
      {APPEARANCES.map(option => (
        <label className="settings-theme" key={option.id}>
          <input className="sr-only" type="radio" name="settings-appearance" value={option.id}
            checked={option.id === appearance} onChange={() => onAppearance(option.id)} />
          <span className="settings-theme-preview" data-theme={option.id} aria-hidden>
            <span className="settings-theme-mini"><i /><i /><i /></span>
            <span className="settings-theme-check"><Check size={13} /></span>
          </span>
          <strong>{option.label}</strong>
        </label>
      ))}
    </div>
  </fieldset>;
}

// Leave a key for the parent where possible. A provider can still apply
// one shared rate limit to all its keys. This suggestion never changes policy.
export function suggestedWorkers(keys: number, hostLimit: number): number {
  return Math.max(1, Math.min(4, hostLimit, keys - 1));
}

function WorkerLimit({ cfg, disabled, highlighted, onChange }: {
  cfg: EngineConfig; disabled: boolean; highlighted: boolean; onChange: (limit: number) => void;
}) {
  const [pool, setPool] = useState<{ label: string; count: number }>();
  useEffect(() => {
    let live = true;
    void window.bimax.providers.credentialStatus().then(providers => {
      const active = providers.find(p => p.active);
      if (live && active) setPool({ label: active.label, count: active.keyCount });
    }).catch(() => { /* Manual selection remains available. */ });
    return () => { live = false; };
  }, []);
  const host = cfg.subAgentHostLimit ?? 4;
  const recommended = pool?.count ? suggestedWorkers(pool.count, host) : undefined;
  return <div className="settings-row" data-settings-match={highlighted || undefined}>
    <div className="settings-row-copy">
      <strong>Parallel workers</strong>
      <p>{recommended && pool ? `Recommended ${recommended} for ${pool.count} ${pool.label} ${pool.count === 1 ? 'key' : 'keys'}. ` : ''}
        {host < 4 ? `This session allows up to ${host}. ` : ''}Chats share capacity and provider limits.</p>
    </div>
    <div className="settings-control">
      <div role="group" aria-label="Maximum simultaneous sub-agents" className="flex gap-0.5 rounded-lg bg-well p-1">
        {[1, 2, 3, 4].map(limit => <button key={limit} type="button"
          aria-pressed={cfg.maxSubAgents === limit} disabled={disabled || cfg.settingSources?.maxSubAgents === 'env'}
          onClick={() => onChange(limit)} className={cn('size-7 rounded-md text-xs tabular-nums disabled:opacity-40',
            cfg.maxSubAgents === limit ? 'bg-ink text-bg' : 'text-dim hover:bg-hover hover:text-ink')}>{limit}</button>)}
      </div>
    </div>
  </div>;
}

function ProviderKeySummary(): React.ReactElement {
  type CredentialStatus = Awaited<ReturnType<typeof window.bimax.providers.credentialStatus>>[number];
  const [providers, setProviders] = useState<CredentialStatus[] | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void window.bimax.providers.credentialStatus().then(value => {
      if (live) setProviders(value.filter(provider => provider.keyCount > 0));
    }).catch(() => { if (live) setProviders(null); });
    return () => { live = false; };
  }, [attempt]);

  return <SettingsGroup title="Saved provider keys">
    {providers?.length ? <dl>{providers.map(provider => <div className="settings-data-row" key={provider.name}>
      <dt>{provider.label}{provider.active && <span className="settings-tag">Active provider</span>}</dt>
      <dd>{provider.keyCount} {provider.keyCount === 1 ? 'key' : 'keys'}</dd>
    </div>)}</dl> : <p role="status" className="settings-message">
      {providers === undefined ? 'Loading saved provider keys…'
        : providers === null ? 'Saved provider keys could not be loaded.' : 'No provider keys are saved on this Mac.'}
    </p>}
    {providers === null && <Button className="m-3 mt-0" variant="outline" size="sm" onClick={() => {
      setProviders(undefined);
      setAttempt(attempt + 1);
    }}>Retry</Button>}
  </SettingsGroup>;
}

function ShortcutSettings({ shortcut, available, onOpenTask }: { shortcut: string; available: boolean; onOpenTask: () => void }): React.ReactElement {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState(false);
  async function startTask(): Promise<void> {
    setOpening(true);
    setError(false);
    try {
      if (await window.bimax.threads.startInFolder()) onOpenTask();
    } catch {
      setError(true);
    } finally {
      setOpening(false);
    }
  }

  const shortcuts = (entries: [string, string][]) => <dl className="settings-shortcuts">
    {entries.map(([label, key]) => <div className="settings-data-row" key={label}>
      <dt>{label}</dt><dd>{[...key].map((symbol, index) => <kbd key={index}>{symbol}</kbd>)}</dd>
    </div>)}
  </dl>;
  return <>
    <SettingsGroup title="Workspace">{shortcuts([['Open project', '⌘O'], ['New chat', '⌘N'], ['Workspace', '⇧⌘H']])}</SettingsGroup>
    <SettingsGroup title="Navigation">{shortcuts([['Search commands', '⌘K'], ['Settings', '⌘,']])}</SettingsGroup>
    <SettingsGroup title="Quick task bar">
      {shortcuts([['Show quick task bar', shortcut]])}
      <div className="settings-message flex flex-wrap items-center gap-3">
    {!available && <p role="status">{shortcut} is in use by another app. Choose a shortcut from the Bimax menu bar.</p>}
    <Button variant="outline" size="sm" onClick={() => void startTask()} disabled={opening}>
      {opening ? 'Choosing a folder…' : 'Start a task in a folder'}
    </Button>
    {error && <p role="alert">Could not open the folder picker. Try again.</p>}
      </div>
      {available && <div className="px-4 pb-3"><QuickBarLesson shortcut={shortcut} /></div>}
    </SettingsGroup>
  </>;
}

function MediaModelSettings({ catalogGet, engineAvailable }: { catalogGet: (refresh?: boolean) => Promise<EngineCatalog>; engineAvailable: boolean }) {
  const [catalog, setCatalog] = useState<EngineCatalog | null>(null);
  const [selected, setSelected] = useState<MediaModels | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    void window.bimax.providers.mediaModels().then(value => { if (current) setSelected(value); })
      .catch(() => { if (current) setError('Could not load generation preferences.'); });
    if (engineAvailable) void catalogGet(true).then(value => { if (current) setCatalog(value); }).catch(() => {});
    return () => { current = false; };
  }, [catalogGet, engineAvailable]);

  const provider = catalog?.providers.find(entry => entry.active);

  async function change(kind: MediaKind, id: string) {
    if (id && !provider) return;
    setError('');
    setSaving(true);
    const model = id && provider ? { id, provider: provider.name } : null;
    try {
      if (!await window.bimax.providers.setMediaModel(kind, model)) throw new Error('save failed');
      setSelected(value => ({ ...value, [kind]: model ?? undefined }));
    } catch {
      setError('Could not save the generation preference.');
    } finally {
      setSaving(false);
    }
  }

  return <section className="my-4 rounded-xl border border-line px-4 py-3" aria-label="Media generation">
    <h3 className="text-[13px] font-medium text-ink">Media generation</h3>
    <p className="mt-1 text-[11px] text-dim">Save optional model choices for future generation support.</p>
    {(['image', 'video'] as const).map(kind => {
      const saved = selected?.[kind];
      const models = catalog?.models.filter(m => m.served && mediaKind(m.id) === kind) ?? [];
      const available = saved?.provider === provider?.name && models.some(m => m.id === saved?.id);
      return <label key={kind} className="mt-3 flex items-center justify-between gap-3 text-xs text-ink">
        <span>{kind === 'image' ? 'Image generation' : 'Video generation'}</span>
        <select className="w-1/2 min-w-0 rounded-lg border border-line bg-well px-2 py-1.5" disabled={selected === null || saving}
          value={saved ? (available ? saved.id : ':saved') : ''} onChange={event => void change(kind, event.target.value)}>
          <option value="">None</option>
          {saved && !available && <option value=":saved" disabled>{saved.id} ({saved.provider})</option>}
          {models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
        </select>
      </label>;
    })}
    {error && <p role="status" className="mt-2 text-xs text-amber">{error}</p>}
  </section>;
}

function CapabilitySettings({ page, phase9, onOpenModels, onOpenHealth }: {
  page: 'environment' | 'alchemist'; phase9: Phase9View; onOpenModels?: () => void; onOpenHealth: () => void;
}): React.ReactElement {
  /*
   * This page used to describe BrowserTool — "stable indexed targets, screenshots, downloads,
   * assertions and page-health evidence" — and a "managed Puppeteer browser". Neither exists:
   * src/browser/ was deleted in the 2026-09-02 code-only reset and no browser tool is registered.
   * What DOES exist is the embedded research browser you drive yourself, which lives entirely in
   * the app's main process (embedded.browser.manager.ts) and never involved the engine at all.
   * Every claim below is checked against that implementation.
   */
  /*
   * Fix list item 18: "Environment map · Open Environment" and "Measured experiment pipeline · Open
   * Alchemist" were cards drawn as buttons with nowhere to go — the lanes they named no longer exist,
   * so they read as broken. The pages now show what those lanes would have shown: the inventory itself,
   * read-only, from the same snapshot the hero counts.
   */
  if (page === 'environment') {
    const tools = phase9.environment?.tools ?? [];
    const ready = tools.filter((tool) => tool.state === 'ready').length;
    return <div className="settings-stack"><CapabilityHero icon={<TerminalSquare size={18} />} title={phase9.environment ? `${ready} of ${tools.length} developer tools found` : 'Checking developer tools…'} description="Runtimes, package managers, SDKs and local services available to Bimax." />
      <CapabilityList title="Tools on this Mac" empty={phase9.environment ? 'No tools were found.' : 'Reading the inventory…'}
        rows={tools.map((tool) => ({ key: tool.id, name: tool.label, value: tool.state === 'ready' ? tool.version ?? 'found' : tool.state === 'missing' ? 'not found' : 'not checked', ok: tool.state === 'ready', title: tool.executable ?? tool.note }))} />
      {phase9.environment?.declarations.length ? <CapabilityList title={`Declared by ${phase9.environment.projectName}`} empty=""
        rows={phase9.environment.declarations.map((declaration) => ({ key: declaration.file, name: declaration.file, value: declaration.ecosystem, ok: true }))} /> : null}
    </div>;
  }
  const alchemist = phase9.alchemist;
  const ready = alchemist?.backends.filter((backend) => backend.state === 'ready').length ?? 0;
  return <div className="settings-stack"><CapabilityHero icon={<FlaskConical size={18} />} title={alchemist ? `${ready} local model backends ready` : 'Checking local model backends…'} description="Detects MLX, Core ML Tools, llama.cpp and Ollama without installing or running models." />
    <CapabilityList title="Backends" empty={alchemist ? 'No backend was found.' : 'Reading the inventory…'}
      rows={(alchemist?.backends ?? []).map((backend) => ({ key: backend.id, name: backend.label, value: backend.state === 'ready' ? backend.version ?? 'found' : backend.state === 'missing' ? 'not found' : 'not checked', ok: backend.state === 'ready', title: backend.role }))} />
    {alchemist?.workflows.length ? <CapabilityList title="Experiment steps" empty=""
      rows={alchemist.workflows.map((workflow) => ({ key: workflow.id, name: workflow.label, value: workflow.available ? 'available' : 'unavailable', ok: workflow.available, title: workflow.detail }))} /> : null}
    <ActionCard icon={<Cpu size={16} />} title="Chat model" description="Choose a model from the connected provider." action="Choose model" onClick={onOpenModels} />
    <ActionCard icon={<Shield size={16} />} title="Isolation boundary" description="Model transforms require isolated workers and immutable artifacts. Unsafe pickle input is refused." action="Open support" onClick={onOpenHealth} />
  </div>;
}

function CapabilityHero({ icon, title, description }: { icon: React.ReactNode; title: string; description: string }): React.ReactElement {
  return <section className="settings-capability-hero"><span className="settings-capability-icon" aria-hidden>{icon}</span>
    <div className="min-w-0"><h3>{title}</h3><p>{description}</p></div>
  </section>;
}

/**
 * A read-only inventory: one row per thing found, its version or why it has none. State is in the words
 * as well as the dot (fix list item 42: never status by colour alone).
 */
function CapabilityList({ title, rows, empty }: {
  title: string; empty: string;
  rows: { key: string; name: string; value: string; ok: boolean; title?: string }[];
}): React.ReactElement {
  return <SettingsGroup title={title}>
    {rows.length === 0 ? <p className="settings-message" role="status">{empty}</p> : <ul>
      {rows.map((row) => <li className="settings-data-row" key={row.key} title={row.title}>
        <span className={cn('status-dot', row.ok && 'status-dot--ready')} aria-hidden />
        <span className="min-w-0 flex-1 break-words text-ink">{row.name}</span>
        <span className="settings-inventory-value">{row.value}</span>
      </li>)}
    </ul>}
  </SettingsGroup>;
}

/**
 * A capability card. `onClick` is optional: some capabilities are described here but have no lane
 * to open any more, and a button that navigates nowhere is worse than a plain statement — so
 * without a handler the card renders as static prose and drops its action affordance entirely.
 */
function ActionCard({ icon, title, description, action, onClick }: { icon: React.ReactNode; title: string; description: string; action: string; onClick?: () => void }): React.ReactElement {
  const body = (
    <>
      <span className="settings-capability-icon" aria-hidden>{icon}</span>
      <span className="min-w-0 flex-1 text-left"><strong>{title}</strong><small>{description}</small></span>
      {onClick ? <span className="settings-action-label">{action}<ArrowRight size={13} aria-hidden /></span> : null}
    </>
  );
  // Static: no pointer, no hover lift — a card that responds to the pointer promises a click (item 18).
  if (!onClick) return <div className="settings-action-card settings-action-card--static">{body}</div>;
  return <button onClick={onClick} className="settings-action-card pressable">{body}</button>;
}

function SettingRow({ item, cfg, onApply, highlighted, disabled, enforced }: { item: Item; cfg: EngineConfig; onApply: (key: keyof EngineConfig, value: unknown, debounceMs?: number) => void; highlighted: boolean; disabled: boolean; enforced: boolean }): React.ReactElement {
  const value = enforced || cfg[item.key];
  const source = cfg.settingSources?.[item.key];
  const locked = enforced || source === 'env';
  const scope = enforced ? 'Enforced for project shells' : source === 'env' ? 'Set at launch' : source === 'global' ? 'Saved on this Mac'
    : source === 'project' ? 'Saved for this project' : source === 'default' ? 'Default on this Mac' : undefined;
  const descriptionId = React.useId();
  return <div className="settings-row" data-settings-match={highlighted || undefined}>
    <div className="settings-row-copy"><strong>{item.label}</strong><p id={descriptionId}>{item.desc}{scope && <small className="settings-row-scope">{scope}</small>}</p></div>
    <div className="settings-control">
      {item.control.kind === 'toggle' && <Toggle disabled={disabled || locked} checked={Boolean(value)}
        onChange={next => onApply(item.key, next)} label={item.label} descriptionId={descriptionId} />}
      {item.control.kind === 'select' && <div className="relative">
        <select disabled={disabled || locked} value={String(value ?? item.control.options[0].value)}
          onChange={event => onApply(item.key, event.target.value)} aria-label={item.label}
          aria-describedby={descriptionId} className="settings-select">
          {item.control.options.map(option => <option key={option.value} value={option.value} className="bg-raise">{option.label}</option>)}
        </select>
        <ChevronDown size={12} aria-hidden className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-faint" />
      </div>}
      {item.control.kind === 'number' && <input type="number" disabled={disabled || locked}
        value={value === undefined || value === null ? '' : Number(value)} min={item.control.min} max={item.control.max}
        step={item.control.step} placeholder={item.control.placeholder} aria-label={item.label} aria-describedby={descriptionId}
        onChange={event => onApply(item.key, numberSetting(event.target.value, item.control.kind === 'number' && item.control.emptyUnset === true), 600)}
        className="settings-input w-32 text-right" />}
    </div>
  </div>;
}

/**
 * What a number field saves. An empty field is 0, except where 0 means something else — a spending cap of 0 is "no
 * cap" (N6) — and there an empty field is null, so the default applies instead of the limit silently disappearing.
 */
export function numberSetting(text: string, emptyUnset: boolean): number | null {
  return text === '' ? (emptyUnset ? null : 0) : Number(text);
}

function Toggle({ checked, onChange, label, descriptionId, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: string; descriptionId: string; disabled: boolean }): React.ReactElement {
  return <button type="button" role="switch" disabled={disabled} aria-checked={checked} aria-label={label}
    aria-describedby={descriptionId} onClick={() => onChange(!checked)} className="settings-toggle"><span /></button>;
}
