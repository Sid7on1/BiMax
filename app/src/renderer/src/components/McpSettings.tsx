import type {} from '../global';
import React, { useEffect, useState } from 'react';
import { Cable, Plus } from 'lucide-react';
import { Button } from './ui/button';
import { ExtensionIcon } from './ExtensionIcon';
import type { McpDraft, McpSettingsEntry, McpSettingsRequest, McpSettingsView } from '../../../../../src/engine/api';

const states: Record<McpSettingsEntry['state'], string> = {
  connected: 'Connected', disabled: 'Disabled', connecting: 'Connecting',
  disconnected: 'Disconnected', error: 'Needs attention', shadowed: 'Shadowed',
};

export function McpSettings({ project, ready }: { project: string; ready: boolean }): React.ReactElement {
  const [view, setView] = useState<McpSettingsView>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [remove, setRemove] = useState<string>();
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<McpDraft['transport']>('stdio');
  const [target, setTarget] = useState('');
  const [args, setArgs] = useState('');
  const [networkAccess, setNetworkAccess] = useState(false);
  const [signIn, setSignIn] = useState<string>();
  const [credential, setCredential] = useState<{ server: string; key: string; value: string }>();
  const api = window.bimax.mcpServers;
  const market = window.bimax.extensionsMarket;

  useEffect(() => {
    if (!project || !ready || !api || pending) return;
    let live = true;
    let reading = false;
    const read = async () => {
      if (reading) return;
      reading = true;
      try {
        const result = await api.request(project, { action: 'list' });
        if (!live) return;
        if (result.ok) setView(result.value);
        else setError(result.error);
      } catch {
        if (live) setError('Could not read MCP server status.');
      } finally { reading = false; }
    };
    void read();
    const interval = setInterval(() => void read(), 2500);
    return () => { live = false; clearInterval(interval); };
  }, [api, project, ready, pending]);

  async function apply(request: McpSettingsRequest): Promise<void> {
    if (!api) return;
    setPending(true);
    setError('');
    try {
      const result = await api.request(project, request);
      if (result.ok) {
        setView(result.value);
        if (request.action === 'login') setSignIn(undefined);
        if (request.action === 'add') {
          setAdding(false);
          setName('');
          setTarget('');
          setArgs('');
          setNetworkAccess(false);
        }
        if (request.action === 'remove') setRemove(undefined);
      } else {
        setError(result.error);
        if (result.signIn) setSignIn(result.signIn);
      }
    } catch { setError('Could not complete the MCP server action.'); }
    finally { setPending(false); }
  }

  async function manage(request: { action: 'importMcp' } | { action: 'credential'; name: string; key: string; value: string }) {
    if (!market) return;
    setPending(true);
    setError('');
    try {
      const result = await market.request<McpSettingsView | boolean>(project, request);
      if (result.ok) {
        if (typeof result.value === 'object') setView(result.value);
        setCredential(undefined);
      } else if (!result.cancelled) setError(result.error);
    } catch { setError('Could not save MCP settings.'); }
    finally { setPending(false); }
  }

  const writable = Boolean(api && project && ready && view);
  return <>
    <section className="settings-capability-hero" aria-label="MCP server connections">
      <span className="settings-capability-icon" aria-hidden><Cable size={18} /></span>
      <div className="min-w-0 flex-1">
        <h3>Configured servers</h3>
        {!project && <p>Open a project to manage its external tools.</p>}
      </div>
      {project && !adding && market && <Button variant="ghost" size="sm" disabled={!writable || pending}
        onClick={() => void manage({ action: 'importMcp' })}>Import JSON</Button>}
      {project && !adding && <Button variant="outline" size="sm" disabled={!writable || pending} onClick={() => setAdding(true)}>
        <Plus size={14} aria-hidden /> Add server
      </Button>}
    </section>
    {project && !ready && <p className="settings-message" role="status">Waiting for the project engine.</p>}
    {error && <p className="settings-message" role="alert">{error}</p>}
    {pending && <p className="settings-message" role="status">Updating server…</p>}
    {adding && <section className="settings-section" aria-label="New server">
      <h3>New project server</h3>
      <form className="settings-panel settings-extension-form" onSubmit={event => {
        event.preventDefault();
        void apply({ action: 'add', draft: { name: name.trim(), transport, target: target.trim(),
          args: transport === 'stdio' ? args.split(/\r?\n/).filter(line => line.trim()) : [], networkAccess } });
      }}>
        <label>Server name<input className="settings-input" value={name} onChange={event => setName(event.target.value)} required maxLength={64} /></label>
        <label>Transport<select className="settings-select settings-select--native" value={transport}
          onChange={event => { setTransport(event.target.value === 'http' ? 'http' : 'stdio'); setTarget(''); }}>
          <option value="stdio">Local command</option><option value="http">Remote HTTP</option>
        </select></label>
        <label>{transport === 'stdio' ? 'Command' : 'Server URL'}
          <input className="settings-input" value={target} onChange={event => setTarget(event.target.value)} required maxLength={2048} />
        </label>
        {transport === 'stdio' && <details>
          <summary>Arguments (optional)</summary>
          <label>One argument per line
            <textarea className="settings-input" rows={3} value={args} onChange={event => setArgs(event.target.value)} maxLength={8192} />
          </label>
          <label><span><input type="checkbox" checked={networkAccess}
            onChange={event => setNetworkAccess(event.target.checked)} /> Allow network access</span></label>
        </details>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" size="sm" disabled={pending} onClick={() => setAdding(false)}>Cancel</Button>
          <Button variant="accent" size="sm" type="submit" disabled={!writable || pending}>Save disabled</Button>
        </div>
      </form>
    </section>}
    {view && <section className="settings-section" aria-label="Configured MCP servers">
      <div className="settings-extension-grid settings-extension-grid--installed">
        {view.servers.length === 0 && <p className="settings-message">No MCP servers are configured.</p>}
        {view.servers.map(server => <details key={`${server.scope}:${server.name}`} className="settings-extension-item">
          <summary>
            <ExtensionIcon kind="mcp" name={server.registry?.name || server.name} publisher={server.registry?.publisher}
              project={project} iconId={server.registry?.id} />
            <span className="settings-extension-copy"><strong>{server.registry?.name || server.name}</strong>
              <small>{server.registry?.description || (server.transport === 'stdio' ? 'Local command' : 'Remote server')}</small>
              {server.registry && <span className="settings-extension-meta">{server.registry.publisher} · {server.registry.version}</span>}
            </span>
            <span className="settings-extension-state">{server.scope === 'project' ? 'Project' : 'Personal'} · {states[server.state]}</span>
          </summary>
          <div className="settings-extension-details">
            <p>{server.transport === 'stdio' ? 'Local command' : 'Remote endpoint'}</p>
            {server.tools.length > 0 && <p><strong>Connected tools</strong> {server.tools.join(' · ')}</p>}
            {server.changed && <p role="status">New tools are waiting for review. Test this server to preview them.</p>}
            {server.preview && <p role="status"><strong>Tools to approve</strong> {server.preview.tools.join(' · ') || 'No tools reported.'}</p>}
            {server.scope === 'project' && <div className="mt-3 flex flex-wrap gap-2">
              {server.preview ? <Button variant="accent" size="sm" disabled={pending || !writable}
                onClick={() => void apply({ action: 'connect', name: server.name })}>Approve tools and connect</Button>
                : (signIn === server.name || server.needsSignIn) ? <Button variant="accent" size="sm" disabled={pending || !writable}
                  onClick={() => void apply({ action: 'login', name: server.name })}>Sign in</Button>
                  : (server.state !== 'connected' || server.changed) && <Button variant="outline" size="sm" disabled={pending || !writable}
                    onClick={() => void apply({ action: 'probe', name: server.name, revision: '' })}>Test &amp; preview</Button>}
              {server.state !== 'disabled' && <Button variant="outline" size="sm" disabled={pending || !writable}
                onClick={() => void apply({ action: server.state === 'connected' ? 'disconnect' : 'disable', name: server.name })}>
                {server.state === 'connected' ? 'Disconnect' : 'Disable'}</Button>}
              {market && <Button variant="ghost" size="sm" disabled={pending || !writable}
                onClick={() => setCredential({ server: server.name, key: '', value: '' })}>Configure</Button>}
              {server.canRollback && <Button variant="ghost" size="sm" disabled={pending || !writable}
                onClick={() => void apply({ action: 'rollback', name: server.name })}>Restore previous version</Button>}
              {remove === server.name ? <>
                <Button variant="ghost" size="sm" disabled={pending} onClick={() => setRemove(undefined)}>Cancel</Button>
                <Button variant="destructive" size="sm" disabled={pending || !writable}
                  onClick={() => void apply({ action: 'remove', name: server.name })}>Remove server</Button>
              </> : <Button variant="ghost" size="sm" disabled={pending || !writable} onClick={() => setRemove(server.name)}>Remove…</Button>}
            </div>}
            {credential?.server === server.name && <form className="settings-extension-form" onSubmit={event => {
              event.preventDefault();
              void manage({ action: 'credential', name: server.name, key: credential.key.trim(), value: credential.value });
            }}>
              <label>{server.transport === 'stdio' ? 'Environment variable' : 'Header name'}
                <input className="settings-input" value={credential.key} maxLength={80} required
                  onChange={event => setCredential({ ...credential, key: event.target.value })} /></label>
              <label>Value<input className="settings-input" type="password" value={credential.value} maxLength={4096}
                onChange={event => setCredential({ ...credential, value: event.target.value })} /></label>
              <p>Save a blank value to clear this credential. Review the server again after saving.</p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" disabled={pending} onClick={() => setCredential(undefined)}>Cancel</Button>
                <Button variant="accent" size="sm" disabled={pending} type="submit">Save credential</Button>
              </div>
            </form>}
          </div>
        </details>)}
      </div>
    </section>}
  </>;
}
