import React, { useLayoutEffect, useRef } from 'react';
import { Folder, GitBranch, GitFork, PanelLeft, PanelRight } from 'lucide-react';

/** Window drag area and chat-specific shortcuts. */
export function CanvasChrome({
  project, showProject, isolatedSource, openingIsolated, onIsolate, onGit, protocolMismatch, inspectorToggleVisible, inspectorMounted, onArtifacts,
}: {
  project: string;
  showProject?: boolean;
  isolatedSource?: string;
  openingIsolated?: boolean;
  onGit?: () => void;
  onIsolate?: () => void;
  protocolMismatch: number | null;
  inspectorToggleVisible: boolean;
  inspectorMounted?: boolean;
  onArtifacts?: React.MouseEventHandler<HTMLButtonElement>;
}): React.ReactElement {
  return (
    <div className="canvas-chrome flex h-11 shrink-0 items-center gap-2 select-none"
      data-workbench-toggle={inspectorToggleVisible ? '' : undefined}
      data-reserve-toggle={inspectorToggleVisible && !inspectorMounted ? '' : undefined}>
      {(showProject || isolatedSource) && project && <span className="chat-project-caption" title={project}>
        {isolatedSource ? <GitFork size={13} aria-hidden /> : <Folder size={13} aria-hidden />}
        <span>{(isolatedSource ?? project).split('/').filter(Boolean).pop() || 'Project'}</span>
        <span className="chat-project-mode">{isolatedSource ? 'Isolated' : 'Local'}</span>
      </span>}
      <span className="drag-region h-full flex-1" />
      {project && <button type="button" className="no-drag output-entry disabled:cursor-default disabled:opacity-35"
        disabled={!onGit} onClick={onGit} aria-label="Git" title="Git changes and history"><GitBranch size={15} aria-hidden /></button>}
      {onIsolate && <button type="button" className="no-drag output-entry" disabled={openingIsolated} onClick={onIsolate}
        aria-label="Open isolated copy" title="Open an isolated copy from the last Git commit"><GitFork size={15} aria-hidden /></button>}
      {onArtifacts && <ArtifactsShortcut onOpen={onArtifacts} />}
      {protocolMismatch !== null && (
        <span className="no-drag shrink-0 rounded-lg px-2 py-1 text-xs text-rust">
          Bimax needs an update
        </span>
      )}
    </div>
  );
}

export function ArtifactsShortcut({ onOpen }: { onOpen: React.MouseEventHandler<HTMLButtonElement> }): React.ReactElement {
  return <button type="button" className="no-drag output-entry" onClick={onOpen} title="Open saved artifacts">Artifacts</button>;
}

export function ArtifactHandoff({ from, toX, onDone }: { from: DOMRect; toX: number; onDone: () => void }): React.ReactElement {
  const ghost = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const animation = ghost.current?.animate([
      { transform: 'none', opacity: 1 },
      { transform: `translateX(${(toX - from.x) * 0.79}px)`, opacity: 0.9, offset: 0.55 },
      { transform: `translateX(${toX - from.x}px) scale(0.92)`, opacity: 0 },
    ], { duration: 200, easing: 'cubic-bezier(.24, .72, .3, 1)', fill: 'forwards' });
    if (!animation) { onDone(); return undefined; }
    animation.onfinish = onDone;
    return () => { animation.cancel(); };
  }, [from, toX, onDone]);
  return <span ref={ghost} aria-hidden="true" className="output-entry artifact-handoff"
    style={{ left: from.x, top: from.y, width: from.width, height: from.height }}>Artifacts</span>;
}

export function InspectorToggle({ open, onToggle }: {
  open: boolean;
  onToggle: () => void;
}): React.ReactElement {
  return (
    <button type="button" className="panel-toggle inspector-chrome-toggle no-drag"
      aria-label={open ? 'Hide the panel' : 'Show the right panel (⌘J)'}
      title={open ? 'Hide the panel (⌘J)' : 'Show the right panel (⌘J)'}
      aria-expanded={open} onClick={onToggle}>
      <PanelRight size={16} aria-hidden />
    </button>
  );
}

export function SidebarToggle({ pinned, onToggle }: {
  pinned: boolean;
  onToggle: () => void;
}): React.ReactElement {
  const label = pinned ? 'Unpin tasks' : 'Pin tasks open';
  return (
    <button type="button" className="panel-toggle sidebar-chrome-toggle no-drag" aria-label={label}
      aria-pressed={pinned} title={`${label} (⌘B)`} onClick={onToggle}>
      <PanelLeft size={16} aria-hidden />
    </button>
  );
}
