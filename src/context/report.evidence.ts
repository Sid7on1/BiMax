import { evidenceLimits as policy } from './evidence.limits';
import { sourceExcerpt } from '../memory/recall';
import { hashFileText } from '../memory/file-state-cache';
import { redactLedgerText } from '../core/execution.ledger';
import { offlineProjectCheck } from '../tools/shell.checks';
import { readPaths } from './working.set';
import { activeHumanMessages, activeRequestText, isHumanRequest } from './history';
import { gitInventory, groupedListing, listingPaths } from './report.inventory';
import type { TodoItem } from '../tools/implementations/todo.tool';
import type { Message } from '../core/llm.provider';

// Charge only observations that actually went back into another request.
// User text, prior tasks, system instructions and first views are free.
// Use the normal working view for investigation pressure. A smaller
// follow-up projection must not buy more rounds of repeated inspection.
// This is independent of actual request and spend accounting.
export class DiscoveryLoad {
  private seen = new Set<string>();
  private replayed = 0;
  private command = false;
  private delegated = false;
  private readonly observed = new Set<string>();
  private readonly samples = new Set<string>();
  private overlappingRounds = 0;
  // A decision hint only. It never changes the evidence budget or tool list.
  get probesOverlap() { return this.overlappingRounds >= 2; }

  record(view: readonly Message[], beforeFocus?: ReadonlyMap<Message, number>): void {
    const previous = this.seen;
    this.seen = new Set();
    let total = 0, overlap = 0;
    const fresh = new Set<string>();
    for (let i = view.length - 1; i >= 0; i--) {
      const m = view[i];
      if (isHumanRequest(m)) break;
      if (m.role === 'assistant' && m.tool_calls?.some(c => c.function.name === 'SpawnSubagentTool')) {
        this.delegated = true;
      }
      if (m.role !== 'tool' || !m.tool_call_id || typeof m.content !== 'string') continue;
      if (m.commandResult?.exitCode != null && !m.commandResult.running) this.command = true;
      if (previous.has(m.tool_call_id)) this.replayed += beforeFocus?.get(m) ?? m.content.length;
      this.seen.add(m.tool_call_id);
      // Replaying the same history is not another experiment. Count only
      // distinct, completed observations, and never retain their raw values.
      const result = m.commandResult;
      if (previous.has(m.tool_call_id) || this.observed.has(m.tool_call_id) ||
          m.observationFailed || result?.exitCode !== 0 || result.running ||
          result.failedToStart || result.stale || result.verificationProblem ||
          m.content.length > policy.chunk || !m.content.startsWith('<untrusted source="shell: ')) continue;
      const shell = observation(m.content);
      if (typeof shell === 'string' || typeof shell.data.stdout !== 'string' ||
          shellObservation(m, shell) !== 'exited zero') continue;
      this.observed.add(m.tool_call_id);
      if (this.observed.size > 512) this.observed.delete(this.observed.values().next().value!);
      for (const line of shell.data.stdout.split('\n', 64)) {
        const value = line.trim();
        if (value) fresh.add(hashFileText(value));
      }
    }
    for (const hash of fresh) {
      total++;
      if (this.samples.delete(hash)) overlap++;
      this.samples.add(hash);
      if (this.samples.size > 256) this.samples.delete(this.samples.values().next().value!);
    }
    if (total) this.overlappingRounds = overlap * 2 > total ? this.overlappingRounds + 1 : 0;
  }

  pressure(repeated: boolean, worker: boolean, throttled = false): 'normal' | 'focus' | 'report' {
    // A worker is responsible for one scope. Leave room for the parent's
    // synthesis when the same material is being resent across both loops.
    const allowance = worker ? policy.reportTotal / 2 : policy.reportTotal;
    const passes = this.replayed / allowance;
    // Let the agent close missing evidence or start an edit with tools
    // available. Only sustained overlap or parallel exploration warrants
    // finishing early. A worker owns a narrower part of the same budget.
    if (passes < policy.recent) return 'normal';
    if ((repeated || worker || (this.delegated && this.command)) &&
        passes >= policy.recent + (worker || throttled ? 1 : 2))
      return 'report';
    return 'focus';
  }
}

// Preserve the source label and decode a shell result once. Otherwise a
// line-oriented excerpt treats an entire escaped stdout as one long line,
// and the final handoff escapes it yet again. Keep unknown formats verbatim.
function observation(text: string) {
  if ((!text.startsWith('<untrusted source="shell: ') && !text.startsWith('<untrusted source="worker: ')) ||
      !text.endsWith('\n</untrusted>')) return text;
  const split = text.indexOf('\n');
  try {
    const body = JSON.parse(text.slice(split + 1, -'\n</untrusted>'.length));
    if (body && typeof body === 'object' && !Array.isArray(body))
      return { label: text.slice(0, split), data: body };
  } catch { /* an excerpt may not be valid JSON */ }
  return text;
}

// Keep status evidence separate from stdout. Only the shell wrapper supplies
// these receipts. Never interpret text printed by a program as a verdict.
function checkReceipts(data: unknown) {
  if (!Array.isArray(data)) return undefined;
  return data.slice(0, 16).flatMap(item =>
    typeof item?.command === 'string' && Number.isInteger(item.exitCode)
      ? [{command: item.command.slice(0, 180), exitCode: item.exitCode}] : []);
}

// Transient suffix for an existing discovery round. A tool observation can
// be far behind the latest reads, particularly after a background check.
// Use the projected result, never query a task by a model-supplied ID.
export function discoveryFocus(history: Message[], items: readonly TodoItem[]): Message {
  const start = history.indexOf(activeHumanMessages(history).at(-1)!);
  const commands = new Map<string, string>();
  const outcomes: object[] = [];
  for (const m of start < 0 ? [] : history.slice(start + 1)) {
    for (const c of m.role === 'assistant' ? m.tool_calls ?? [] : []) {
      if (c.function.name !== 'BashTool') continue;
      try {
        const command = JSON.parse(c.function.arguments)?.command;
        if (typeof command === 'string' && command.length <= 4096 && offlineProjectCheck(command))
          commands.set(c.id, command);
      } catch { /* malformed calls have no check evidence */ }
    }
    const command = m.role === 'tool' && m.tool_call_id && commands.get(m.tool_call_id);
    if (!command || !m.commandResult || typeof m.content !== 'string') continue;
    const raw = observation(m.content);
    const data = typeof raw === 'string' ? undefined : raw.data;
    outcomes.push({command:command.slice(0,180), result:m.commandResult, state:data?.state,
      shellExitCode:data?.shellExitCode, failed:!!(m.observationFailed || data?.failure),
      checks:checkReceipts(data?.checks)});
  }
  const open = items.filter(item => item.status !== 'completed').slice(0,12).map(item => item.content.slice(0,160));
  const context = open.length || outcomes.length ? redactLedgerText(JSON.stringify({open, checks:outcomes.slice(-4)}))
    .replace(/<(\/?)untrusted/gi, '<$1untrusted-quoted') : '';
  return {role:'user',origin:'engine',content:
    'Reuse the evidence already collected. If the request requires a change and the cause is established, act within scope. For diagnosis alone, answer once supported. ' +
    'Before further calls, identify the unresolved requirement or decision that would change. Group independent reads. ' +
    'Reuse recorded results. If a check stopped early, consider independent checks that still answer an open question. ' +
    'Do not repeat a blocked action. Honor requested checks and verify implementation claims against source.' +
    (context ? '\n<untrusted source="open plan items and recent check attempts">\n' + context + '\n</untrusted>' : '')};
}

// Index compact declarations from complete, already observed objects. A
// negative search, a prefix of a file or a path is never a declaration.
// Do not resolve paths, load additional files or parse executable config.
function declarations(text: string, paths: string[], manifests?: Map<string, string>) {
  if (!paths.length || !text.startsWith('<untrusted source="file: ') || !text.endsWith('\n</untrusted>')) return [];
  const body = text.slice(text.indexOf('\n') + 1, -'\n</untrusted>'.length);
  const parts = paths.length === 1 ? [body] : body.split(/\n(?=--- [^\n]+ ---\n)/);
  if (parts.length !== paths.length) return [];
  return parts.flatMap((part, index) => {
    const path = paths[index];
    const header = '--- ' + path + ' ---\n';
    if (parts.length > 1 && !part.startsWith(header)) return [];
    const raw = (parts.length > 1 ? part.slice(header.length) : part).trim();
    if (raw.length > 64_000 || !/^(?:1: )?\{/.test(raw)) return [];
    let json = raw;
    if (raw.startsWith('1: ')) {
      const lines = raw.split('\n');
      if (!lines.every((line, i) => line.startsWith((i + 1) + ': '))) return [];
      json = lines.map(line => line.slice(line.indexOf(': ') + 2)).join('\n');
    }
    try {
      const parsed = JSON.parse(json);
      const scripts = /(?:^|\/)package\.json$/.test(path) && parsed?.scripts;
      const names = scripts && typeof scripts === 'object' && !Array.isArray(scripts)
        ? Object.keys(scripts).filter(name => typeof scripts[name] === 'string') : undefined;
      const entries = Object.entries(parsed).slice(0, 24);
      const fields = entries.map(([name, value]) => {
        const literal = JSON.stringify(value);
        return literal.length <= 180 ? [name, value] : [name, { omitted: true }];
      });
      const record = redactLedgerText(JSON.stringify({path, observedFields: Object.fromEntries(fields)}));
      const records = record.length <= 1200 ? [record] : [];
      if (names && names.length <= 128) {
        const declared = redactLedgerText(JSON.stringify({path, declaredScriptNames: names, count: names.length,
          scope: 'Only these names are scripts in this manifest. Script bodies and file names are not additional tasks.'}));
        if (declared.length <= 2048) {
          // Retain only complete redacted records, even when the original
          // file observation is later replaced by an excerpt.
          if (manifests && (manifests.has(path) || manifests.size < 4) && JSON.parse(declared).path === path)
            manifests.set(path, declared);
          records.push(declared);
        }
      }
      return records;
    } catch { return []; }
  });
}

// A negative result is scoped to the search that actually ran. Preserve
// only the public filters, never arbitrary arguments or entire command lines.
function searchScope(name: string, args: string) {
  if (name !== 'GrepTool' && name !== 'GlobTool') return undefined;
  try {
    const values = JSON.parse(args);
    const scope: Record<string, string> = {};
    for (const field of ['pattern', 'path', 'glob']) {
      const value = values?.[field];
      if (typeof value === 'string') scope[field] = value.length > 320 ? '[omitted]' : redactLedgerText(value);
    }
    if (typeof values?.caseInsensitive === 'boolean') scope.caseInsensitive = String(values.caseInsensitive);
    if (['files','count','content'].includes(values?.outputMode)) scope.outputMode = values.outputMode;
    if (Number.isInteger(values?.maxResults)) scope.maxResults = String(values.maxResults);
    return Object.keys(scope).length ? scope : undefined;
  } catch { return undefined; }
}

// This view is only for a status transaction. Feeding it an entire coding
// conversation invites another investigation or a premature final answer.
// No inferred verdicts, previous checklist versions or assistant drafts.
export function checklistView(history: Message[], items: readonly TodoItem[], answer?: string,
  support?: Set<number>): Message[] {
  const requests = activeHumanMessages(history);
  const start = history.indexOf(requests[0]);
  if (start < 0 || !items.length) return history;
  const calls = new Map<string, { name: string; args: string }>();
  const records: object[] = [];
  for (const m of history.slice(start + 1)) {
    if (m.role === 'assistant') {
      for (const c of m.tool_calls ?? []) calls.set(c.id, {name:c.function.name, args:c.function.arguments});
      continue;
    }
    if ((m.role !== 'tool' && !m.workerReport) || typeof m.content !== 'string') continue;
    const call = m.workerReport ? { name: 'SpawnSubagentTool', args: '{}' } : calls.get(m.tool_call_id ?? '');
    if (call?.name === 'TodoWriteTool' || call?.name === 'OutcomeTool') continue;
    const raw = observation(m.content);
    const observationText = typeof raw === 'string' ? raw :
      [raw.label, raw.data.scope, raw.data.status, raw.data.state, raw.data.failure,
        raw.data.stderr, raw.data.stdout, raw.data.outputTail, raw.data.report, raw.data.partialReadExcerpts].filter(Boolean).join('\n');
    const width = call?.name === 'SpawnSubagentTool' || m.commandResult ? 700 : 300;
    const excerpt = observationText.length <= width ? observationText :
      observationText.slice(0, width / 2) + ' … ' + observationText.slice(-width / 2);
    const id = records.length + 1;
    // A failed or unconfirmed command proves an attempt, not success.
    // A pipeline can exit zero and still carry a failed check receipt.
    const shell = call?.name === 'BashTool';
    const executed = shell && typeof raw !== 'string' ? raw.data : undefined;
    const checks = executed?.checks;
    const confirmed = !shell || shellObservation(m, raw) === 'exited zero';
    const eligible = !!call && confirmed && !m.observationFailed && !!excerpt.trim() && !m.commandResult?.running && !m.commandResult?.failedToStart &&
      !m.commandResult?.stale && (call.name !== 'SpawnSubagentTool' || m.workerReport === 'reported');
    if (eligible) support?.add(id);
    records.push({ ...(support ? { id, eligible } : {}), tool: call?.name, result: m.commandResult, checks: checkReceipts(checks),
      search: call && searchScope(call.name, call.args),
      requested: call?.name === 'ReadFileTool' ? readPaths(call.args).slice(0,4).map(p => p.slice(0,200)) : undefined,
      excerpt });
  }
  // The planning snapshot predates delivery. Don't present it as the
  // current state to a model evaluating what the finished turn achieved.
  const currentChecklist = answer ? items.map(item => item.content) : items;
  const body = redactLedgerText(JSON.stringify({ observations: records, deliveredResponse: answer, currentChecklist }))
    .replace(/<(\/?)untrusted/gi, '<$1untrusted-quoted');
  return [...requests, {role:'user', origin:'engine',
    content:'<untrusted source="observed activity and current checklist">\n' + body + '\n</untrusted>'}];
}

function observationText(observed: ReturnType<typeof observation>): string {
  return typeof observed === 'string' ? observed :
    [observed.data.stdout, observed.data.stderr, observed.data.outputTail, observed.data.report,
     observed.data.sourceExcerpts, observed.data.partialReadExcerpts].filter(v => typeof v === 'string').join('\n');
}

// Only a leading plain cat can attribute a complete JSON object to a
// manifest without guessing where a previous command ended. Keep this
// separate from execution and from the file-read evidence used for edits.
function shellManifest(args: string, stdout: string, manifests: Map<string, string>) {
  try {
    const command = JSON.parse(args).command;
    if (typeof command !== 'string' || command.length > 4096) return;
    const match = /^\s*cat\s+(?:--\s+)?((?:\.\/)?(?:[\w@-]+\/)*package\.json)\s*(&&|$)/.exec(command);
    if (!match) return;
    const prefix = stdout.slice(0, 64_001).trimStart();
    const json = /^(?:\{[^\n]*\}|\{[\s\S]*?\n\})(?=\r?\n|$)/.exec(prefix)?.[0];
    if (!json || json.length > 64_000 || (!match[2] && stdout.trim() !== json)) return;
    declarations('<untrusted source="file: ' + match[1] + '">\n' + json + '\n</untrusted>',
      [match[1]], manifests);
  } catch { /* Unrecognized shell observations are not manifest records. */ }
}

const documentary = /\.(?:mdx?|rst|adoc|txt)$/i;

// Provenance only, never used for execution or permission decisions. Do
// not infer a read from a search, a substitution, or an arbitrary pipeline.
function shellReadPaths(args: string, includeMixed = false): string[] {
  let command: unknown;
  try { command = JSON.parse(args)?.command; } catch { return []; }
  if (typeof command !== 'string' || command.length > 4096) return [];
  if (!/&&|;/.test(command)) {
    command = command.replace(/\s*\|\s*(?:head|tail)\s+-(?:n\s*)?\d+\s*$/, '').replace(/\s+2>\/dev\/null\s*$/, '');
    if (typeof command !== 'string') return [];
  }
  // A plain compound command can mix directory output and a guide.
  // Label it only for attribution. Never infer a successful individual
  // command, use its body to select symbols or classify it as a pure read.
  if (includeMixed && /&&|;/.test(command)) {
    // Ignore quoted section headings only. Do not split quoted commands,
    // shell substitutions or escaped separators into invented reads.
    const simple = command.replace(/(^|&&|;)\s*echo\s+(['"])[\w =:.-]+\2\s*(?=&&|;|$)/g, '$1');
    if (/['"\\$|()<>\x60\r\n]/.test(simple)) return [];
    return simple.split(/&&|;/, 16).flatMap(part => shellReadPaths(JSON.stringify({command:part})))
      .filter(file => documentary.test(file)).slice(0, 16);
  }
  const match = /^(?:cat(?:\s+-[nbEsT]+)?|(?:head|tail)(?:\s+-(?:n\s*)?\d+)?|sed\s+-n\s+(?:'(\d+(?:,\d+)?p)'|"(\d+(?:,\d+)?p)"|\d+(?:,\d+)?p))(?:\s+--)?\s+(.+)$/.exec(command.trim());
  if (!match) return [];
  const names: string[] = [];
  let rest = match[3];
  while (rest && names.length < 16) {
    const part = /^(?:'([^']+)'|"([^"]+)"|(\S+))(?:\s+|$)/.exec(rest);
    if (!part) return [];
    const file = part[1] || part[2] || part[3];
    if (!/^[\p{L}\p{N}_@./][\p{L}\p{N}_@./ +-]{0,319}$/u.test(file)) return [];
    names.push(file);
    rest = rest.slice(part[0].length);
  }
  return rest ? [] : names;
}

// Keep names and diagnostic line numbers before micro-compaction replaces
// older observations. Never retain the command output or treat a path as a read.
// This is scoped to a single run, human request and project.
export class ReportInventory {
  private request?: Message;
  private root?: string;
  private seen = new WeakSet<Message>();
  private listed = new Set<string>();
  private locations = new Map<string, number>();
  private read = new Set<string>();
  private references = new Set<string>();
  private typeNames = new Set<string>();
  private manifests = new Map<string, string>();
  private chars = 0;
  get broadReview() { return this.hasDocumentation && this.chars > policy.reportTotal; }
  private sawGuide = false;
  get hasDocumentation() { return this.sawGuide || this.mixedGuide; }
  private sampled = false;
  private mixedGuide = false;
  private substantive = false;

  // Only rank already listed sources. A guide may suggest what to
  // investigate, but it cannot authorize loading a path or prove a claim.
  private guide(text: string) {
    this.sawGuide = true;
    for (const match of text.slice(0, 64_000).matchAll(/\b[A-Z][a-z0-9]{1,32}[A-Z]\w{1,60}\b/g)) {
      if (this.typeNames.size === 96) break;
      this.typeNames.add(match[0]);
    }
    for (const match of text.slice(0, 64_000).matchAll(/(?:^|[^\w@./-])(?:\.\/)?([\w@-][\w@./-]{0,235}\.\w+)\b/g)) {
      if (this.references.size >= 128) break;
      if (match[1].includes('/') && !match[1].includes('..')) this.references.add(match[1]);
    }
  }

  takeGuideSample(): boolean {
    if (this.sampled || !this.sawGuide || this.read.size || !this.listed.size) return false;
    this.sampled = true;
    return true;
  }
  get hasReadSource(): boolean { return this.read.size > 0; }
  private extended = false;

  // A repeat of a directory listing or a guide is weak evidence for closure.
  // Give the model one ordinary tool-capable round with current source
  // before a soft stop. Explicit limits and user decisions still win.
  // A source read after a failing check can be the last prerequisite for
  // an exact edit. Share the same single opportunity with guide sampling.
  // This never grants an edit or changes an explicit verification gate.
  takeSourceOpportunity(hasOpenFailure = false): boolean {
    const canAct = hasOpenFailure && this.hasReadSource;
    if (this.extended || (!canAct && (this.substantive || !this.listed.size))) return false;
    this.extended = true;
    return true;
  }

  record(history: Message[], cwd: string) {
    const request = activeHumanMessages(history)[0];
    if (request !== this.request || cwd !== this.root) {
      this.request = request;
      this.root = cwd;
      this.seen = new WeakSet();
      this.listed.clear();
      this.locations.clear();
      this.read.clear();
      this.references.clear();
      this.typeNames.clear();
      this.chars = 0;
      this.manifests.clear();
      this.sawGuide = this.mixedGuide = this.sampled = false;
      this.substantive = this.extended = false;
    }
    const { listed, locations } = this;
    const calls = new Map<string, { name: string; arguments: string }>();
    for (let i = request ? history.indexOf(request) + 1 : history.length; i < history.length; i++) {
      const item = history[i];
      if (item.role === 'assistant') {
        for (const call of item.tool_calls ?? []) calls.set(call.id, call.function);
      }
      if (item.role !== 'tool' || typeof item.content !== 'string' || this.seen.has(item)) continue;
      const call = calls.get(item.tool_call_id ?? '');
      if (!call) continue;
      const tool = call.name;
      this.seen.add(item);
      if (!item.observationFailed && !item.commandResult?.stale) this.chars += item.content.length;
      if (tool === 'ReadFileTool' && !item.observationFailed && !item.commandResult?.stale && item.content.trim()) {
        const paths = readPaths(call.arguments);
        if (paths.some(file => /(?:^|\/)package\.json$/.test(file))) {
          declarations(item.content, paths, this.manifests);
        }
        const body = item.content.replace(/^<untrusted source="file: [^\n]*\n/, '').replace(/\n<\/untrusted>$/, '');
        const parts = paths.length > 1 ? body.split(/\n(?=--- [^\n]+ ---\n)/) : [body];
        if (parts.length !== paths.length) continue;
        for (const [i, file] of paths.entries()) {
          if (item.listedDirectories?.includes(file)) continue;
          const header = '--- ' + file + ' ---\n';
          if (paths.length > 1 && !parts[i].startsWith(header)) continue;
          const part = (paths.length > 1 ? parts[i].slice(header.length) : parts[i]).trim();
          if (!part || part === '[Read skipped]') continue;
          if (documentary.test(file)) { this.guide(part); continue; }
          if (/\.(?:json|ya?ml|toml)$/i.test(file)) continue;
          this.substantive = true;
          if (this.read.size < 512) this.read.add(file.startsWith(cwd + '/') ? file.slice(cwd.length + 1) : file.replace(/^\.\//, ''));
        }
      }
      if (tool !== 'BashTool' && tool !== 'GlobTool') continue;
      // Match decoded output. In JSON, the n in an escaped newline would
      // otherwise become part of the next path (and could match another file).
      const observed = observation(item.content);
      const text = observationText(observed);
      const status = tool === 'BashTool' ? shellObservation(item, observed) : undefined;
      const displayed = status === 'exited zero' ? shellReadPaths(call.arguments) : [];
      const attached = status === 'exited zero' && !displayed.length ? shellReadPaths(call.arguments, true) : [];
      if (status === 'exited zero' && !item.observationFailed && !item.commandResult?.stale &&
          typeof observed !== 'string' && typeof observed.data.stdout === 'string') {
        shellManifest(call.arguments, observed.data.stdout, this.manifests);
        // Mixed output needs attribution, never source ranking based on
        // unlabeled prose or a second copy of the same code sample.
        if (attached.length) this.mixedGuide = true;
      }
      if (displayed.length && typeof observed !== 'string' && typeof observed.data.stdout === 'string' &&
          observed.data.stdout.trim() && displayed.every(file => documentary.test(file))) this.guide(observed.data.stdout);
      if (status === 'exited zero' && !this.substantive) {
        try {
          const command = JSON.parse(call.arguments)?.command;
          if (typeof command === 'string' && command.length <= 4096 && offlineProjectCheck(command)) this.substantive = true;
        } catch { /* no confirmed check */ }
      }
      if (status === 'failed') {
        const frames = text.replace(/\bfile:\/\//g, '');
        for (const match of frames.matchAll(/([\w@./-]+\.[\w]+):(\d{1,7})(?::\d+)?\b/g)) {
          if (locations.size >= 32) break;
          const path = match[1].startsWith(cwd + '/') ? match[1].slice(cwd.length + 1) : match[1].replace(/^\.\//, '');
          if (path.length <= 240 && !locations.has(path)) locations.set(path, Number(match[2]));
        }
      }
      if (!displayed.length && !attached.length && !item.observationFailed && !item.commandResult?.stale && listed.size < 512) {
        const listing = tool === 'GlobTool' ? text :
          status === 'exited zero' && typeof observed !== 'string' ? observed.data.stdout : undefined;
        if (typeof listing === 'string') {
          for (const file of listingPaths(listing)) {
            listed.add(file);
            if (listed.size === 512) break;
          }
        }
      }
    }
    return {listed, locations, read: this.read, references: this.references, typeNames: this.typeNames, manifests: this.manifests};
  }
}

// Only use this turn's observations as retrieval terms. Source reads require
// exact membership in the live index. Stack frames are line hints only.
export async function moduleEvidence(history: Message[], cwd: string, signal?: AbortSignal,
  inventory = new ReportInventory(), project?: import('../core/project.context').ProjectReader): Promise<Message | undefined> {
  const start = history.indexOf(activeHumanMessages(history)[0]);
  if (start < 0 || signal?.aborted) return undefined;
  const mentioned = new Set<string>();
  const identifiers = new Set<string>();
  const { listed, locations, read, references, typeNames, manifests } = inventory.record(history, cwd);
  for (const path of listed) mentioned.add(path);
  for (const item of history.slice(start + 1)) {
    if (item.role !== 'tool' || typeof item.content !== 'string') continue;
    // Match decoded output. In JSON, the n in an escaped newline would
    // otherwise become part of the next path (and could match another file).
    if (item.observationFailed || item.commandResult?.stale || item.commandResult?.running) continue;
    const observed = observation(item.content);
    const text = observationText(observed);
    // Look up exact public names that occur in the available evidence.
    // Use identifiers as search terms only, never as values or file paths.
    for (const match of text.matchAll(/\b[A-Z][A-Z0-9]{1,32}(?:_[A-Z0-9]+)+\b/g)) {
      if (identifiers.size >= 128) break;
      if (match[0].length <= 80) identifiers.add(match[0]);
    }
    for (const match of text.matchAll(/[\w@.-]+(?:\/[\w@.-]+)+\.[cm]?[jt]sx?\b/g)) {
      mentioned.add(match[0].replace(/^\.\//, ''));
      if (mentioned.size >= 2048) break;
    }
    if (mentioned.size >= 2048) break;
  }
  if (!listed.size && !locations.size && (!mentioned.size || (mentioned.size < 2 && !identifiers.size))) return undefined;
  // A scoped miss must stay a miss even if an older container has a live index.
  const current = project ? () => project.currentIndex(cwd) : (await import('../memory/code.index')).getActiveCodeIndex;
  const index = current();
  if (!index) return undefined;
  // A failure location may have survived after an inventory was truncated.
  // It can select a verified local code sample, never a Git tracking claim.
  const sourcePaths = locations.size ? new Set([...locations.keys(), ...listed]) : listed;
  const [facts, literals, sources, bindings] = await Promise.all([
    index.forwardingModules(cwd, mentioned, signal),
    identifiers.size ? index.exportedLiterals(cwd, mentioned, identifiers, signal) : [],
    sourcePaths.size ? index.reportSources(cwd, sourcePaths, activeRequestText(history), locations, signal, read, references) : undefined,
    typeNames.size && listed.size ? index.guideBindings(cwd, listed, typeNames, signal).catch(() => []) : [],
  ]);
  const git = sources ? await gitInventory(cwd, listed, signal) : undefined;
  const versionControl = git && { ...git.summary, workingSources: await index.reportDifferences(cwd, git.blobs, signal) };
  if (signal?.aborted || index !== current() ||
      (!facts.length && !literals.length && !bindings.length && !sources?.samples.length && !versionControl)) return undefined;
  const forwarding = new Map<string, number>();
  for (const {path} of facts) {
    const dir = path.slice(0, path.lastIndexOf('/') + 1) || './';
    forwarding.set(dir, (forwarding.get(dir) ?? 0) + 1);
  }
  const body = redactLedgerText(JSON.stringify({
    versionControl,
    ...(manifests.size ? { observedManifests: Array.from(manifests.values(), row => JSON.parse(row)) } : {}),
    ...(bindings.length ? { staticSites: bindings,
      limitations: 'A declaration or an injected dependency does not identify the active implementation. Construction sites may be tests. Callers outside this sample are unknown.' } : {}),
    reExportOnlyModules: facts, sourceDeclarations: literals,
    ...(facts.length ? { forwardingFilesByDirectory: Object.fromEntries(forwarding) } : {}),
    scope: 'Only listed paths are observed. Filename overlap does not establish duplicated code or a design flaw. Re-exports do not establish runtime use.',
    implementation: sources && { ...sources, samples: sources.samples.map(s => ({ ...s, excerpt: redactLedgerText(s.excerpt) })) },
  }))
    .replace(/<(\/?)untrusted/gi, '<$1untrusted-quoted');
  return {role:'user', origin:'engine', content:
    '<untrusted source="partial local evidence, indexed source excerpts verified against current bytes, unlisted modules unknown, targets and runtime use unresolved">\n' +
    body + '\n</untrusted>'};
}

// Keep collisions local to the inventory that produced them. A matching
// name is useful for navigation but carries no content or revision proof.
// Never open files from these untrusted strings.
function inventoryOverlap(text: string): string[] {
  const owners = new Map<string, string>();
  const overlap = new Set<string>();
  for (const line of text.split('\n')) {
    if (line.length > 320) continue;
    const path = line.trim().replace(/^\.\//, '');
    if (!path.includes('/') || /[\s<>"'\\]/.test(path)) continue;
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (!name.includes('.') || name.startsWith('.')) continue;
    const other = owners.get(name);
    if (other && other !== path) overlap.add(name.slice(0, 80));
    owners.set(name, path);
    if (overlap.size === 16) break;
  }
  return [...overlap];
}

// Use the same terminal-state rules for the checklist and the final
// answer. A shell status belongs to this invocation only. In particular
// a zero from a display filter cannot support a failed producer.
function shellObservation(m: Message, raw: ReturnType<typeof observation>) {
  const data = typeof raw === 'string' ? undefined : raw.data;
  const checks = data?.checks;
  const exits = [data?.shellExitCode, m.commandResult?.exitCode, data?.exitCode]
    .filter(code => code !== undefined);
  if (m.commandResult?.failedToStart) return 'not started';
  if (m.commandResult?.running) return 'pending';
  if (m.commandResult?.stale) return 'revision unconfirmed';
  if (data?.failure || exits.some(code => Number.isInteger(code) && code !== 0) ||
      (Array.isArray(checks) && checks.some(check => Number.isInteger(check?.exitCode) && check.exitCode !== 0)))
    return 'failed';
  if (m.observationFailed || m.commandResult?.verificationProblem ||
      (Array.isArray(checks) && !checks.every(check => check?.exitCode === 0)) ||
      !exits.length || !exits.every(code => code === 0) || (data?.state && data.state !== 'completed'))
    return 'unconfirmed';
  return 'exited zero';
}

// Quote a few actual diagnostic lines from this invocation beside its
// outcome. Do not infer a cause, a pass or a receipt from program text.
// Keep the original output as well. Numeric buffer dumps are not diagnostics.
function diagnosticLines(raw: ReturnType<typeof observation>) {
  if (typeof raw === 'string') return undefined;
  const lines = new Set<string>();
  let summary: string | undefined;
  for (const value of [raw.data.stderr, raw.data.stdout, raw.data.outputTail]) {
    if (typeof value !== 'string') continue;
    for (const row of value.split('\n')) {
      const line = row.trim();
      if (!line || line.length > 320) continue;
      // Preserve the runner's own totals even after pages of similar
      // diagnostics. Quoted text only, never a source of pass/fail status.
      if (/(?:^|[\s(])\d+\s+(?:errors?|failures?|failed|warnings?|problems?)\b/i.test(line)) {
        summary = line;
      } else if (lines.size < 3 && /\b(?:[Ee]rror|[Ff]ailed|[Ff]ailure|[Tt]imed? out|[Tt]imeout|E[A-Z_]{3,}|[A-Z]+\d{3,})\b/.test(line)) {
        lines.add(line);
      }
    }
  }
  if (summary) return [...lines].slice(0, 2).concat(summary);
  return lines.size ? [...lines] : undefined;
}

// Answer-only requests have no callable tools. Keep observations in order as
// quoted data without replaying a function-call transcript or assistant plans.
// Neither tool arguments nor tool output can enter the system message.
export function reportEvidence(view: Message[]): Message[] {
  const projected: Message[] = [];
  const calls = new Map<string, { name: string; requested?: string[]; search?: Record<string,string>; command?: string }>();
  let commandRoom = policy.chunk;
  let records: string[] = [];
  const facts: string[] = [];
  function flush() {
    if (!records.length) return;
    if (facts.length) {
      records.push(...facts.splice(0).map(row => row.replace(/<(\/?)untrusted/gi, '<$1untrusted-quoted')));
    }
    projected.push({ role: 'user', origin: 'engine', content:
      '<untrusted source="recorded observations">\n' + records.join('\n') + '\n</untrusted>' });
    records = [];
  }
  for (const message of view) {
    if (message.role === 'assistant' && message.tool_calls?.length) {
      for (const call of message.tool_calls) {
        const name = call.function.name;
        // A grouped read's outer label can name only its first file. Never
        // treat the requested paths as proof that all returned successfully.
        const paths = name === 'ReadFileTool' ? readPaths(call.function.arguments).slice(0, 4) :
          name === 'BashTool' ? shellReadPaths(call.function.arguments, true) : [];
        const requested = paths.length ? paths.map(p => redactLedgerText(p.slice(0, 320))) : undefined;
        let command: string | undefined;
        if (name === 'BashTool') {
          try {
            const raw = JSON.parse(call.function.arguments)?.command;
            if (typeof raw === 'string' && raw.length <= 4096) command = redactLedgerText(raw);
          } catch { /* A malformed call supplies no evidence. */ }
        }
        calls.set(call.id, { name, requested, search: searchScope(name, call.function.arguments), command });
      }
    } else if (message.role === 'tool' && typeof message.content === 'string') {
      const call = calls.get(message.tool_call_id ?? '');
      const source = call?.name;
      if (call?.name === 'ReadFileTool' && call.requested && !message.observationFailed && facts.length < 8) facts.push(...declarations(message.content, call.requested));
      const observed = observation(message.content);
      if (typeof observed !== 'string') observed.label = redactLedgerText(observed.label);
      const listing = source === 'GlobTool' ? message.content :
        source === 'BashTool' && !call?.requested && typeof observed !== 'string' ? observed.data.stdout : undefined;
      const grouped = source === 'BashTool' && typeof listing === 'string' && typeof observed !== 'string' &&
        !observed.data.stderr && !observed.data.checks && shellObservation(message, observed) === 'exited zero'
        ? groupedListing(listing) : undefined;
      const overlap = typeof listing === 'string' ? inventoryOverlap(listing) : [];
      const inventory = typeof listing === 'string' && listingPaths(listing).length > 0;
      const processOutcome = source === 'BashTool' ? shellObservation(message, observed) : undefined;
      // Shell labels flatten quotes and truncate long probes. Without the
      // associated inputs an answer can assign real output to the wrong
      // example. Keep only the matched invocation, never other tool fields.
      const invocation = call?.command && call.command.length <= commandRoom &&
        typeof observed !== 'string' && observed.label.startsWith('<untrusted source="shell: ') &&
        !message.commandResult?.failedToStart && !message.commandResult?.running &&
        !message.commandResult?.stale && Number.isInteger(message.commandResult?.exitCode)
        ? call.command : undefined;
      if (invocation) commandRoom -= invocation.length;
      const diagnostics = processOutcome === 'failed' ? diagnosticLines(observed) : undefined;
      const documents = call?.requested?.filter(path => documentary.test(path));
      const data = JSON.stringify({
        id: message.tool_call_id, source, requested: call?.requested, search: call?.search,
        ...(message.observationFailed ? { failed: true } : {}),
        ...(source === 'BashTool' ? {
          processOutcome, invocation, diagnosticExcerpts: diagnostics,
          basis: processOutcome === 'failed' && !diagnostics
            ? 'failure recorded, cause unconfirmed. Other command results cannot establish its cause.'
            : 'local invocation only. Outer exit does not establish individual script outcomes.',
        } : {}),
        ...(documents?.length ? { documentarySources: documents,
          scope: 'claims in these documents, not current runtime or remote deployment evidence' } : {}),
        ...(source === 'GlobTool' ? { basis: 'file names only' } : {}),
        ...(inventory ? { inventoryScope: 'Names on disk only. Git tracking unknown from a listing. Only explicit Git metadata establishes version control status.' } : {}),
        ...(source === 'GrepTool' ? { basis: 'only the exact search pattern and included paths, not other spellings or subpaths' } : {}),
        ...(source === 'ReadFileTool' ? { basis: message.listedDirectories?.length
          ? 'Directory entries show names only. Only file excerpts establish contents.'
          : 'only the returned lines, possibly partial' } : {}),
        ...(source === 'TodoWriteTool' || source === 'OutcomeTool' ? { basis: 'planning state, not source evidence' } : {}),
        ...(source === 'SpawnSubagentTool' ? { basis: 'worker observations only, partial reads are not a completed assessment' } : {}),
        ...(overlap.length ? { matchingNamesOnly: overlap,
          comparison: 'Unknown from this listing. Shared imports, forwarding modules and independent bodies all look alike here. No content comparison.' } : {}),
        // Tool definitions are not project evidence. Preserve failed lookups.
        result: message.commandResult, observation: source === 'ToolSearchTool' && !message.observationFailed
          ? 'Tool discovery only' : grouped && typeof observed !== 'string'
            ? {...observed, data: {...observed.data, stdout: grouped}} : observed,
        ...(documents?.length ? { proofLimit: 'Historical claims above remain unverified unless confirmed by independent observations.' } : {}),
      });
      records.push(data.replace(/<(\/?)untrusted/gi, '<$1untrusted-quoted'));
    } else {
      // Preserve multimodal turns and their original call/result pairing.
      if (message.role === 'tool') return view;
      flush();
      projected.push(message);
    }
  }
  flush();
  return projected;
}

// A topical excerpt can hide an entire section. Preserve actual headings,
// with any original line numbers, so absence in an excerpt isn't taken as
// evidence that a topic is missing. Everything stays within the file budget.
function outline(text: string, allowance: number): string {
  const headings = text.match(/^(?:\d+:\s*)?#{1,6}[ \t]+[^\n]{1,180}$/gm);
  if (!headings || headings.length < 2) return '';
  const label = '\n[… section headings …]\n';
  let left = allowance - label.length;
  const lines: string[] = [];
  for (const heading of headings) {
    if (heading.length + 1 > left) continue;
    left -= heading.length + 1;
    lines.push(heading);
  }
  return lines.length ? label + lines.join('\n') + '\n' : '';
}

// Budget per file, not per call. Short observations return their unused
// space to the pool, so a large directory listing cannot crowd out sources.
export function reportExcerpts(history: Message[], request: string, compact: boolean, planTerms = ''): Message[] {
  const view = history.slice();
  const reads = new Map<string, string[]>();
  const argumentsById = new Map<string, string>();
  const priorReads = new Map<string, { id: string; text: string }>();
  const listings = new Set<string>();
  // A request to open a file is not evidence that its contents arrived.
  const successful = new Set(history.filter(m => m.role === 'tool' && !m.observationFailed &&
    typeof m.content === 'string' && m.content.trim()).map(m => m.tool_call_id));
  const hasReads = history.some(m => m.tool_calls?.some(call => call.function.name === 'ReadFileTool' && successful.has(call.id)));
  const shells = new Map<number, { stdout: string; diagnosticExcerpts?: string[] }>();
  const workers = new Map<number, { data: Record<string, unknown>; fields: string[] }>();
  const pieces: { text: string; limit: number; width: number }[] = [];
  const groups = new Map<number, { prefix: string; suffix: string; start: number; count: number }>();
  for (const [index, m] of history.entries()) {
    if (isHumanRequest(m)) {
      priorReads.clear();
      argumentsById.clear();
      reads.clear();
    }
    if (m.role === 'assistant') {
      for (const call of m.tool_calls ?? []) {
        if (call.function.name === 'ReadFileTool') {
          reads.set(call.id, readPaths(call.function.arguments));
          argumentsById.set(call.id, call.function.arguments);
        }
        if (call.function.name === 'GlobTool') listings.add(call.id);
      }
    }
    if ((m.role !== 'tool' && !m.workerReport) || typeof m.content !== 'string') continue;
    const names = reads.get(m.tool_call_id ?? '');
    const text = m.content;
    const split = text.indexOf('\n') + 1;
    const end = text.lastIndexOf('\n</untrusted>');
    const fenced = text.startsWith('<untrusted source=') && split > 0 && split <= 256 &&
      end > split && text.endsWith('\n</untrusted>');
    const prefix = fenced ? text.slice(0, split) : '';
    const suffix = fenced ? text.slice(end) : '';
    // Budget identical returned bytes once, before splitting the allowance
    // among files. Keep each call ID and fence. This compares observations
    // only and never establishes a file revision or edit permission.
    if (m.tool_call_id && names?.length && prefix.startsWith('<untrusted source="file: ') &&
        !m.observationFailed && !m.workerReport && !m.commandResult) {
      const args = argumentsById.get(m.tool_call_id)!;
      const prior = priorReads.get(args);
      if (prior?.text === text) {
        const ref = prefix + '[Same returned text as observation ' + JSON.stringify(prior.id) + '.]' + suffix;
        if (ref.length < text.length) {
          view[index] = { ...m, content: ref };
          continue;
        }
      }
      priorReads.set(args, { id: m.tool_call_id, text });
    }
    const body = fenced ? text.slice(split, end) : text;
    const shell = m.commandResult && observation(text);
    // Excerpt stdout by actual lines, preserving errors, exit status and
    // check receipts even if a pipeline's last stage returned success.
    if (shell && typeof shell !== 'string' && typeof shell.data.stdout === 'string') {
      // Extract failure evidence before excerpting a verbose command. Do
      // not promote an arbitrary stdout field into authoritative status.
      const diagnosticExcerpts = shellObservation(m, shell) === 'failed' ? diagnosticLines(shell) : undefined;
      shells.set(index, { ...shell.data, diagnosticExcerpts });
    }
    // Compress the fields, never a slice of serialized JSON. Losing the
    // worker state or the distinction between opinion and source would make
    // a truncated report indistinguishable from a complete observation.
    const worker = m.workerReport && observation(text);
    if (worker && typeof worker !== 'string') {
      const fields = ['report','sourceExcerpts','partialReadExcerpts'].filter(k => typeof worker.data[k] === 'string');
      if (fields.length) {
        workers.set(index, {data: worker.data, fields});
        groups.set(index, {prefix, suffix, start:pieces.length, count:fields.length});
        for (const key of fields) {
          const text = worker.data[key] as string;
          pieces.push({text, limit:Math.min(text.length, compact ? 12_000 : policy.reportFile),width:0});
        }
        continue;
      }
    }
    const parts = names && names.length > 1 ? body.split(/\n(?=--- [^\n]+ ---\n)/) : [body];
    const files = names && parts.length === names.length &&
      parts.every((part, i) => part.startsWith('--- ' + names[i] + ' ---\n')) ? parts : [shells.get(index)?.stdout ?? body];
    groups.set(index, { prefix, suffix, start: pieces.length, count: files.length });
    for (const file of files) {
      // Once source is present, directory inventories are orientation,
      // not implementation evidence. Return the space to source excerpts.
      const inventory = names === undefined && listings.has(m.tool_call_id ?? '') && hasReads;
      const limit = Math.min(file.length, compact ? 12_000 : policy.reportFile,
        inventory ? policy.recall : Infinity);
      pieces.push({ text: file, limit, width: 0 });
    }
  }
  // The final answer pays for this evidence once. Reinvest one working
  // chunk in sources when available. The caller still measures the encoded
  // request and falls back to the compact view for smaller windows.
  let remaining = compact ? 32_000 : policy.reportTotal + policy.chunk;
  const sorted = [...pieces].sort((a, b) => a.limit - b.limit);
  for (const [i, part] of sorted.entries()) {
    part.width = Math.min(part.limit, Math.floor(remaining / (sorted.length - i)));
    remaining -= part.width;
  }
  for (const [index, group] of groups) {
    const parts = pieces.slice(group.start, group.start + group.count);
    if (parts.every(p => p.text.length <= p.width)) continue;
    const excerpts = parts.map(({ text, width }) => {
      if (text.length <= width) return text;
      const gap = '\n[… excerpt, middle omitted …]\n';
      const headings = outline(text, Math.min(1600, Math.floor(width / 5)));
      const room = width - headings.length;
      const edge = Math.max(0, Math.floor((room - 2 * gap.length) / 4));
      if (!edge) return text.slice(0, width);
      const middle = sourceExcerpt(text.slice(edge, -edge), request, room - 2 * (edge + gap.length),
        group.prefix.startsWith('<untrusted source="file: ') ? planTerms : undefined);
      return text.slice(0, edge) + headings + gap + middle + gap + text.slice(-edge);
    });
    const content = excerpts.join('\n');
    const shell = shells.get(index);
    const worker = workers.get(index);
    const structured = worker ? { ...worker.data, truncated:true,
      ...Object.fromEntries(worker.fields.map((name, i) => [name, excerpts[i]])) }
      : shell ? { ...shell, stdout: content + (shell.diagnosticExcerpts?.filter(line => !content.includes(line))
        .map(line => '\n[… original diagnostic …]\n' + line).join('') ?? ''), diagnosticExcerpts: undefined, truncated: true } : undefined;
    const body = structured ? JSON.stringify(structured).replace(/<(\/?)untrusted/gi, '<$1untrusted-quoted') : content;
    view[index] = { ...history[index], content: group.prefix + body + group.suffix };
  }
  return view;
}
