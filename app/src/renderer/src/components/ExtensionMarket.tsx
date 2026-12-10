import React, { useEffect, useState } from 'react';
import { ChevronDown, Plus, RefreshCw, Search } from 'lucide-react';
import { Button } from './ui/button';
import { ExtensionIcon } from './ExtensionIcon';
import type { ExtensionKind, ExtensionUpdate, MarketAction, MarketEntry, MarketPage } from '../../../shared/extension.market';
import type { SkillImportView } from '../../../shared/extensions';

export function ExtensionMarket({ project, kind, onInstalled }: { project: string; kind: ExtensionKind | 'updates'; onInstalled?: () => void }) {
  const api = window.bimax.extensionsMarket;
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState<MarketPage>();
  const [updates, setUpdates] = useState<ExtensionUpdate[]>([]);
  const [incomplete, setIncomplete] = useState(false);
  const [repository, setRepository] = useState('');
  const [details, setDetails] = useState<{ skill: SkillImportView; update?: ExtensionUpdate }>();
  const [scope, setScope] = useState<'project' | 'home'>(project ? 'project' : 'home');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    if (!api) return;
    let active = true;
    const timer = setTimeout(() => {
      setBusy(true);
      setError('');
      const action: MarketAction = kind === 'updates' ? { action: 'updates' } : { action: 'list', query: { kind, search } };
      void api.request<MarketPage | { updates: ExtensionUpdate[]; incomplete: boolean }>(project, action).then(result => {
        if (!active) return;
        if (!result.ok) setError(result.error);
        else if ('updates' in result.value) { setUpdates(result.value.updates); setIncomplete(result.value.incomplete); }
        else setPage(result.value);
      }).catch(() => { if (active) setError('Could not load extensions.'); })
        .finally(() => { if (active) setBusy(false); });
    }, search ? 250 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [api, kind, project, search]);

  if (!api) return null;
  async function request<T>(action: MarketAction, onSuccess: (value: T) => void) {
    if (!api) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const result = await api.request<T>(project, action);
      if (result.ok) onSuccess(result.value);
      else if (!result.cancelled) setError(result.error);
    } catch { setError('Could not complete the extension action.'); }
    finally { setBusy(false); }
  }
  const refresh = () => kind === 'updates'
    ? request<{ updates: ExtensionUpdate[]; incomplete: boolean }>({ action: 'updates', refresh: true }, result => {
      setUpdates(result.updates);
      setIncomplete(result.incomplete);
    })
    : request<MarketPage>({ action: 'list', query: { kind, search, refresh: true } }, setPage);
  const show = (entry: MarketEntry, update?: ExtensionUpdate) => entry.kind === 'mcp'
    ? request({ action: 'installMcp', id: entry.id, version: entry.version, replace: update?.name }, () => {
      setStatus('Saved disabled. Open Installed to review and connect.');
      if (update) setUpdates(items => items.filter(item => item !== update));
      else onInstalled?.();
    })
    : request<SkillImportView>({ action: 'previewSkill', id: entry.id }, skill => setDetails({ skill, update }));
  const entries = kind === 'updates' ? updates.map(item => item.entry) : page?.entries ?? [];
  const visible = entries.filter(entry => filter === 'all' || entry.transport === filter);
  return <section className="settings-section settings-market" aria-label={kind === 'updates' ? 'Extension updates' : 'Extension discovery'}>
    <div className="settings-market-header">
      <div className="min-w-0 flex-1">
        <h3>{kind === 'updates' ? 'Available updates' : kind === 'skill' ? 'Discover skills' : 'Official MCP Registry'}</h3>
        {kind === 'skill' && <p>From public repositories on GitHub</p>}
      </div>
      <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={busy}><RefreshCw size={14} aria-hidden /> Refresh</Button>
    </div>
    {kind !== 'updates' && <div className="settings-market-toolbar">
      <label className="settings-market-search"><Search size={15} aria-hidden />
        <input aria-label="Search marketplace" placeholder={kind === 'mcp' ? 'Search servers' : 'Search skill repositories'}
          value={search} maxLength={120} onChange={event => { setPage(undefined); setBusy(true); setSearch(event.target.value); }} />
      </label>
      {kind === 'mcp' && <select className="settings-select settings-select--native" aria-label="Server transport filter"
        value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="all">All servers</option><option value="remote">Remote</option><option value="local">Local</option>
      </select>}
    </div>}
    {kind === 'skill' && <details className="settings-market-import">
      <summary><Plus size={15} aria-hidden /> Add skills <ChevronDown size={13} aria-hidden /></summary>
      <div className="settings-market-toolbar">
      <form className="flex min-w-0 flex-1 gap-2" onSubmit={event => {
        event.preventDefault();
        void request<MarketEntry[]>({ action: 'repository', url: repository }, entries => setPage({ entries, stale: false }));
      }}>
        <input className="settings-input min-w-0 flex-1" aria-label="GitHub repository" placeholder="GitHub repository URL" value={repository}
          maxLength={239} onChange={event => setRepository(event.target.value)} />
        <Button variant="outline" size="sm" type="submit" disabled={busy || !repository.trim()}>Find skills</Button>
      </form>
      <Button variant="outline" size="sm" disabled={busy} onClick={() =>
        void request<SkillImportView>({ action: 'localSkill' }, skill => setDetails({ skill }))}>Import folder</Button>
      </div>
    </details>}
    {error && <p role="alert" className="settings-message">{error}</p>}
    {status && <p role="status" className="settings-message">{status}</p>}
    {busy && <p role="status" className="settings-message">{details ? 'Updating skill…' : 'Checking extensions…'}</p>}
    {(page?.stale || incomplete) && <p role="status" className="settings-message">Some sources could not be refreshed.</p>}
    {details && <div className="settings-panel settings-extension-form" aria-label="Skill installation preview">
      <h3>{details.skill.name}</h3>
      <p>{details.skill.description}</p>
      <div className="settings-extension-details">
        {details.skill.tools.length > 0 && <p>Requested tools {details.skill.tools.join(' · ')}</p>}
        <p>{details.skill.files.length} files. Installation leaves the skill disabled.</p>
        <pre tabIndex={0} aria-label="Skill instructions">{details.skill.body}</pre>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {project && !details.update && <select className="settings-select settings-select--native" aria-label="Install skill in"
          value={scope} onChange={event => setScope(event.target.value === 'project' ? 'project' : 'home')}>
          <option value="project">This project</option><option value="home">Personal skills</option>
        </select>}
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDetails(undefined)}>Cancel</Button>
        <Button variant="accent" size="sm" disabled={busy} onClick={() => void request({
          action: 'installSkill', scope: details.update?.scope ?? scope, token: details.skill.token, replace: Boolean(details.update),
        }, () => {
          if (details.update) setUpdates(items => items.filter(item => item !== details.update));
          setDetails(undefined);
          setStatus('Saved disabled. Open Installed to enable the skill.');
        })}>{details.update ? 'Install update' : 'Install skill'}</Button>
      </div>
    </div>}
    {!busy && !error && !visible.length && <p className="settings-market-empty">{kind === 'updates' ? 'No updates found.' : 'No matching extensions.'}</p>}
    <div className="settings-extension-grid">
      {visible.map(entry => {
        const update = updates.find(row => row.entry.id === entry.id);
        return <details className="settings-extension-item" key={entry.id + (update?.name || '')}>
          <summary>
            <ExtensionIcon kind={entry.kind} name={entry.name} publisher={entry.publisher} project={project} iconId={entry.hasIcon ? entry.id : undefined} />
            <span className="settings-extension-copy">
              <strong>{entry.name}</strong>
              <small>{entry.description || entry.publisher}</small>
              <span className="settings-extension-meta">{entry.description ? entry.publisher : ''}
                {entry.transport && <> <span aria-hidden>·</span> {entry.transport === 'remote' ? 'Remote' : 'Local'}</>}
                {entry.installedVersion && <> <span aria-hidden>·</span> Installed</>}
              </span>
            </span>
            <ChevronDown className="settings-extension-chevron" size={15} aria-hidden />
          </summary>
          <div className="settings-extension-details">
            {entry.description && <p>{entry.description}</p>}
            {update ? <p>{update.installedVersion} → {entry.version}</p>
              : entry.kind === 'mcp' && <p>Version {entry.version}</p>}
            {entry.permissions.length > 0 && <p>{entry.permissions.join(' · ')}</p>}
            {entry.kind === 'mcp' && (!entry.available || !project) && <p>{!project ? 'Open a project to connect a server.' : 'Manual setup required. Add it from Installed.'}</p>}
            {entry.available && (project || entry.kind === 'skill') && (update || !entry.installedVersion) && <Button variant="outline" size="sm" disabled={busy}
              onClick={() => void show(entry, update)}>{entry.kind === 'skill' ? 'Preview skill' : update ? 'Install update'
                : entry.transport === 'remote' ? 'Connect' : 'Install server'}</Button>}
          </div>
        </details>;
      })}
    </div>
    {kind !== 'updates' && page?.cursor && <Button variant="outline" size="sm" disabled={busy} onClick={() =>
      void request<MarketPage>({ action: 'list', query: { kind, search, cursor: page.cursor } }, result => {
        const seen = new Set(page.entries.map(entry => entry.id));
        setPage({ ...result, entries: [...page.entries, ...result.entries.filter(entry => !seen.has(entry.id))] });
      })}>Load more</Button>}
  </section>;
}
