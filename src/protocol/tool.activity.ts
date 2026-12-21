/** Keep the renderer and the public activity summary on the same receipt semantics. */
export interface ActivityResult {
  listedDirectories?: string[];
  toolName: string;
  input: string;
  status: 'running' | 'success' | 'error';
  outcome?: 'ok' | 'error' | 'rejected' | 'blocked';
  exitCode?: number;
  commandRunning?: boolean;
  verificationProblem?: 'failed' | 'empty' | 'missing' | 'changed';
}

export function toolProblem(call: ActivityResult): string | undefined {
  if (call.outcome === 'blocked') return 'Blocked';
  if (call.outcome === 'rejected') return 'Declined';
  if (call.exitCode !== undefined && call.exitCode !== 0) return 'Exit ' + call.exitCode;
  if (call.verificationProblem) return ({
    failed: 'Check failed', empty: 'No tests ran', missing: 'Missing result', changed: 'Inputs changed',
  })[call.verificationProblem];
  if (call.status === 'error' || call.outcome === 'error') return 'Failed';
  return undefined;
}

export function groupProblem(calls: readonly (ActivityResult & { recovered?: boolean })[]): string | undefined {
  const problems = calls.filter(call => !call.recovered).map(toolProblem).filter(Boolean);
  if (!problems.length) return undefined;
  if (calls.length === 1) return problems[0];
  const blocked = problems.filter(reason => reason === 'Blocked' || reason === 'Declined').length;
  const failed = problems.length - blocked;
  return [failed && failed + ' failed', blocked && blocked + ' not run'].filter(Boolean).join(' · ');
}

export function readPaths(call: ActivityResult, includeDirectories = false): string[] {
  if (call.toolName !== 'ReadFileTool') return [];
  try {
    const input = JSON.parse(call.input);
    return [input.path, ...(Array.isArray(input.relatedPaths) ? input.relatedPaths : [])]
      .filter((path): path is string => typeof path === 'string' && !!path &&
        (includeDirectories || !call.listedDirectories?.includes(path)));
  } catch { return []; }
}
