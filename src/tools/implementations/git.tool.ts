import { execFileSync } from 'child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { FileSystemVeto } from '../../governor/fs.veto';
import { IGovernor, SHIFT_COMMIT } from '../../core/interfaces';
import { buildTool } from '../tool.factory';
import { getGitStatus, gitDiff, gitLog, isGitRepo } from '../../engine/git';
import { engineEvents } from '../../engine/events';
import { loadCompiler } from '../../utils/compiler';
import { isMainShift } from '../../core/shift.tools';

function pendingPaths(status: NonNullable<ReturnType<typeof getGitStatus>>) {
  const rows = Object.entries({ untracked: status.untracked, modified: status.modified, added: status.added, deleted: status.deleted })
    .filter(([, paths]) => paths.length)
    .map(([kind, paths]) => kind + ': ' + JSON.stringify(paths.slice(0, 60)));
  return rows.length ? '\nPaths still pending (review before committing):\n' + rows.join('\n').slice(0, 4000) : '';
}

// Catch the common case where a milestone passes in a dirty worktree but
// cannot load from Git. Restrict the check to literal, relative imports of
// known untracked files. Never stage those files implicitly.
function missingImports(root: string, paths: string[], untracked: string[]): string[] {
  const omitted = new Set(untracked.filter(file => !paths.includes(file)));
  if (!omitted.size) return [];
  const missing = new Set<string>();
  for (const file of paths) {
    if (!/\.(?:[cm]?[jt]sx?|html?)$/i.test(file)) continue;
    const full = path.join(root, file);
    if (fs.statSync(full).size > 512 * 1024) continue;
    const source = fs.readFileSync(full, 'utf8');
    const scripts = /\.html?$/i.test(file)
      ? Array.from(source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi), match => match[1])
      : [source];
    for (const script of scripts) {
      for (const { fileName } of loadCompiler().preProcessFile(script, true, true).importedFiles) {
        if (!/^\.{1,2}\//.test(fileName)) continue;
        const relative = path.normalize(path.join(path.dirname(file), fileName));
        if (omitted.has(relative)) missing.add(relative);
      }
    }
  }
  return [...missing];
}

// B1 — agent-callable git. Read actions (status/diff/log) run freely; mutating actions
// (add/commit) are routed through the Governor's OS_COMMAND path (reusing its veto / plan-mode
// blocking / interactive prompt) and use execFileSync arg-arrays so commit messages can't
// inject shell. Intentionally does NOT push — outward-facing actions stay manual.

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', maxBuffer: 4 * 1024 * 1024 });
}

// Never grant a shell string or an unrestricted "git add -A" for a shift.
// Restrict automatic checkpoints to named, ordinary files on the assigned branch.
async function shiftCommit(governor: IGovernor, cwd: string, paths: string[], message: string, beforeStage: () => void, signal?: AbortSignal) {
  const branch = process.env.BIMAX_SHIFT_BRANCH;
  const root = process.env.BIMAX_THREAD_ROOT;
  if (!root || !branch || !/^bimax\/night-[a-z0-9-]+$/.test(branch) || cwd !== root || Number(process.env.BIMAX_SUBAGENT_DEPTH) > 0 ||
      !fs.lstatSync(path.join(root, '.git')).isFile() || !/^milestone:\s+\S/.test(message) ||
      !paths.length || paths.some(file => !/^(?:[\w.-]+\/)*[\w.-]+$/.test(file) ||
        file.split('/').some(part => /^(?:\.{1,2}|\.git|\.bimax|\.breakglass|\.env(?:\..*)?)$/i.test(part))))
    throw new Error('Use GitTool commit from the assigned checkout, a milestone: message and explicit relative file paths.');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const local = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'commit.gpgSign=false', '--literal-pathspecs', ...args], { cwd, env, timeout: 30_000, encoding: 'utf8' }).trim();
  // A linked checkout has its own index. Wait only before dispatch, never
  // delete someone else's lock or replay an uncertain add or commit.
  const lock = path.resolve(root, local('rev-parse', '--git-path', 'index.lock'));
  for (const ms of [25, 50, 100, 200, 400]) {
    if (!fs.existsSync(lock)) break;
    await delay(ms, undefined, { signal });
  }
  if (fs.existsSync(lock))
    return 'Error: The Git index is busy. Nothing was staged or committed. Check Git status before retrying.';
  const veto = new FileSystemVeto();
  for (const file of paths) await veto.checkVeto(path.join(root, file));
  await governor.approveTaskExecution('OS_COMMAND', { tool: 'GitTool', context: { cwd },
    command: `git add -- ${paths.join(' ')} && git commit`, isDestructive: true, [SHIFT_COMMIT]: true });
  signal?.throwIfAborted();
  for (const file of paths) {
    const absolute = path.join(root, file);
    const stat = fs.lstatSync(absolute);
    if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(absolute) !== absolute)
      throw new Error('Milestone commits require regular files inside this checkout.');
  }
  if (local('rev-parse', '--show-toplevel') !== root || local('branch', '--show-current') !== branch)
    throw new Error('The assigned shift branch changed. Review the checkout.');
  // A repeated commit of the same paths has no effect. Report it before
  // touching the index so the recorder can distinguish it from a partial
  // add/commit. Do not include unrelated pending changes.
  if (!local('--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...paths))
    return 'Error: No changes in the named paths. Nothing was staged or committed. Check GitTool status and log. Do not repeat the same commit.';
  const review = process.env.BIMAX_SHIFT_REVIEW === '1';
  if (review) {
    const missing = missingImports(root, paths, local('ls-files', '-z', '--others', '--exclude-standard').split('\0').filter(Boolean));
    if (missing.length)
      return 'Error: Untracked files are imported by this milestone. Nothing was staged or committed. Review these paths and include the required files explicitly: ' + JSON.stringify(missing).slice(0, 2400);
    signal?.throwIfAborted();
  }
  signal?.throwIfAborted();
  beforeStage();
  local('add', '--', ...paths);
  const committed = local('commit', '--only', '-m', message, '--', ...paths);
  // The workspace fingerprint includes the commit, even if all file
  // contents are identical. Expire pre-commit checks at the source.
  engineEvents.emit('night_shift_commit');
  const status = review && getGitStatus(root, true);
  return committed + (status ? pendingPaths(status) : '') +
    '\nCommit saved. Run the project checks again on this commit before calling finish.';
}

export const createGitTool = (governor: IGovernor) => buildTool({
  name: 'GitTool',
  description: `Run local git operations on the workspace.

# Actions (pass as \`action\`)
- \`status\` — branch + staged/modified/untracked counts.
- \`diff\` — unstaged diff (optionally limited to \`paths\`).
- \`log\` — recent commits.
- \`add\` — stage \`paths\` (default: everything).
- \`commit\` — stage + commit with your \`message\`. Stages ONLY \`paths\` when given; with no \`paths\` it stages EVERYTHING, including untracked files — pass \`paths\` whenever the working tree may hold unrelated changes, so they don't ride along. Compose a concise, conventional message describing the change.

Does NOT push. Use commit to checkpoint a logical unit of work.`,
  isDestructive: false, // per-action governance handled inside
  /**
   * Per-call: the reporting actions read the repo and may overlap with sibling calls, while `add`
   * and `commit` mutate the index and must hold the turn's barrier. Unknown or missing actions
   * fail closed to exclusive.
   */
  isConcurrencySafe: (args: any) => ['status', 'diff', 'log'].includes(args?.action),
  schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['status', 'diff', 'log', 'add', 'commit'], description: 'The git operation.' },
      message: { type: 'string', description: 'Commit message (required when action is "commit").' },
      paths: { type: 'string', description: 'Optional space-separated paths for add/diff/commit (default: all).' },
    },
    required: ['action'],
  },
  execute: async (args: { action: string; message?: string; paths?: string }, context?: any) => {
    const cwd = context?.cwd || process.cwd();
    if (!isGitRepo(cwd)) return 'Error: not a git repository (run `git init` first).';
    if (process.env.BIMAX_ISOLATED_PROJECT === '1' && (args.action === 'add' || args.action === 'commit')) {
      return 'Git staging and commits are unavailable in an isolated checkout. Review the edits in Bimax.';
    }

    switch (args.action) {
      case 'status': {
        const detailed = isMainShift();
        const s = getGitStatus(cwd, detailed);
        if (!s) return 'Repository has no commits yet (unborn HEAD). Stage and commit to create the first commit.';
        return `On ${s.branch} · added +${s.added.length} modified ~${s.modified.length} deleted -${s.deleted.length} untracked ?${s.untracked.length}` +
          (detailed ? pendingPaths(s) : '');
      }
      case 'log':
        return gitLog(cwd, 15) || 'No commits yet.';
      case 'diff':
        return gitDiff(cwd, args.paths?.trim() || undefined) || 'No changes.';
      case 'add': {
        if (process.env.BIMAX_UNATTENDED === '1' && process.env.BIMAX_SHIFT_BRANCH)
          return 'Long runs must commit named files together with a milestone message. Standalone staging is disabled.';
        const paths = args.paths?.trim() ? args.paths.trim().split(/\s+/) : ['-A'];
        await governor.approveTaskExecution('OS_COMMAND', { command: `git add ${paths.join(' ')}`, isDestructive: true });
        git(['add', ...paths], cwd);
        return `Staged: ${paths.join(' ')}`;
      }
      case 'commit': {
        if (!args.message?.trim()) return 'Error: commit requires a non-empty `message`.';
        // Honor `paths` exactly like `add` does: a scoped commit must not sweep up unrelated
        // working-tree changes (the description promises this — keep them in lockstep).
        const commitPaths = args.paths?.trim() ? args.paths.trim().split(/\s+/) : ['-A'];
        if (process.env.BIMAX_UNATTENDED === '1' && process.env.BIMAX_SHIFT_BRANCH) {
          let staging = false;
          try {
            return await shiftCommit(governor, cwd, args.paths?.trim() ? commitPaths : [], args.message.trim(),
              () => { staging = true; }, context?.signal);
          } catch (error) {
            if (!staging) context?.reportToolNotRun?.();
            throw error;
          }
        }
        await governor.approveTaskExecution('OS_COMMAND', { command: `git add ${commitPaths.join(' ')} && git commit`, isDestructive: true });
        const scoped = !!args.paths?.trim();
        git(scoped ? ['--literal-pathspecs', 'add', '--', ...commitPaths] : ['add', '-A'], cwd);
        try {
          const out = git(scoped ? ['--literal-pathspecs', 'commit', '--only', '-m', args.message.trim(), '--', ...commitPaths] : ['commit', '-m', args.message.trim()], cwd);
          return out.trim() || 'Committed.';
        } catch (e: any) {
          return `Commit failed: ${(e.stdout || e.stderr || e.message).toString().trim()}`;
        }
      }
      default:
        return `Unknown action: ${args.action}. Use status|diff|log|add|commit.`;
    }
  },
}, governor);
