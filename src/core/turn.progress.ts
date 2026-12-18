import { readPaths, toolProblem, type ActivityResult } from '../protocol/tool.activity';

/** UI fallback for silent rounds. Summarize observed work, never infer intent
 * or quote output, arbitrary commands, private reasoning or provider text. */
export class TurnProgress {
  private since = Date.now();
  private count = 0;
  private areas = new Map<string, string>();
  private seen = new Set<string>();
  private fresh = 0;
  private lastCheck?: string;
  private problem?: string;
  private lastShown?: string;

  reset(): void {
    this.since = Date.now();
    this.count = 0;
    this.areas.clear();
    this.fresh = 0;
    this.lastCheck = this.problem = undefined;
  }

  record(call: ActivityResult, checks?: readonly { command: string; exitCode: number }[]): void {
    this.count++;
    const issue = toolProblem(call);
    if (call.toolName === 'BashTool') {
      let command: unknown;
      try { command = JSON.parse(call.input).command; } catch { /* opaque command */ }
      // Only describe an exact foreground producer. An arbitrary pipeline
      // exiting zero or a background launch says nothing about test success.
      const visibleCheck = /^(npm|pnpm|yarn) (run )?(test|lint|typecheck|check)$/;
      // Wrapped commands can exit zero even when their producer failed.
      // Trust only traced producers, never the pipeline or its raw output.
      if (checks?.length && !call.commandRunning) {
        const known = checks.filter(check => visibleCheck.test(check.command));
        const failed = known.find(check => check.exitCode !== 0);
        if (failed) this.problem = failed.command + ' exited with code ' + failed.exitCode + '.';
        else if (!issue && known.length) this.lastCheck = [...new Set(known.map(check => check.command))].join(' and ') + ' exited successfully.';
      } else if (typeof command === 'string' && visibleCheck.test(command)) {
        if (issue) this.problem = command + ' reported ' + issue.toLowerCase() + '.';
        else if (call.commandRunning) this.lastCheck = command + ' started in the background.';
        else if (call.exitCode === 0) this.lastCheck = command + ' exited successfully.';
      }
    }
    if (issue || call.status !== 'success') return;
    for (const file of readPaths(call)) {
      const parts = file.split(/[/\\]/);
      const clean = (s: string) => s.replace(/[^\p{L}\p{N}._ -]/gu, '').slice(0, 50);
      if (this.seen.has(file)) continue;
      this.seen.add(file);
      this.fresh++;
      const name = clean(parts.pop() ?? '');
      // Parent folders such as src and lib alone give no sense of where
      // the work moved. Never surface an absolute path or raw tool output.
      const parent = clean(parts.pop() ?? '');
      const area = parts.length && parent && !/^(?:[A-Za-z]:|[\\/])/.test(file)
        ? clean(parts.pop() ?? '') + '/' + parent : parent;
      if (name && !name.startsWith('.') && parent && parent !== '.' && parent !== '..')
        this.areas.set(area, name);
    }
  }

  afterRound(): string | undefined {
    if (this.count < 5 && (this.count < 2 || Date.now() - this.since < 20_000)) return undefined;
    const areas = [...this.areas.keys()];
    let update = this.problem ?? this.lastCheck;
    // Give a single coverage milestone for a stretch of silent reads. The
    // activity timeline already names every file. Never invent a finding.
    if (!update && this.fresh >= 2) {
      if (areas.length) {
        const recent = areas.slice(-2);
        const examples = [...new Set(recent.map(area => this.areas.get(area)))].join(' and ');
        const shared = recent.length === 2 && recent[0].split('/')[0] === recent[1].split('/')[0];
        const regions = shared ? recent.map(area => area.split('/').at(-1)) : recent;
        update = 'I’ve read ' + examples + ' in ' + regions.join(' and ') + '.';
      } else {
        update = this.fresh === this.seen.size
          ? 'I’ve read ' + this.fresh + ' files so far.'
          : 'I’ve read ' + this.fresh + ' more files (' + this.seen.size + ' total).';
      }
    }
    this.reset();
    // The activity chips already show individual calls and counts.
    if (!update || update === this.lastShown) return undefined;
    this.lastShown = update;
    return update;
  }
}
