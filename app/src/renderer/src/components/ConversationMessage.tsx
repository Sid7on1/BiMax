import React, { useState } from 'react';
import { ChevronRight, ChevronDown } from 'lucide-react';
import { Markdown, type MarkdownHost } from '../markdown';
import './conversation-message.css';
export interface ConversationMessageProps {
  id: string;
  role: string;
  content: string;
  reasoning?: string | null;
  loadReasoning?: () => Promise<string | null>;
  thoughtMs?: number;
  streaming?: boolean;
  level?: string;
  host?: MarkdownHost;
  actions?: React.ReactNode;
}
/** Shared message presentation for Desktop and the isolated phone transcript. */
export function ConversationMessage({
  id,
  role,
  content,
  reasoning,
  loadReasoning,
  thoughtMs,
  streaming,
  level,
  host,
  actions,
}: ConversationMessageProps) {
  return (
    <div
      data-message-id={id}
      className={`group reading-column mx-auto conversation-message conversation-message-${role}`}
    >
      {role === 'assistant' && (reasoning || thoughtMs || loadReasoning) ? (
        <ThoughtLine ms={thoughtMs} text={reasoning ?? undefined} load={loadReasoning} streaming={streaming} />
      ) : null}
      <div
        className={
          role === 'user'
            ? 'conversation-user-bubble'
            : role === 'system'
              ? `conversation-notice ${level === 'error' ? 'conversation-error' : ''}`
              : undefined
        }
      >
        <Markdown text={content} streaming={streaming} host={host} />
        {streaming && (
          <span className="conversation-cursor" aria-label="Receiving response">
            ▋
          </span>
        )}
      </div>
      {actions}
    </div>
  );
}
export function ThoughtLine({ ms, text, load, streaming }: {
  ms?: number; text?: string; load?: () => Promise<string | null>; streaming?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<{ text?: string; pending?: boolean; failed?: boolean }>({});
  const content = text || saved.text;
  const expandable = Boolean(content || load);
  const toggle = () => {
    setOpen(!open);
    if (open || content || !load || saved.pending) return;
    setSaved({ pending: true });
    void load().then(
      result => setSaved(result ? { text: result } : { failed: true }),
      () => setSaved({ failed: true }),
    );
  };
  return (
    <div className="conversation-thought">
      <button
        type="button"
        className="conversation-thought-toggle hit-24"
        aria-expanded={open}
        disabled={!expandable}
        onClick={toggle}
      >
        {expandable ? open ? <ChevronDown size={11} /> : <ChevronRight size={11} /> : null}
        {streaming ? 'Thinking…' : ms ? `Thought for ${(ms / 1000).toFixed(1)}s` : 'Reasoning'}
      </button>
      {open && content && <div className="conversation-thought-content">{content}</div>}
      {open && saved.pending && <div role="status">Loading reasoning…</div>}
      {open && saved.failed && <div role="status">Could not load reasoning. Reopen to try again.</div>}
    </div>
  );
}
