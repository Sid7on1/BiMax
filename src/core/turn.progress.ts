import { readPaths, toolProblem, type ActivityResult } from '../protocol/tool.activity';

/** Per-turn, UI-only fallback when a provider sends tools without commentary.
 * Keep no command output, thought text or file contents in this accumulator. */
export class TurnProgress {
  private since = Date.now();
  private count = 0;
  private problems = 0;
  private commands = 0;
  private reads = 0;
  private paths = new Set<string>();

  reset(): void {
    this.since = Date.now();
    this.count = this.problems = this.commands = this.reads = 0;
    this.paths.clear();
  }

  record(call: ActivityResult): void {
    this.count++;
    if (toolProblem(call)) { this.problems++; return; }
    if (call.toolName === 'BashTool') this.commands++;
    const paths = readPaths(call);
    if (paths.length) this.reads++;
    for (const path of paths) this.paths.add(path);
  }

  afterRound(): string | undefined {
    if (this.count < 5 && (this.count < 2 || Date.now() - this.since < 20_000)) return undefined;
    const parts: string[] = [];
    if (this.paths.size) {
      const names = [...this.paths].slice(-2).map(path => path.split(/[/\\]/).pop()!
        .replace(/[^\p{L}\p{N}._ -]/gu, '').slice(0, 60)).filter(Boolean);
      const examples = names.length ? ' (' + names.join(', ') + ')' : '';
      parts.push('Read ' + this.paths.size + (this.paths.size === 1 ? ' file' : ' files') + examples);
    }
    if (this.commands) parts.push('Ran ' + this.commands + (this.commands === 1 ? ' command' : ' commands'));
    const other = this.count - this.reads - this.commands - this.problems;
    if (other) parts.push('Completed ' + other + (other === 1 ? ' tool call' : ' tool calls'));
    if (this.problems) parts.push(this.problems + (this.problems === 1 ? ' tool call needs attention' : ' tool calls need attention'));
    this.reset();
    return parts.join('. ') + '.';
  }
}
