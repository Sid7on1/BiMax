import React, { useEffect, useState } from 'react';
import { BookOpen, FilePlus } from 'lucide-react';
import { Button } from './ui/button';
import { ExtensionIcon } from './ExtensionIcon';
import type { ExtensionResult, SkillCatalogView, SkillDetails, SkillEntry, SkillImportView } from '../../../shared/extensions';

const scopes = { project: 'Project', home: 'Personal', builtin: 'Built-in' };

function Details({ skill }: { skill: SkillDetails }) {
  return <div className="settings-extension-details">
    {skill.files.length > 0 && <p><strong>Files</strong> {skill.files.join(' · ')}</p>}
    {skill.tools.length > 0 && <p><strong>Requested tools</strong> {skill.tools.join(' · ')}. Bimax approvals still apply.</p>}
    <pre tabIndex={0} aria-label="Skill instructions">{skill.body}</pre>
  </div>;
}

function SkillInstructions({ root, scope, folder, getDetails }: {
  root: string;
  scope: SkillEntry['scope'];
  folder: string;
  getDetails: (project: string, scope: SkillEntry['scope'], folder: string) => Promise<ExtensionResult<SkillDetails>>;
}) {
  const [skill, setSkill] = useState<SkillDetails>();
  const [error, setError] = useState('');
  useEffect(() => {
    let open = true;
    void getDetails(root, scope, folder).then(result => {
      if (!open) return;
      if (result.ok) setSkill(result.value);
      else setError(result.error);
    }).catch(() => { if (open) setError('Could not read the skill instructions.'); });
    return () => { open = false; };
  }, [root, scope, folder, getDetails]);
  if (skill) return <Details skill={skill} />;
  return <p className="settings-message" role="status">{error || 'Loading instructions…'}</p>;
}

export function SkillsSettings({ root }: { root: string }): React.ReactElement {
  const [view, setView] = useState<SkillCatalogView>();
  const [preview, setPreview] = useState<SkillImportView>();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [scope, setScope] = useState<'project' | 'home'>(root ? 'project' : 'home');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [create, setCreate] = useState<{ name: string; description: string; body: string }>();
  const [remove, setRemove] = useState<string>();
  const api = window.bimax.skills;
  const market = window.bimax.extensionsMarket;

  async function act<T>(action: () => Promise<ExtensionResult<T>>, accept: (value: T) => void): Promise<void> {
    setPending(true);
    setError('');
    try {
      const result = await action();
      if (result.ok) accept(result.value);
      else if (!result.cancelled) setError(result.error);
    } catch { setError('Could not update Skills. Try again.'); }
    finally { setPending(false); }
  }

  useEffect(() => {
    let live = true;
    if (!api) { setError('Skills are unavailable in this build.'); return; }
    void api.list().then(result => {
      if (!live) return;
      if (result.ok) setView(result.value);
      else setError(result.error);
    }).catch(() => { if (live) setError('Could not load skills.'); });
    return () => { live = false; };
  }, [api]);

  if (!api) return <p className="settings-message" role="status">Skills are unavailable in this build.</p>;

  return <>
    <section className="settings-capability-hero" aria-label="Skill library">
      <span className="settings-capability-icon" aria-hidden><BookOpen size={18} /></span>
      <div className="min-w-0 flex-1">
        <h3>Skill library</h3>
      </div>
      {market && !create && <Button variant="ghost" size="sm" disabled={pending} onClick={() =>
        setCreate({ name: '', description: '', body: '' })}>Create skill</Button>}
      <Button variant="outline" size="sm" disabled={!api || pending} onClick={() => void act(() => api.pick(), setPreview)}>
        <FilePlus size={14} aria-hidden /> Import SKILL.md
      </Button>
    </section>
    {error && <p className="settings-message" role="alert">{error}</p>}
    {create && market && <form className="settings-panel settings-extension-form" aria-label="Create a skill" onSubmit={event => {
      event.preventDefault();
      void act(() => market.request<SkillCatalogView>(root, { action: 'createSkill', scope, ...create }), next => {
        setView(next);
        setCreate(undefined);
      });
    }}>
      <label>Name<input required className="settings-input" placeholder="review-project" maxLength={64} value={create.name}
        onChange={event => setCreate({ ...create, name: event.target.value })} /></label>
      <label>Description<input required className="settings-input" maxLength={1024} value={create.description}
        onChange={event => setCreate({ ...create, description: event.target.value })} /></label>
      <label>Instructions<textarea required rows={4} className="settings-input" value={create.body} maxLength={240_000}
        onChange={event => setCreate({ ...create, body: event.target.value })} /></label>
      <div className="flex flex-wrap justify-end gap-2">
        {view?.hasProject && <select aria-label="Skill destination" className="settings-select settings-select--native" value={scope}
          onChange={event => setScope(event.target.value === 'project' ? 'project' : 'home')}>
          <option value="project">This project</option><option value="home">Personal skills</option>
        </select>}
        <Button variant="ghost" size="sm" disabled={pending} onClick={() => setCreate(undefined)}>Cancel</Button>
        <Button variant="accent" size="sm" disabled={pending} type="submit">Save skill</Button>
      </div>
    </form>}
    {preview && <section className="settings-section" aria-label="Import preview">
      <h3>Preview {preview.name}</h3>
      <div className="settings-panel">
        <p className="settings-message">{preview.description} This import includes only the selected SKILL.md.</p>
        <Details skill={preview} />
        <div className="settings-row flex-wrap">
          {view?.hasProject && <label className="flex items-center gap-2 text-xs">Install in
            <select aria-label="Skill scope" value={scope} className="settings-select settings-select--native" onChange={event => setScope(event.target.value === 'project' ? 'project' : 'home')}>
              <option value="project">This project</option>
              <option value="home">Personal skills</option>
            </select>
          </label>}
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" disabled={pending} onClick={() => setPreview(undefined)}>Cancel</Button>
            <Button variant="accent" size="sm" disabled={!view || pending}
              onClick={() => view && void act(() => api.import(root, view.hasProject ? scope : 'home', preview.token), result => { setView(result); setPreview(undefined); })}>
              Import skill
            </Button>
          </div>
        </div>
      </div>
    </section>}
    <section className="settings-section" aria-label="Discovered skills">
      <h3>Discovered skills</h3>
      <div className="settings-extension-grid settings-extension-grid--installed">
        {!view && !error && <p role="status" className="settings-message">Reading skill folders…</p>}
        {view?.skills.length === 0 && <p className="settings-message">No skills found. Import a SKILL.md to get started.</p>}
        {view?.skills.map(skill => {
          const key = `${skill.scope}:${skill.folder}`;
          return <details key={key} className="settings-extension-item" onToggle={event => {
            const open = event.currentTarget.open;
            setExpanded(current => ({ ...current, [key]: open }));
          }}>
          <summary>
            <ExtensionIcon kind="skill" name={skill.name} publisher={skill.provenance?.repository.split('/')[0]} project={root} />
            <span className="settings-extension-copy">
              <strong>{skill.name}</strong><small>{skill.description}</small>
            </span>
            <span className="settings-extension-state">{skill.shared ? `Shared ${scopes[skill.scope].toLowerCase()}` : scopes[skill.scope]} · {skill.active ? 'Available' : skill.enabled ? 'Shadowed' : 'Disabled'}</span>
          </summary>
          {expanded[key] && <SkillInstructions root={root} scope={skill.scope} folder={skill.folder} getDetails={api.details} />}
          {skill.provenance && <p className="settings-message">{skill.provenance.repository} · {skill.provenance.revision.slice(0, 8)}</p>}
          {skill.scope !== 'builtin' && <div className="settings-message flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={pending}
              onClick={() => void act(
                () => api.setEnabled(root, skill.scope as 'project' | 'home', skill.folder, !skill.enabled), setView)}>
              {skill.enabled ? 'Disable skill' : 'Enable skill'}
            </Button>
            {market && !skill.shared && (remove === key ? <>
              <Button size="sm" variant="destructive" disabled={pending} onClick={() => void act(() =>
                market.request<SkillCatalogView>(root, { action: 'removeSkill', scope: skill.scope === 'project' ? 'project' : 'home', name: skill.folder }),
              next => { setView(next); setRemove(undefined); })}>Uninstall skill</Button>
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => setRemove(undefined)}>Cancel</Button>
            </> : <Button size="sm" variant="ghost" disabled={pending} onClick={() => setRemove(key)}>Uninstall…</Button>)}
            {market && skill.canRollback && <Button size="sm" variant="ghost" disabled={pending} onClick={() => void act(() =>
              market.request<SkillCatalogView>(root, { action: 'rollbackSkill',
                scope: skill.scope === 'project' ? 'project' : 'home', name: skill.folder }), setView)}>Restore previous version</Button>}
          </div>}
          </details>;
        })}
      </div>
    </section>
  </>;
}
