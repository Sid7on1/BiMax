import React from 'react';
import { X, FileText, RotateCcw } from 'lucide-react';
import { cn } from '../lib/cn';

/** A file attached to the prompt and its current read state. */
export interface Attachment {
  /** Path as the engine will resolve it: project-relative when inside the project, else absolute. */
  path: string;
  name: string;
  /** Bytes; 0 when unknown (the picker gives no size, a drop does). Cosmetic. */
  size: number;
  /**
   * Whether the engine has actually READ this file yet.
   *
   * Shown on the tile because "attached" and "read" are different claims, and only the second one
   * means the model can answer from it. A file that failed to parse must say so at attach time, not
   * silently produce an answer sourced from nothing.
   */
  state: 'reading' | 'read' | 'failed';
  /** Passages the document became, once read. */
  chunks?: number;
  /** Why it could not be read. */
  reason?: string;
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function FileTile({
  file, onRemove, onRetry, compact = false, locked = false,
}: { file: Attachment; onRemove: () => void; onRetry?: () => void; compact?: boolean; locked?: boolean }): React.ReactElement {
  return (
    <span
      className={cn(
        'group/tile relative inline-flex items-center gap-2 rounded-xl border border-line bg-base/60 pl-1.5 pr-2 py-1.5',
        compact ? 'max-w-[190px]' : 'max-w-[220px]',
      )}
      title={file.reason || file.name}
    >
      <FileText size={compact ? 22 : 28} aria-hidden className="shrink-0 text-dim" />
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-[12px] text-ink">{file.name}</span>
        <span className={cn('block text-[10px]',
          file.state === 'failed' ? 'text-ember' : 'text-faint')}>
          {file.state === 'reading' && 'reading…'}
          {file.state === 'read' && (file.chunks ? `read · ${file.chunks} passage${file.chunks === 1 ? '' : 's'}` : 'read')}
          {file.state === 'failed' && (file.reason || 'could not be read')}
          {file.state === 'read' && !compact && !!file.size && ` · ${formatBytes(file.size)}`}
        </span>
      </span>
      {onRetry && <button type="button" disabled={locked} aria-label={`Retry ${file.name}`} onClick={onRetry} className="shrink-0 rounded-full p-1 text-dim hover:text-ink"><RotateCcw size={12} /></button>}
      <button
        type="button"
        onClick={onRemove}
        disabled={locked}
        aria-label={`Remove ${file.name}`}
        className="ml-0.5 shrink-0 rounded-full p-0.5 text-faint transition-colors hover:text-ink"
      >
        <X size={12} />
      </button>
    </span>
  );
}
