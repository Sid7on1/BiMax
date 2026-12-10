import React from 'react';
import { Folder } from 'lucide-react';

export function HomeView({ project, displayName }: {
  project: string;
  displayName?: string;
}): React.ReactElement {
  const name = project.split('/').filter(Boolean).pop() || 'Project';
  const firstName = displayName?.split(/\s+/, 1)[0];

  return (
    <main className="chat-empty" data-chat-empty aria-labelledby="new-chat-heading">
      <div className="reading-column mx-auto w-full">
        <h1 id="new-chat-heading">{firstName ? `Hi, ${firstName}` : 'New chat'}</h1>
        <p className="chat-project-label" title={project}><Folder size={14} aria-hidden /> <span>{name}</span></p>
      </div>
    </main>
  );
}
