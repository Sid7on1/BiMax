import React, { useEffect, useRef, useState } from 'react';
import {
  GitBranch, GitCompareArrows, ArrowLeft, RefreshCw, ChevronDown, Check, Plus,
  ArrowUp, ArrowDown, History, Camera, Undo2, Star, Dot, Clock3, CircleCheck,
  CircleX, Wrench, ListChecks, AlertTriangle, ChevronRight,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { DiffView } from './DiffView';
import { IsolatedHandoff } from './IsolatedHandoff';
import { SingleFlightRefresh } from '../refresh.controller';
import { GitHubPanel } from './GitHubPanel';
import type { GitBrowser } from '../../../main/git';
import type { GitStatusResult } from '../global';
import { describesCurrentChanges, freshTestReport, requiresBuildVerification, type ReviewSnapshot, type ReviewStateName, type UiSnapshotCheckpoint } from '../protocol';

function relTs(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

const STATE_LABEL: Record<ReviewStateName, string> = {
  idle: 'No task changes',
  planning: 'Planning',
  awaiting_approval: 'Awaiting approval',
  applying: 'Applying changes',
  unverified: 'Needs verification',
  verification_failed: 'Verification failed',
  verified: 'Verified',
  checkpointed: 'Verified & checkpointed',
};

function ReviewStateIcon({ state }: { state: ReviewStateName }): React.ReactElement {
  if (state === 'awaiting_approval') return <Clock3 size={14} className="text-amber" />;
  if (state === 'verification_failed') return <CircleX size={14} className="text-rust" />;
  if (state === 'verified' || state === 'checkpointed') return <CircleCheck size={14} className="text-moss" />;
  if (state === 'planning') return <ListChecks size={14} className="text-ember" />;
  return <Wrench size={14} className="text-dim" />;
}

function TaskReviewSummary({ review, pendingCheck, recordedCheck, openDiff }: {
  review: ReviewSnapshot;
  pendingCheck?: string;
  recordedCheck?: boolean;
  openDiff: (file: string) => void;
}): React.ReactElement {
  const pending = review.approvals.filter((a) => !a.resolution);
  const recentVerification = review.verifications.slice(-3).reverse();
  const latestCheckpointAttempt = review.checkpoints[review.checkpoints.length - 1];
  const reported = review.state === 'unverified' && freshTestReport(review.changes, review.verifications) !== undefined;
  const completedTodos = review.todos.filter((t) => t.status === 'completed').length;
  const state = pendingCheck && !pending.length && review.state !== 'verification_failed' ? 'unverified' : review.state;
  const scopedCheck = state === 'unverified' && !pendingCheck && recordedCheck;
  const noBuildNeeded = state === 'unverified' && !pendingCheck && !scopedCheck && !reported && review.changes.length > 0
    && review.changes.every(change => !requiresBuildVerification(change.file));

  return (
    <section className="mb-3 shrink-0 rounded-lg border border-line bg-raise/70 p-2.5">
      <div className="flex items-start gap-2">
        <span className="mt-0.5">{noBuildNeeded ? <Check size={14} className="text-dim" /> : <ReviewStateIcon state={state} />}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-medium text-ink">{scopedCheck ? 'Working-tree coverage unconfirmed'
              : noBuildNeeded ? 'No current build or test result'
              : !pendingCheck && reported ? 'Passing tests reported' : STATE_LABEL[state]}</span>
            {pending.length > 0 && <span className="rounded-full bg-amber/12 px-1.5 py-0.5 text-[9.5px] font-medium text-amber">{pending.length} pending</span>}
          </div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-dim [overflow-wrap:anywhere]">
            {pendingCheck && !pending.length ? <>{state === 'verification_failed' && review.nextAction + ' '}No result recorded for <code>{pendingCheck}</code>.</>
              : scopedCheck ? 'The receipts above describe the checks that ran for this task.' : review.nextAction}
          </p>
        </div>
      </div>

      {review.persistence && <p role={review.persistence === 'pending' ? 'status' : 'alert'} className="mt-2 text-[11px] text-amber">
        {review.persistence === 'pending' ? 'Saving Review…'
          : review.persistence === 'unreadable' ? 'Saved Review could not be read. Bimax kept the original record.'
            : 'Review could not be saved. This session may contain newer results than the saved record.'}
      </p>}
      {review.interrupted && (
        <div className="mt-2 flex items-start gap-1.5 rounded-md border border-amber/25 bg-amber/8 px-2 py-1.5 text-[10.5px] leading-relaxed text-amber">
          <AlertTriangle size={11} className="mt-0.5 shrink-0" />
          A previous approval was interrupted. It was closed safely and was not treated as consent.
        </div>
      )}

      {!!review.moduleExports?.length && (
        <div className="mt-2 border-t border-line pt-2 text-[10.5px]">
          <div className="flex items-center gap-1.5 font-medium text-amber">
            <AlertTriangle size={11} className="shrink-0" />
            Review module export changes
          </div>
          <ul className="mt-1 max-h-36 overflow-auto">
            {review.moduleExports.map(change => (
              <li key={change.file} className="py-1">
                <button type="button" className="max-w-full break-all text-left font-mono text-ink underline"
                  onClick={() => openDiff(change.file)} title="Open file diff">{change.file}</button>
                {change.added.length > 0 && (
                  <p className="break-all text-dim">Added <code>{change.added.join(', ')}</code></p>
                )}
                {change.removed.length > 0 && (
                  <p className="break-all text-dim">Removed <code>{change.removed.join(', ')}</code></p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {review.todos.length > 0 && (
        <div className="mt-2 flex items-center gap-2 border-t border-line pt-2 text-[10.5px] text-faint">
          <ListChecks size={11} />
          <span>Plan</span>
          <span className="ml-auto tabular-nums">{completedTodos}/{review.todos.length} complete</span>
        </div>
      )}

      {recentVerification.length > 0 && (
        <div className="mt-2 border-t border-line pt-2">
          <div className="mb-1 text-[9.5px] font-medium tracking-[0.08em] text-faint uppercase">Verification</div>
          {recentVerification.map(verification => {
            const stale = !describesCurrentChanges(review.changes, verification);
            const files = verification.reportedCoverageFiles ?? [];
            const scope = files.length ? `${files.length} reported file${files.length === 1 ? '' : 's'}` : 'coverage unknown';
            return (
              <div key={`${verification.at}-${verification.command}`} className="py-0.5 text-[10.5px]">
                <div className="flex flex-wrap items-start gap-x-1.5 gap-y-0.5">
                  {!stale && (verification.ok ? <CircleCheck size={10} className="mt-0.5 shrink-0 text-moss" /> : <CircleX size={10} className="mt-0.5 shrink-0 text-rust" />)}
                  <code className="min-w-0 flex-1 basis-32 text-dim [overflow-wrap:anywhere]">{verification.command}</code>
                  <span className="shrink-0 text-faint">
                    {verification.revisionUnknown ? 'Current result unconfirmed' : stale ? `Out of date · previously ${verification.ok ? 'passed' : 'failed'}`
                      : verification.reportedPasses !== undefined ? `${verification.reportedPasses} passed · ${scope}`
                      : `${verification.ok ? 'Passed' : 'Failed'} · ${verification.repoWide ? 'repo-wide' : `${verification.coveredFiles.length} file${verification.coveredFiles.length === 1 ? '' : 's'}`}`}
                  </span>
                  <span className="shrink-0 text-faint">{relTs(verification.at)}</span>
                </div>
                {files.length > 0 && (
                  <ul aria-label="Files reported by the test runner" className="ml-4 max-h-28 overflow-auto py-1 font-mono text-dim">
                    {files.map(file => <li key={file} className="break-all">{file}</li>)}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}

      {latestCheckpointAttempt && !latestCheckpointAttempt.ok && (
        <div className="mt-2 flex items-center gap-1.5 border-t border-line pt-2 text-[10.5px] text-rust">
          <CircleX size={10} /> Checkpoint failed: {latestCheckpointAttempt.label}
        </div>
      )}
    </section>
  );
}

interface GitPanelProps {
  project: string;
  threadId?: string | null;
  status: GitStatusResult | null;
  review: ReviewSnapshot | null;
  pendingCheck?: string;
  recordedCheck?: boolean;
  refresh: () => void;
  onCommand: (cmd: string) => void;
  checkpoints?: UiSnapshotCheckpoint[];
  isolated?: boolean;
}

export function GitPanel(props: GitPanelProps): React.ReactElement {
  const { project, status } = props;
  const [worktree, setWorktree] = useState('');
  const [branch, setBranch] = useState('');
  const [trees, setTrees] = useState<GitBrowser['worktrees']>([]);
  const [browser, setBrowser] = useState<GitBrowser | null>();
  const [commit, setCommit] = useState('');
  const [patch, setPatch] = useState<string | null>();
  useEffect(() => {
    let live = true;
    if (status) void window.bimax.git.browse({ project, worktree: worktree || undefined, branch: branch || undefined })
      .catch(() => null).then(value => {
        if (!live) return;
        setBrowser(value);
        if (value) setTrees(value.worktrees);
      });
    return () => { live = false; };
  }, [project, status, worktree, branch]);
  useEffect(() => {
    if (!commit) return undefined;
    let live = true;
    void window.bimax.git.browse({ project, worktree: worktree || undefined, branch: branch || undefined, commit })
      .catch(() => null).then(value => { if (live) setPatch(value?.patch ?? null); });
    return () => { live = false; };
  }, [project, worktree, branch, commit]);

  const history = <>
    <div className="mt-4 mb-2 flex items-center gap-2 border-t border-line pt-3 text-xs text-dim">
      <History size={13} /> History
      <select aria-label="Browse branch history" className="ml-auto max-w-[60%] rounded-md bg-raise p-1 text-ink"
        value={branch} onChange={e => { setBrowser(undefined); setBranch(e.target.value); }}>
        <option value="">HEAD · {worktree ? browser?.status.branch : status?.branch}</option>
        {branch && !browser && <option value={branch}>{branch}</option>}
        {browser?.branches.map(b => <option key={b} value={b}>{b}</option>)}
      </select>
    </div>
    {branch && browser && !worktree && !props.isolated && branch !== status?.branch &&
      <button className="mb-2 text-xs text-dim underline" onClick={() => {
        props.onCommand('/git checkout ' + branch);
        setBranch('');
        setTimeout(props.refresh, 900);
      }}>Switch active checkout to {branch}</button>}
    {!browser ? <p className="text-xs text-dim">{browser === null ? 'History unavailable' : 'Loading history…'}</p>
      : !browser.log.length ? <p className="text-xs text-faint">No commits yet</p>
      : browser.log.map(entry => (
        <button key={entry.hash} onClick={() => { setPatch(undefined); setCommit(entry.hash); }}
          className="flex w-full items-baseline gap-2 rounded-md px-1 py-1 text-left text-xs hover:bg-hover" title={entry.subject}>
          <span className="font-mono text-ember">{entry.hash.slice(0, 8)}</span>
          <span className="min-w-0 truncate text-ink">{entry.subject}</span>
          <span className="ml-auto shrink-0 text-[10px] text-faint">{entry.when}</span>
        </button>))}
  </>;

  return <div className="flex h-full flex-col gap-2">
    {(trees.length > 0 || worktree) && <select aria-label="Browse worktree" value={worktree}
      className="w-full shrink-0 rounded-md border border-line bg-raise p-1.5 text-xs text-ink"
      onChange={e => { setWorktree(e.target.value); setBranch(''); setCommit(''); setBrowser(undefined); }}>
      <option value="">Active · {project}</option>
      {trees.map(t => <option key={t.path} value={t.path}>{t.branch} · {t.path}</option>)}
    </select>}
    {commit ? <div className="min-h-0 flex-1 overflow-auto">
      <button onClick={() => setCommit('')} className="mb-3 flex items-center gap-2 text-xs text-ink">
        <ArrowLeft size={14} /> History · {commit.slice(0, 8)}
      </button>
      {patch ? <DiffView diff={patch} /> : <p className="text-xs text-dim">{patch === null ? 'Commit unavailable'
        : patch === undefined ? 'Loading commit…' : 'No changes'}</p>}
    </div> : worktree && !browser ? <p className="text-xs text-dim">{browser === null ? 'Worktree or branch unavailable' : 'Loading worktree…'}
      {browser === null && <button className="ml-2 underline" onClick={() => { setBranch(''); props.refresh(); }}>Retry</button>}</p>
    : <div className="min-h-0 flex-1"><Changes key={worktree} {...props} worktree={worktree} history={history}
      status={worktree ? browser!.status : status} review={worktree ? null : props.review}
      checkpoints={worktree ? undefined : props.checkpoints} /></div>}
  </div>;
}

function Changes({ project, status, review, pendingCheck, recordedCheck, refresh, onCommand, checkpoints,
  isolated, threadId, history, worktree }: GitPanelProps & { history: React.ReactNode; worktree: string }): React.ReactElement {
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ path: string; text: string | null }>();
  const diffRefresh = useRef<SingleFlightRefresh<string> | null>(null);
  const file = status?.files.find(entry => entry.path === selected);
  const untracked = file?.status === '?';
  const canReadDiff = !!file;
  const [message, setMessage] = useState('');
  const [newBranch, setNewBranch] = useState<string | null>(null); // null = not editing
  const [rewindArm, setRewindArm] = useState<string | null>(null); // checkpoint id awaiting confirm
  const [otherOpen, setOtherOpen] = useState(!review?.changes.length);

  // Selected file's diff — refetched whenever the poller sees new state, so it tracks live edits.
  useEffect(() => {
    if (!selected || !canReadDiff) return undefined;
    const refresh = new SingleFlightRefresh<string>({
      expectedProject: selected,
      fetch: async () => {
        if (!worktree) return window.bimax.git.diff(selected, untracked);
        const answer = await window.bimax.git.browse({ project, worktree, file: selected });
        if (!answer?.patch) throw new Error('Diff unavailable');
        return answer.patch;
      },
      stampOf: () => null,
      onResult: (text) => setDiff(current => current?.path === selected && current.text === text ? current : { path: selected, text }),
    });
    diffRefresh.current = refresh;
    return () => { refresh.dispose(); diffRefresh.current = null; };
  }, [selected, canReadDiff, untracked, project, worktree]);
  useEffect(() => { diffRefresh.current?.request(); }, [selected, status]);

  const rows = useRef(new Map<string, HTMLButtonElement>());
  const returnFocus = useRef<string | null>(null);
  useEffect(() => {
    if (selected || !returnFocus.current) return;
    rows.current.get(returnFocus.current)?.focus();
    returnFocus.current = null;
  }, [selected]);
  function openDiff(path: string | null): void {
    if (path === null) returnFocus.current = selected;
    setDiff(undefined);
    setSelected(path);
  }

  if (!status) {
    return (
      <div className="h-full overflow-y-auto">
        {review && <TaskReviewSummary review={review} pendingCheck={pendingCheck} recordedCheck={recordedCheck} openDiff={openDiff} />}
        <p className="flex items-center gap-2 text-xs text-dim"><GitCompareArrows size={15} /> Git changes are unavailable for this project.</p>
      </div>
    );
  }

  if (selected && file) {
    const result = diff?.path === selected ? diff : undefined;
    return (
      <div className="flex h-full flex-col">
        <div className="mb-2 flex shrink-0 items-center gap-2">
          <button
            onClick={() => openDiff(null)}
            className="flex size-6 cursor-pointer items-center justify-center rounded-md text-dim hover:bg-hover hover:text-ink"
            aria-label="Back to changes"
            aria-keyshortcuts="Escape"
            onKeyDown={event => {
              if (event.key !== 'Escape' || event.target !== event.currentTarget || event.defaultPrevented) return;
              event.preventDefault();
              event.stopPropagation();
              openDiff(null);
            }}
            autoFocus
          >
            <ArrowLeft size={14} />
          </button>
          <span className="min-w-0 truncate font-mono text-xs text-ink" title={selected}>{selected}</span>
          {file && (
            <span className="ml-auto shrink-0 font-mono text-[10.5px] tabular-nums">
              <span className="text-moss">+{file.insertions}</span>{' '}
              <span className="text-rust">−{file.deletions}</span>
            </span>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
            {result?.text === null ? (
            <p role="alert" className="p-2 text-xs text-rust">Bimax could not open this diff. <button type="button" className="underline"
              onClick={() => diffRefresh.current?.request()}>Retry</button></p>
          ) : !result ? <p role="status" className="p-2 text-xs text-dim">Loading diff…</p> : <DiffView diff={result.text} />}
        </div>
      </div>
    );
  }

  const dirty = status.files.length;
  const prefix = `${project}/`;
  const attributedPaths = new Set((review?.changes ?? []).flatMap(({ file }) => {
    if (!file || file === '(unattributed)') return [];
    // Exact edits can record canonical absolute paths while Git reports project-relative paths.
    if (file.startsWith(prefix)) return [file.slice(prefix.length)];
    return file.startsWith('/') ? [] : [file.replace(/^\.\//, '')];
  }));
  const taskFiles = review ? status.files.filter((file) => attributedPaths.has(file.path)) : status.files;
  const otherFiles = review ? status.files.filter((file) => !attributedPaths.has(file.path)) : [];
  const canCheckpoint = review?.state === 'verified' && !pendingCheck;

  const fileButton = (f: GitStatusResult['files'][number]) => (
    <button
      key={f.path}
      ref={node => { if (node) rows.current.set(f.path, node); else rows.current.delete(f.path); }}
      aria-keyshortcuts="ArrowUp ArrowDown"
      onKeyDown={event => {
        if (event.target !== event.currentTarget || event.defaultPrevented || event.altKey || event.ctrlKey ||
            event.metaKey || event.shiftKey || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
        const visible = otherOpen ? [...taskFiles, ...otherFiles] : taskFiles;
        const next = visible[visible.indexOf(f) + (event.key === 'ArrowDown' ? 1 : -1)];
        event.preventDefault();
        if (next) rows.current.get(next.path)?.focus();
      }}
      onClick={() => openDiff(f.path)}
      className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ember"
      title={f.path}
    >
      <span
        className={cn(
          'w-3 shrink-0 text-center font-mono text-[11px] font-semibold',
          f.status === '?' || f.status === 'A' ? 'text-moss' : f.status === 'D' ? 'text-rust' : 'text-amber',
        )}
      >
        {f.status === '?' ? 'U' : f.status}
      </span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-dim">{f.path}</span>
      {(f.insertions > 0 || f.deletions > 0) && (
        <span className="shrink-0 font-mono text-[10px] tabular-nums">
          <span className="text-moss">+{f.insertions}</span>{' '}
          <span className="text-rust">−{f.deletions}</span>
        </span>
      )}
    </button>
  );

  return (
    <div className="flex h-full flex-col">
      {/* Branch row */}
      <div className="mb-3 flex shrink-0 items-center gap-1.5">
        <GitBranch size={13} className="shrink-0 text-ember" />
        <span className="truncate text-xs text-ink">{status.branch || '(detached)'}</span>
        {worktree ? <span className="text-xs text-faint">Read only</span>
          : isolated ? <span className="text-xs text-faint">Isolated checkout</span>
          : <button className="flex items-center gap-1 text-xs text-dim hover:text-ink" onClick={() => setNewBranch('')}>
            <Plus size={12} /> New branch
          </button>}
        {(status.ahead > 0 || status.behind > 0) && (
          <span className="flex items-center gap-0.5 text-[10.5px] text-faint tabular-nums">
            {status.ahead > 0 && <><ArrowUp size={10} />{status.ahead}</>}
            {status.behind > 0 && <><ArrowDown size={10} />{status.behind}</>}
          </span>
        )}
        <button
          onClick={refresh}
          className="ml-auto flex size-6 cursor-pointer items-center justify-center rounded-md text-dim hover:bg-hover hover:text-ink"
          title="Refresh"
        >
          <RefreshCw size={13} />
        </button>
      </div>

      {!worktree && !isolated && newBranch !== null && (
        <form
          className="mb-3 flex shrink-0 items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const name = newBranch.trim().replace(/\s+/g, '-');
            if (name) { onCommand(`/git checkout ${name}`); setTimeout(refresh, 900); }
            setNewBranch(null);
          }}
        >
          <input
            autoFocus
            value={newBranch}
            onChange={(e) => setNewBranch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setNewBranch(null); }}
            placeholder="new-branch-name"
            className="min-w-0 flex-1 rounded-md border border-line bg-well px-2 py-1 font-mono text-xs text-ink outline-none placeholder:text-faint focus:border-ember/55"
          />
          <button type="submit" className="cursor-pointer rounded-md border border-line bg-raise px-2 py-1 text-xs text-ink hover:bg-hover">
            Create
          </button>
        </form>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Only files attributed to this task belong in its changes. */}
        <h2 className="mb-1.5 text-[10.5px] font-medium tracking-[0.08em] text-faint uppercase">
          {review ? 'Task changes' : 'Changes'}{taskFiles.length ? ` · ${taskFiles.length}` : ''}
        </h2>
        {taskFiles.length === 0 ? (
          <div className="py-2 text-xs text-faint">
            {dirty === 0 ? 'No changes' : review ? 'No current working-tree files are attributed to this task.' : 'No changes'}
          </div>
        ) : (
          taskFiles.map(fileButton)
        )}

        {otherFiles.length > 0 && (
          <div className="mt-3 border-t border-line pt-2">
            <button
              onClick={() => setOtherOpen((open) => !open)}
              aria-expanded={otherOpen}
              className="flex w-full cursor-pointer items-center gap-1.5 py-1 text-[10.5px] font-medium tracking-[0.06em] text-faint uppercase hover:text-dim"
            >
              {otherOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              Other workspace changes · {otherFiles.length}
            </button>
            {otherOpen && (
              <div className="mt-1 rounded-md border border-line/70 bg-well/45 p-1">
                <div className="px-1.5 py-1 text-[10px] leading-relaxed text-faint">
                  These files were already changed or were edited outside this task.
                </div>
                {otherFiles.map(fileButton)}
              </div>
            )}
          </div>
        )}

        {review && <div className="mt-3"><TaskReviewSummary review={review} pendingCheck={pendingCheck}
          recordedCheck={recordedCheck} openDiff={openDiff} /></div>}

        {/* Time Machine — checkpoints from ui_snapshot (protocol v2; section hidden on v1 engines).
            Rewind is destructive → two-step inline confirm, red, per the UX guardrails. */}
        {checkpoints && (
          <div className="mt-4">
            <div className="mb-1.5 flex items-center gap-1 text-[10.5px] font-medium tracking-[0.08em] text-faint uppercase">
              <Camera size={11} /> Checkpoints
              <button
                onClick={() => { if (canCheckpoint) onCommand('/checkpoint verified task'); }}
                disabled={!canCheckpoint}
                title={canCheckpoint ? 'Snapshot the verified working tree now' : 'Verify this task after its latest edit before checkpointing'}
                className="ml-auto flex cursor-pointer items-center gap-1 rounded-md border border-line bg-raise px-1.5 py-0.5 text-[10.5px] font-normal tracking-normal text-dim normal-case hover:bg-hover hover:text-ink disabled:cursor-default disabled:opacity-35 disabled:hover:bg-raise disabled:hover:text-dim"
              >
                <Camera size={10} className="text-ember" /> Checkpoint now
              </button>
            </div>
            {checkpoints.length === 0 ? (
              <div className="py-1 text-xs text-faint">No checkpoints yet.</div>
            ) : (
              checkpoints.map((c) => (
                <div key={c.id} className="group flex items-center gap-1.5 py-0.5 text-xs">
                  {c.auto
                    ? <Dot size={13} className="shrink-0 text-faint" />
                    : <Star size={11} className="shrink-0 text-amber" />}
                  <span className="min-w-0 truncate text-dim" title={`${c.id} — ${c.label}`}>{c.label}</span>
                  <span className="ml-auto shrink-0 text-[10px] whitespace-nowrap text-faint tabular-nums">{relTs(c.ts)}</span>
                  {rewindArm === c.id ? (
                    <span className="flex shrink-0 items-center gap-1">
                      <button
                        onClick={() => { onCommand(`/rewind ${c.id}`); setRewindArm(null); setTimeout(refresh, 900); }}
                        className="cursor-pointer rounded-md bg-rust px-1.5 py-0.5 text-[10.5px] font-medium text-bg hover:bg-rust/85"
                      >
                        Rewind
                      </button>
                      <button
                        onClick={() => setRewindArm(null)}
                        className="cursor-pointer rounded-md border border-line px-1.5 py-0.5 text-[10.5px] text-dim hover:bg-hover"
                      >
                        ✕
                      </button>
                    </span>
                  ) : (
                    <button
                      onClick={() => setRewindArm(c.id)}
                      title={`Restore working tree to ${c.id} (a safety checkpoint is taken first)`}
                      className="shrink-0 cursor-pointer rounded-md p-0.5 text-faint opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-rust"
                    >
                      <Undo2 size={12} />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {history}
        {!worktree && <details className="mt-3 border-t border-line pt-2 text-xs text-dim">
          <summary className="cursor-pointer">GitHub &amp; remote</summary>
          <GitHubPanel key={status.branch} />
        </details>}
      </div>

      {!worktree && isolated && threadId && dirty > 0 && (
        <div className="flex shrink-0 justify-end border-t border-line pt-2"><IsolatedHandoff threadId={threadId} /></div>
      )}
      {!worktree && !isolated && <details className="mt-2 shrink-0 border-t border-line pt-2">
        <summary className="w-fit cursor-pointer rounded-sm pb-1 text-xs text-dim focus-visible:outline-2 focus-visible:outline-ember">
          Commit changes
        </summary>
      {/* Commit box — routes through the engine (/git commit) for ledger visibility. */}
      <form
        className="mt-1"
        onSubmit={(e) => {
          e.preventDefault();
          const msg = message.trim();
          if (!msg || dirty === 0) return;
          onCommand(`/git commit ${msg}`);
          setMessage('');
          setTimeout(refresh, 900);
        }}
      >
        <textarea
          rows={2}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.target as HTMLElement).closest('form')?.requestSubmit();
          }}
          placeholder={dirty ? 'Commit message…' : 'Nothing to commit'}
          disabled={dirty === 0}
          className="w-full resize-none rounded-md border border-line bg-well px-2 py-1.5 text-xs text-ink outline-none placeholder:text-faint focus:border-ember/55 disabled:opacity-50"
        />
        {otherFiles.length > 0 && (
          <div className="mt-1 text-[10px] leading-relaxed text-amber/85">
            Repository commit includes all {dirty} dirty files — {otherFiles.length} {otherFiles.length === 1 ? 'is' : 'are'} outside this task.
          </div>
        )}
        <button
          type="submit"
          disabled={dirty === 0 || !message.trim()}
          className="mt-1.5 w-full cursor-pointer rounded-md bg-ember/90 py-1.5 text-xs font-medium text-bg hover:bg-ember disabled:cursor-default disabled:opacity-40"
        >
          {otherFiles.length > 0 ? 'Commit entire working tree' : `Commit ${dirty > 0 ? `${dirty} file${dirty === 1 ? '' : 's'}` : ''}`}
        </button>
      </form>
      </details>}
    </div>
  );
}
