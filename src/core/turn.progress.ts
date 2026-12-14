import { readPaths, toolProblem, type ActivityResult } from '../protocol/tool.activity';

/** UI fallback for silent rounds. Summarize observed work, never infer intent
 * or quote output, arbitrary commands, private reasoning or provider text. */
export class TurnProgress {
  private since = Date.now();
  private count = 0;
  private folders = new Set<string>();
  private examples = new Set<string>();
  private lastCheck?: string;
  private problem?: string;
  private lastShown?: string;

  reset(): void {
    this.since = Date.now();
    this.count = 0;
    this.folders.clear();
    this.examples.clear();
    this.lastCheck = this.problem = undefined;
  }

  record(call: ActivityResult): void {
    this.count++;
    const issue = toolProblem(call);
    if (call.toolName === 'BashTool') {
      let command: unknown;
      try { command = JSON.parse(call.input).command; } catch { /* opaque command */ }
      // Only describe an exact foreground producer. An arbitrary pipeline
      // exiting zero or a background launch says nothing about test success.
      if (typeof command === 'string' && /^(npm|pnpm|yarn) (run )?(test|lint|typecheck|check)$/.test(command)) {
        if (issue) this.problem = command + ' reported ' + issue.toLowerCase() + '.';
        else if (call.commandRunning) this.lastCheck = command + ' started in the background.';
        else if (call.exitCode === 0) this.lastCheck = command + ' exited successfully.';
      }
    }
    if (issue || call.status !== 'success') return;
    for (const file of readPaths(call)) {
      const parts = file.split(/[/\\]/);
      const clean = (s: string) => s.replace(/[^\p{L}\p{N}._ -]/gu, '').slice(0, 50);
      const name = clean(parts.pop() ?? '');
      const folder = clean(parts.pop() ?? '');
      if (name) this.examples.add(name);
      if (folder && folder !== '.') this.folders.add(folder);
    }
  }

  afterRound(): string | undefined {
    if (this.count < 5 && (this.count < 2 || Date.now() - this.since < 20_000)) return undefined;
    const areas = [...this.folders].slice(-2);
    const files = [...this.examples].slice(-2);
    let update = this.problem ?? this.lastCheck;
    if (!update && areas.length === 2) update = 'I’ve looked through files in ' + areas.join(' and ') + '.';
    if (!update && files.length === 2) update = 'I’ve checked the code in ' + files.join(' and ') + '.';
    this.reset();
    // The activity chips already show individual calls and counts.
    if (!update || update === this.lastShown) return undefined;
    this.lastShown = update;
    return update;
  }
}
