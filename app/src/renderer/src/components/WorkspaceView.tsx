import React, { useEffect, useRef } from 'react';
import { Archive, ArrowLeft, FolderOpen } from 'lucide-react';
import type { WorkspaceRun } from '../workspace.activity';
import { WorkspaceActivity } from './WorkspaceActivity';
import type { ThreadList } from '../../../shared/threads';
import { Button } from './ui/button';

export function WorkspaceView({ list, hasProject, onBack, onOpen, onOpenProject, onOpenArtifacts, artifactsOpen }: {
  list: ThreadList | null | undefined;
  hasProject: boolean;
  onBack: () => void;
  onOpen: (entry: WorkspaceRun) => Promise<void>;
  onOpenProject: () => void;
  onOpenArtifacts: () => void;
  artifactsOpen: boolean;
}): React.ReactElement {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);

  return <main className="home-canvas min-h-0 flex-1 overflow-y-auto" aria-labelledby="workspace-heading">
    <div className="mx-auto w-full max-w-3xl px-5 pb-8 pt-3 sm:px-8 sm:pt-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line pb-4">
        <div className="min-w-0">
          <Button variant="ghost" size="sm" className="-ml-2 px-2" onClick={onBack}>
            <ArrowLeft size={13} aria-hidden /> {hasProject ? 'Back to chat' : 'Back to Home'}
          </Button>
          <h1 id="workspace-heading" ref={heading} tabIndex={-1}
            className="font-display mt-1 text-[28px] font-semibold leading-tight tracking-[-0.035em] text-ink outline-none sm:text-[32px]">Workspace</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {!artifactsOpen && <Button onClick={onOpenArtifacts} variant="ghost" size="sm">
            <Archive size={14} aria-hidden /> Artifacts
          </Button>}
          <Button onClick={onOpenProject} variant="outline" size="sm" className="min-h-8">
            <FolderOpen size={14} aria-hidden /> Open project
          </Button>
        </div>
      </div>
      <WorkspaceActivity list={list} onOpen={onOpen} />
    </div>
  </main>;
}
