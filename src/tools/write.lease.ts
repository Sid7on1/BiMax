import path from 'node:path';
import fs from 'node:fs';
import { markWorkerEffect } from '../core/worker.recovery';
import { claimWrite } from '../core/file.claims';
import { isApprovalReadOnlyShellCommand } from './shell.readonly';
import { writesFile } from './edit.capabilities';
import { canonicalTarget, within } from './thread.scope';
import { resolvePath } from './path.util';
import { classifiedError } from './outcome';

// Run after normal permission checks. A claim is only exclusion, never authorization.
export async function leaseToolWrite(
  name: string,
  args: Record<string, unknown>,
  cwd: string,
  readOnly: boolean,
  offline: boolean,
) {
  const command = name === 'GitTool' || name === 'BashTool';
  const mutation = writesFile(name, args) || name === 'DeleteTool' || name === 'CreateDirectoryTool';
  if (
    !mutation &&
    (!command || offline || (name === 'BashTool' ? isApprovalReadOnlyShellCommand(args.command) : readOnly))
  )
    return undefined;
  const root = fs.realpathSync(process.env.BIMAX_THREAD_ROOT || cwd);
  if (process.env.BIMAX_WRITE_OWNER && command && !process.env.BIMAX_WORKER_ISOLATED)
    throw classifiedError(
      'This worker needs an isolated worktree for an unrestricted command.',
      'permission',
      'blocked',
    );
  // The shell registry owns the lease for the entire background process lifetime.
  if (name === 'BashTool' && args.background) return undefined;
  const raw = name === 'MultiEditTool' && Array.isArray(args.edits) ? args.edits.map((e) => e?.path) : [args.path];
  const targets = new Set<string>();
  if (mutation) {
    for (const file of raw) {
      if (typeof file !== 'string' || !file) continue;
      const absolute = resolvePath(file, cwd);
      const target = await canonicalTarget(absolute);
      if (within(root, target)) {
        const relative = path.relative(root, target);
        if (/^\.bimax[/\\]claims\.json(?:\.|$)/i.test(relative))
          throw classifiedError('The coordination ledger is in use.', 'permission', 'blocked');
        targets.add(relative || '**');
      } else targets.add('**');
      const st = fs.lstatSync(absolute, { throwIfNoEntry: false });
      if (st?.isFile() && st.nlink > 1) targets.add('**');
    }
  }
  const release = claimWrite(root, targets.size ? [...targets] : ['**']);
  try {
    markWorkerEffect();
  } catch (error) {
    release();
    throw error;
  }
  return release;
}
