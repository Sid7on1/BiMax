import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, KeyRound, Loader, Plus, RefreshCw, Search, TriangleAlert, X } from 'lucide-react';
import { isChatModel } from '../../../shared/media.models';
import { cn } from '../lib/cn';
import { LocalModels } from './LocalModels';
import type { EngineConfig, EngineCatalog, ProviderEntry } from '../protocol';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';

export function ModelDialog({
  open, onClose, configGet, configSet, catalogGet, engineReady, openProviders = false,
}: {
  open: boolean;
  onClose: () => void;
  configGet: () => Promise<EngineConfig>;
  configSet: (patch: EngineConfig) => Promise<EngineConfig>;
  catalogGet: (refresh?: boolean) => Promise<EngineCatalog>;
  engineReady: boolean;
  openProviders?: boolean;
}): React.ReactElement {
  const [current, setCurrent] = useState('');
  const [catalog, setCatalog] = useState<EngineCatalog | null>(null);
  const [search, setSearch] = useState('');
  const [providers, setProviders] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    setError('');
    try {
      const [next, config] = await Promise.all([catalogGet(true), configGet()]);
      if (id !== request.current) return;
      setCatalog(next);
      setCurrent(config.model ?? '');
    } catch {
      if (id === request.current) {
        setCatalog(null);
        setError('Could not load the provider’s models.');
      }
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [catalogGet, configGet]);

  useEffect(() => {
    if (!open) return;
    setProviders(openProviders);
    setSearch('');
    setCatalog(null);
    setCurrent('');
    setError('');
    setNotice('');
  }, [open, openProviders]);

  useEffect(() => {
    if (!open || !engineReady) return;
    void refresh();
    return () => { request.current++; };
  }, [open, engineReady, refresh]);

  async function afterProviderChange(action: Promise<{ ok: boolean; error?: string }>, success: string) {
    setError('');
    setNotice('');
    const result = await action.catch(() => ({ ok: false, error: 'Could not update the provider.' }));
    if (!result.ok) {
      setError(result.error || 'Could not update the provider.');
      throw new Error(result.error);
    }
    if (!await window.bimax.getProject()) {
      setNotice(success);
      return;
    }
    setCatalog(null);
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const status = await window.bimax.supervisor.getStatus().catch(() => null);
      if (status?.phase === 'ready' || status?.phase === 'degraded') break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    await refresh();
  }

  async function apply(id: string) {
    setError('');
    setSaving(true);
    try {
      const config = await configSet({ model: id });
      if (config.model) setCurrent(config.model);
      if (config.model !== id) setError('The engine could not apply this model.');
    } catch {
      setError('The engine could not apply this model.');
    } finally {
      setSaving(false);
    }
  }

  const activeProvider = catalog?.providers.find(provider => provider.active);
  const available = (catalog?.models ?? []).filter(model => model.served && isChatModel(model.id));
  const query = search.trim().toLowerCase();
  const models = available
    .filter(model => `${model.label} ${model.id}`.toLowerCase().includes(query))
    .sort((a, b) => Number(b.id === current) - Number(a.id === current) || a.label.localeCompare(b.label));
  const selectedLabel = catalog?.models.find(model => model.id === current)?.label ?? current;
  const missing = !!current && !!catalog && !catalog.error && !available.some(model => model.id === current);

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!value) onClose(); }}>
      <DialogContent motion="seeded" className="flex h-[min(620px,calc(100vh-40px))] w-[min(540px,calc(100vw-32px))] max-w-none flex-col gap-0 overflow-hidden p-0">
        <header className="flex items-center gap-2 border-b border-line px-5 py-3.5">
          {providers && <button aria-label="Back to models" onClick={() => setProviders(false)} className="rounded-md p-1.5 text-dim hover:bg-well hover:text-ink"><ChevronLeft size={15} /></button>}
          <DialogTitle className="min-w-0 flex-1 text-[15px] font-semibold">{providers ? 'Providers' : 'Choose a model'}</DialogTitle>
          {!providers && <button onClick={() => setProviders(true)} className="rounded-md px-2 py-1.5 text-xs text-dim hover:bg-well hover:text-ink" aria-label="Manage providers">{activeProvider?.label || 'Providers'}</button>}
          <button aria-label="Refresh models" disabled={!engineReady || loading || saving} onClick={() => void refresh()} className="rounded-md p-2 text-dim hover:bg-well hover:text-ink disabled:opacity-50">
            <RefreshCw size={14} className={cn(loading && 'animate-spin')} />
          </button>
        </header>
        {!providers && (
          <div className="border-b border-line px-5 py-3">
            {current && <p className="mb-2.5 truncate text-xs text-dim" title={current}>Current model <span className="ml-1 font-medium text-ink">{selectedLabel}</span></p>}
            <label className="flex items-center gap-2 rounded-lg border border-line bg-well px-3 focus-within:border-ember/60">
              <Search size={14} className="shrink-0 text-faint" aria-hidden />
              <input aria-label="Search models" placeholder="Search models" value={search} onChange={(event) => setSearch(event.target.value)}
                className="h-9 min-w-0 flex-1 bg-transparent text-xs text-ink outline-none placeholder:text-faint" />
              {search && <button aria-label="Clear search" onClick={() => setSearch('')} className="text-dim hover:text-ink"><X size={13} /></button>}
            </label>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={loading}>
          {providers ? <ProviderPane
            catalog={catalog}
            engineReady={engineReady}
            onApply={(input) => afterProviderChange(window.bimax.providers.configure(input), 'Provider saved. Open a project to choose a model.')}
            onRemoveKey={(input) => afterProviderChange(window.bimax.providers.removeKey(input), 'API key removed.')}
            onPickModel={apply}
          /> : <div className="px-3 py-2">
            {models.map(model => (
              <button key={model.id} type="button" disabled={!engineReady || loading || saving} aria-pressed={model.id === current}
                onClick={() => void apply(model.id)} title={model.id}
                className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-well focus-visible:outline-2 focus-visible:outline-ember disabled:opacity-50', model.id === current && 'bg-well')}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink">{model.label}</span>
                  {model.id !== model.label && <span className="block truncate font-mono text-[11px] text-dim">{model.id}</span>}
                </span>
                {model.id === current && <Check size={15} className="shrink-0 text-ember" aria-hidden />}
              </button>
            ))}
            {models.length === 0 && <p className="px-3 py-8 text-center text-xs text-dim">
              {!engineReady ? 'Waiting for the project engine…' : loading ? 'Fetching models…' : catalog?.error ? 'The provider’s model list is unavailable.' : query ? 'No matching models.' : 'No chat models available.'}
            </p>}
          </div>}
        </div>
        <footer className="flex items-center gap-3 border-t border-line px-5 py-3">
          <div className="min-w-0 flex-1 text-[11px] text-dim" role="status">
            {error || (catalog?.error ? 'Check the provider connection and refresh.' : loading ? 'Refreshing from the provider…' : saving ? 'Applying model…' : missing ? 'The provider no longer lists the current model.' : !providers && catalog ? `${available.length} chat models` : notice)}
          </div>
          <button onClick={onClose} className="pressable rounded-lg bg-ember px-3.5 py-1.5 text-xs font-semibold text-bg hover:bg-ember-bright">Done</button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

type CredentialStatus = Awaited<ReturnType<typeof window.bimax.providers.credentialStatus>>[number];

function ProviderPane({
  catalog, engineReady,
  onApply,
  onRemoveKey,
  onPickModel,
}: {
  catalog: EngineCatalog | null;
  engineReady: boolean;
  onApply: (input: { name: string; baseURL?: string; apiKey?: string; rpm?: number }) => Promise<void>;
  onRemoveKey: (input: { name: string; index: number }) => Promise<void>;
  onPickModel: (id: string) => Promise<void>;
}): React.ReactElement {
  const [busy, setBusy] = useState<string | null>(null);
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const [keyValue, setKeyValue] = useState('');
  const [baseURL, setBaseURL] = useState('');
  const [rpm, setRpm] = useState('');
  const [credentialStatus, setCredentialStatus] = useState<CredentialStatus[]>([]);

  const refreshStatus = useCallback(async () => {
    setCredentialStatus(await window.bimax.providers.credentialStatus().catch(() => []));
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [catalog, refreshStatus]);

  const run = useCallback(
    async (input: { name: string; baseURL?: string; apiKey?: string; rpm?: number }, keepOpen = false) => {
      setBusy(input.name);
      try {
        await onApply(input);
        await refreshStatus();
        setKeyValue('');
        if (!keepOpen) {
          setKeyFor(null);
          setBaseURL('');
          setRpm('');
        }
      } catch {
        // The dialog shows the provider error and keeps unsaved input available.
      } finally {
        setBusy(null);
      }
    },
    [onApply, refreshStatus],
  );

  const remove = useCallback(
    async (name: string, index: number) => {
      setBusy(name);
      try {
        await onRemoveKey({ name, index });
        await refreshStatus();
      } catch {
        // The dialog shows the provider error and keeps unsaved input available.
      } finally {
        setBusy(null);
      }
    },
    [onRemoveKey, refreshStatus],
  );

  const localProviders: ProviderEntry[] = credentialStatus.map(status => ({
    ...status,
    baseURL: '',
  }));
  const rows = (catalog?.providers.length ? catalog.providers : localProviders).map((provider) => {
    const secure = credentialStatus.find((item) => item.name === provider.name);
    // The engine counts every key it loaded (Keychain and ~/.breakglass/.env); Keychain lists its own.
    const keyCount = Math.max(provider.keyCount || 0, secure?.keyCount || 0);
    return {
      ...provider,
      hasKey: provider.hasKey || !!secure?.hasKey,
      keyCount,
      active: secure?.active || provider.active,
      secure,
    };
  });

  return (
    <div className="px-5 py-4">
      <div className="mb-3">
        <LocalModels
          canUse={engineReady}
          onUse={async ({ baseURL, model }: { baseURL: string; model: string }) => {
            // A local OpenAI-compatible server is just a provider with a base URL. Reuse the same
            // path a hosted provider takes so there is one code path, not a parallel "local mode".
            await onApply({ name: 'openai', baseURL });
            await onPickModel(model);
          }}
        />
      </div>

      <h3 className="mb-1 text-xs font-semibold">Use a provider API key</h3>
      <p className="mb-2 text-[11.5px] leading-relaxed text-dim">
        Add a key or use one you already saved. Saved keys are protected by macOS Keychain.
      </p>
      <div className="flex flex-col gap-1.5">
        {rows.map((provider) => (
          <ProviderRow
            key={provider.name}
            provider={provider}
            secure={provider.secure}
            busy={busy === provider.name}
            expanded={keyFor === provider.name}
            keyValue={keyValue}
            baseURL={baseURL}
            rpm={rpm}
            onKeyValue={setKeyValue}
            onBaseURL={setBaseURL}
            onRpm={setRpm}
            onExpand={() => {
              setKeyFor(keyFor === provider.name ? null : provider.name);
              setKeyValue('');
              setBaseURL(provider.secure?.baseURL ?? '');
              setRpm(provider.secure?.rpm !== undefined ? String(provider.secure.rpm) : '');
            }}
            onUse={() => void run({ name: provider.name })}
            onSave={() => {
              const limit = rpm.trim() === '' ? undefined : Number(rpm);
              void run(
                {
                  name: provider.name,
                  ...(keyValue.trim() ? { apiKey: keyValue } : {}),
                  ...(baseURL.trim() !== (provider.secure?.baseURL ?? '') ? { baseURL: baseURL.trim() } : {}),
                  ...(limit !== undefined && Number.isInteger(limit) && limit >= 0 ? { rpm: limit } : {}),
                },
                true,
              );
            }}
            onRemoveKey={(index) => void remove(provider.name, index)}
          />
        ))}
      </div>

      {catalog?.error && <Note tone="amber">{catalog.error}</Note>}
    </div>
  );
}

function ProviderRow({
  provider,
  secure,
  busy,
  expanded,
  keyValue,
  baseURL,
  rpm,
  onKeyValue,
  onBaseURL,
  onRpm,
  onExpand,
  onUse,
  onSave,
  onRemoveKey,
}: {
  provider: ProviderEntry;
  secure?: CredentialStatus;
  busy: boolean;
  expanded: boolean;
  keyValue: string;
  baseURL: string;
  rpm: string;
  onKeyValue: (value: string) => void;
  onBaseURL: (value: string) => void;
  onRpm: (value: string) => void;
  onExpand: () => void;
  onUse: () => void;
  onSave: () => void;
  onRemoveKey: (index: number) => void;
}): React.ReactElement {
  const saved = secure?.keyHints ?? [];
  const fromEnvFile = Math.max(0, provider.keyCount - saved.length);
  const rpmValid = rpm.trim() === '' || (/^\d+$/.test(rpm.trim()) && Number(rpm) <= 100_000);
  const canSave = !busy && rpmValid && (keyValue.trim() !== '' || rpm.trim() !== '' || baseURL.trim() !== (secure?.baseURL ?? ''));
  const summary = secure?.storage === 'unavailable' ? 'Saved credentials unavailable' : provider.hasKey
    ? `Key pool · ${provider.keyCount} key${provider.keyCount === 1 ? '' : 's'}${
        secure?.rpm ? ` · ${secure.rpm}/min each` : ''
      }`
    : 'No keys connected';
  return (
    <div
      className={cn(
        'rounded-lg border transition-colors',
        provider.active ? 'border-ember/60 bg-ember/[0.06]' : 'border-line',
      )}
    >
      <div className="flex items-center gap-3 px-3 py-2.5">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
            {provider.label}
            {provider.active && <Pill tone="ember">active</Pill>}
          </span>
          <span className="truncate text-[10.5px] text-faint">{summary}</span>
        </span>
        <button
          onClick={onExpand}
          aria-label={`${provider.label} keys`}
          aria-expanded={expanded}
          className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] text-dim transition-colors hover:bg-well hover:text-ink"
        >
          {provider.hasKey ? <KeyRound size={12} aria-hidden /> : <Plus size={12} aria-hidden />}
          <span>{provider.hasKey ? 'Manage keys' : 'Add key'}</span>
        </button>
        {!provider.active && provider.hasKey && (
          <button
            onClick={onUse}
            disabled={busy}
            className="shrink-0 cursor-pointer rounded-lg border border-line px-2.5 py-1.5 text-[11.5px] text-dim transition-colors hover:border-ember/50 hover:text-ink disabled:opacity-50"
          >
            {busy ? <Loader size={11} className="animate-spin" /> : 'Use'}
          </button>
        )}
      </div>

      {expanded && (
        <div className="border-t border-line px-3 py-2.5">
          {saved.length > 0 && (
            <ul className="mb-2 flex flex-col gap-1" aria-label={`Saved ${provider.label} keys`}>
              {saved.map((hint, index) => (
                <li key={`${hint}-${index}`} className="flex items-center gap-2 text-[11px] text-dim">
                  <KeyRound size={10} className="text-faint" />
                  <span className="flex-1 font-mono">
                    Key {index + 1} <span className="text-faint">{hint}</span>
                  </span>
                  <button
                    onClick={() => onRemoveKey(index)}
                    disabled={busy}
                    aria-label={`Remove key ${index + 1}`}
                    className="cursor-pointer rounded-md px-1.5 py-0.5 text-faint transition-colors hover:bg-well hover:text-ink disabled:opacity-40"
                  >
                    <X size={11} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {fromEnvFile > 0 && (
            <p className="mb-2 text-[10.5px] text-faint">
              {fromEnvFile} more key{fromEnvFile === 1 ? '' : 's'} from {provider.apiKeyEnv} in ~/.breakglass/.env
            </p>
          )}
          <label className="block text-[11px] text-dim">
            {saved.length ? 'Add more API keys' : 'Add API keys'}
            <textarea
              value={keyValue}
              rows={keyValue.includes('\n') ? 3 : 1}
              spellCheck={false}
              autoComplete="off"
              placeholder={provider.apiKeyEnv}
              onChange={(event) => onKeyValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || !keyValue.includes('\n')) && canSave && !event.shiftKey) {
                  event.preventDefault();
                  onSave();
                }
              }}
              className="mt-1 w-full resize-none rounded-lg border border-line bg-well px-2.5 py-1.5 font-mono text-[11.5px] text-ink outline-none [-webkit-text-security:disc] placeholder:text-faint focus:border-ember/60"
            />
          </label>
          <p className="mt-1 text-[11px] leading-relaxed text-dim">
            Use one key per line. The provider sets account quotas and the model’s context limit.
          </p>
          <div className="mt-2 flex items-end gap-2">
            <label className="flex w-36 flex-col text-[10.5px] text-faint">
              Requests / min per key
              <input
                inputMode="numeric"
                value={rpm}
                placeholder="Provider default"
                onChange={(event) => onRpm(event.target.value)}
                aria-invalid={!rpmValid}
                className={cn(
                  'mt-1 rounded-lg border bg-well px-2.5 py-1.5 font-mono text-[11.5px] text-ink outline-none placeholder:text-faint focus:border-ember/60',
                  rpmValid ? 'border-line' : 'border-amber',
                )}
              />
            </label>
            <label className="flex min-w-0 flex-1 flex-col text-[10.5px] text-faint">
              Custom HTTPS endpoint <span className="sr-only">(optional)</span>
              <input
                type="url"
                value={baseURL}
                spellCheck={false}
                placeholder={provider.baseURL || 'https://api.example.com/v1'}
                onChange={(event) => onBaseURL(event.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-well px-2.5 py-1.5 font-mono text-[11.5px] text-ink outline-none placeholder:text-faint focus:border-ember/60"
              />
            </label>
            <button
              onClick={onSave}
              disabled={!canSave}
              className="shrink-0 cursor-pointer rounded-lg bg-ember px-2.5 py-1.5 text-[11.5px] font-semibold text-bg transition-colors hover:bg-ember-bright disabled:opacity-40"
            >
              {busy ? <Loader size={11} className="animate-spin" /> : 'Save & use'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Pill({
  children,
  tone = 'line',
}: {
  children: React.ReactNode;
  tone?: 'line' | 'amber' | 'ember';
}): React.ReactElement {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[9.5px] font-medium',
        tone === 'amber'
          ? 'bg-amber/15 text-amber'
          : tone === 'ember'
            ? 'bg-ember/20 text-ember'
            : 'bg-well text-faint',
      )}
    >
      {children}
    </span>
  );
}

function Note({ children, tone }: { children: React.ReactNode; tone: 'amber' | 'moss' | 'faint' }): React.ReactElement {
  return (
    <p
      className={cn(
        'mt-1 flex items-center gap-1.5 text-[11px]',
        tone === 'amber' ? 'text-amber' : tone === 'moss' ? 'text-moss' : 'text-faint',
      )}
    >
      {tone === 'amber' && <TriangleAlert size={11} className="shrink-0" />}
      {children}
    </p>
  );
}
