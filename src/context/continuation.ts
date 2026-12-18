import type { Message } from '../core/llm.provider';
import { contentToText } from '../core/multimodal';
import { selectPassages } from '../memory/passage.selection';
import { contentStems } from '../memory/sufficiency';
import { isHumanRequest } from './history';

/**
 * The continuation state: what a long task must not lose when compaction removes the messages that said it
 * (record 47 §3.5, record 50 step 6).
 *
 * Compaction left one narrative summary as the only record of everything it removed. A summarizer that dropped a line,
 * or failed, erased the user's constraint, the tested revision and the approach that had already failed (context
 * benchmark cases L1–L3). This state is kept by the engine from the messages compaction removes, and rendered into every
 * compacted window. It does not interpret what it keeps:
 * - the user's messages are quoted with omissions marked;
 * - commands are what the engine ran, with the exit status it observed and a handle to the whole output;
 * - sentences in which the assistant reported an outcome or an attempt are quoted and labelled as claims, never as
 *   verified facts.
 * Decisions and next steps still come from the summary and the task list.
 *
 * Bounded: each kind keeps its newest entries, and the user's first message (the task) is always kept. Replies that only
 * acknowledge ("ok", "go on") give up their place first. The user's
 * messages that fall out are archived together under one handle rather than silently lost. One handle each cost more
 * tokens than the messages: sixteen of them were 40% of a block (measured on the long-session fixture).
 */

export const CONTINUATION_PREFIX = '[Continuation State]';

const MAX_QUOTE_CHARS = 300;
const MAX_INSTRUCTIONS = 10;
const MAX_CLAIMS = 8;
const MAX_COMMANDS = 6;
/** How much of the user's evicted messages the archived list keeps, oldest dropped first. */
const MAX_EVICTED_CHARS = 64 * 1024;

/** A sentence in which the assistant reports an outcome or an attempt. */
const OUTCOME = /\b(?:pass(?:ed|es)?|fail(?:ed|s|ing|ure)?|did not|didn't|does not|doesn't|broke|broken|fixed|reverted|tried|attempted|succeeded|regress(?:ed|ion)?)\b/i;
/** A user-role message the engine wrote (a screenshot, a nudge), not something the user said. */
const ENGINE_TAG = /^\[[A-Za-z][\w -]*\]/;
const HANDLE = /archive:[0-9a-f]{32}/;
/**
 * The words a reply made only of acknowledgement is written in: "ok", "go on", "sure, go ahead", "thanks!". Such a reply
 * carries no instruction, so past the cap it gives up its place before any message that might (record 48 F2's limit:
 * a dozen of them pushed the user's constraint into the archive). A closed list, not a length rule: "use Python 3.9"
 * is short and is exactly what must stay.
 */
const ACK_WORDS = new Set([
  'ok', 'okay', 'oky', 'okk', 'kk', 'k', 'yes', 'yeah', 'yep', 'yup', 'ya', 'sure', 'fine', 'alright', 'right', 'cool', 'nice',
  'good', 'great', 'perfect', 'thanks', 'thank', 'you', 'thx', 'ty', 'please', 'pls', 'plz', 'go', 'on', 'ahead', 'continue',
  'proceed', 'next', 'keep', 'going', 'carry', 'do', 'it', 'that', 'and', 'then', 'now', 'lets', "let's", 'bro', 'dude',
  'yes,', 'done', 'looks', 'lgtm',
]);
const MAX_ACK_CHARS = 40;

/** Whether a quoted user message is an acknowledgement and nothing more. */
export function isAcknowledgement(text: string): boolean {
  if (text.length > MAX_ACK_CHARS) return false;
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}'\s]+/gu, ' ').split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((word) => ACK_WORDS.has(word));
}

/**
 * Which of `quotes` (after the first, the task) gives up its place: the oldest acknowledgement, else the oldest message.
 * The newest is never chosen while another can go: it may be the answer to a question the assistant just asked.
 */
function evictionIndex(quotes: readonly Quote[]): number {
  for (let i = 1; i < quotes.length - 1; i++) if (isAcknowledgement(quotes[i].text)) return i;
  return 1;
}

interface Quote {
  text: string;
  /** The whole original's archive handle, when the quote had to be cut. */
  handle?: string;
  order: number;
}

interface Command {
  tool: string;
  args?: string;
  command: string;
  status: string;
  lastLine: string;
  handle?: string;
  order: number;
}

// Preserve the latest command and prefer dropping an ordinary successful
// exit over a failure, an ongoing job or an incomplete verification.
function trimCommand(commands: Command[]): void {
  // Never infer a retry from the (possibly truncated) display label.
  const earlier = commands.findIndex((entry, index) => entry.args &&
    commands.slice(index + 1).some(next => next.tool === entry.tool && next.args === entry.args));
  if (earlier >= 0) {
    commands.splice(earlier, 1);
    return;
  }
  const clean = commands.findIndex((entry, index) => index < commands.length - 1 && entry.status === 'exit 0');
  commands.splice(clean < 0 ? 0 : clean, 1);
}

export type Archiver = (text: string) => string | null;

const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim();

function quote(text: string, archive: Archiver): Omit<Quote, 'order'> {
  const flat = normalize(text);
  if (flat.length <= MAX_QUOTE_CHARS) return { text: flat };
  const handle = archive(text);
  // Final constraints often follow a long paste. Keep both ends and
  // never join them into an apparently verbatim sentence or command.
  const gap = ' […] ';
  const side = Math.floor((MAX_QUOTE_CHARS - gap.length) / 2);
  return { text: flat.slice(0, side).trimEnd() + gap + flat.slice(-side).trimStart(), ...(handle ? { handle } : {}) };
}

/** The sentences of `text` that report an outcome or an attempt. */
function outcomeSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map(normalize)
    .filter((sentence) => sentence.length >= 12 && sentence.length <= MAX_QUOTE_CHARS && OUTCOME.test(sentence));
}

/** The exit status a command's tool result shows, and its last meaningful line. */
function commandOutcome(content: string, result?: Message['commandResult']): { status: string; lastLine: string } {
  if (result) {
    const status = result.running ? 'background launch; exit unknown' : Number.isInteger(result.exitCode)
      ? `exit ${result.exitCode}` : result.failedToStart ? 'failed to run' : 'exit unknown';
    const evidence = [status];
    if (result.verificationProblem === 'failed') evidence.push('failed or cancelled tests');
    if (result.verificationProblem === 'changed') evidence.push('test files changed since failure');
    if (result.verificationProblem === 'missing') evidence.push('previously failing tests unconfirmed');
    if (result.verificationProblem === 'empty') evidence.push('no passing tests');
    if (result.stale) evidence.push('workspace revision unconfirmed');
    else if (result.unexercisedFiles) evidence.push(`files with unexercised code: ${result.unexercisedFiles}`);
    return { status: evidence.join(', '), lastLine: commandOutcome(content).lastLine };
  }
  if (content.startsWith('Tool Error:')) return { status: 'failed to run', lastLine: normalize(content.split('\n')[0]).slice(0, 200) };
  let body = content;
  let status = 'exit unknown';
  try {
    const parsed = JSON.parse(content) as { stdout?: string; stderr?: string; exitCode?: number; taskId?: string; state?: string; note?: string };
    if (typeof parsed.taskId === 'string') {
      status = 'background launch; exit unknown';
      body = parsed.note ?? '';
    } else if (typeof parsed.stdout === 'string' && typeof parsed.stderr === 'string') {
      const legacy = /\[command exited with code ([1-9]\d*)\]\s*$/.exec(parsed.stderr)?.[1];
      if (Number.isInteger(parsed.exitCode)) status = `exit ${parsed.exitCode}`;
      else if (legacy) status = `exit ${legacy}`;
      body = `${parsed.stdout}\n${parsed.stderr.replace(/\[command exited with code \d+\]\s*$/, '')}`;
    }
  } catch { /* not a shell payload: a stub or plain text */ }
  const lines = body.split('\n').map(normalize).filter(Boolean);
  return { status, lastLine: (lines[lines.length - 1] ?? '').slice(0, 200) };
}

export class ContinuationState {
  private instructions: Quote[] = [];
  private claims: Quote[] = [];
  private commands: Command[] = [];
  /** The user's messages that fell out of `instructions`, oldest first, bounded by MAX_EVICTED_CHARS. */
  private evicted: string[] = [];
  private evictedChars = 0;
  private evictedTotal = 0;
  /**
   * How many more messages the entries of `evicted` stand for than their number: an adopted archived list is one entry
   * for all of its messages. Without it, every adopted message but one was reported as "no longer kept" while its
   * handle was still in the list.
   */
  private evictedGrouped = 0;
  private readonly grouped = new Map<string, number>();
  private order = 0;

  /** Keep what `removed` said. `archive` saves a long original and returns its handle, or null when it cannot. */
  absorb(removed: readonly Message[], archive: Archiver): void {
    const calls = new Map<string, { name: string; args: string }>();
    for (const message of removed) {
      for (const call of (message as { tool_calls?: Array<{ id: string; function?: { name?: string; arguments?: string } }> }).tool_calls ?? []) {
        calls.set(call.id, { name: call.function?.name ?? '', args: call.function?.arguments ?? '' });
      }
    }
    for (const message of removed) {
      const text = contentToText(message.content ?? '').trim();
      if (!text) continue;
      if (isHumanRequest(message) && (message.origin || !ENGINE_TAG.test(text))) this.addInstruction(message.humanText ?? text, archive);
      else if (message.role === 'assistant') for (const sentence of outcomeSentences(text)) this.addClaim(sentence);
      else if (message.role === 'tool') {
        const call = calls.get((message as { tool_call_id?: string }).tool_call_id ?? '');
        if (call && /bash|shell|command|test/i.test(call.name)) this.addCommand(call, text, archive, message.commandResult);
      }
    }
  }

  // Only use quotes already held by this thread. Never search arbitrary
  // archives, tool outputs, model claims or commands as user instructions.
  // Ties favor newer corrections. Present the result in chronological order.
  matchingHistory(query: string): string[] {
    if (!this.evicted.length || !query.trim()) return [];
    const prior = this.evicted.filter(text => !this.grouped.has(text) && !isAcknowledgement(text)).reverse();
    const subjects = new Set(contentStems(query));
    const excerpts = prior.map(text => text.replace(/ \(whole message: archive:[0-9a-f]{32}\)$/, ''));
    const { picks } = selectPassages(excerpts, query, 3);
    return picks.filter(i => contentStems(excerpts[i]).filter(term => subjects.has(term)).length >= 2)
      .sort((a, b) => b - a).map(i => prior[i]);
  }

  /** How much the state carries, for the evidence inspector. */
  counts(): { instructions: number; evicted: number; commands: number; claims: number } {
    return { instructions: this.instructions.length, evicted: this.evictedTotal, commands: this.commands.length, claims: this.claims.length };
  }

  /**
   * Take over a state rendered by another context manager — one rebuilt mid-task, as on a model switch — from the text
   * of its block (record 50 step 8, benchmark L5). A new manager started empty, and its first compaction stripped the
   * old block as transient, so the user's constraint was lost. Only `render` writes this text, so it is read line by
   * line and unrecognised lines are skipped. Adopts only into an empty state; returns whether anything was taken over.
   */
  adopt(text: string): boolean {
    if (!this.isEmpty() || !text.startsWith(CONTINUATION_PREFIX)) return false;
    let section = '';
    for (const line of text.split('\n')) {
      if (line.startsWith('## ')) { section = line; continue; }
      if (section === '## What the user said') {
        const archived = /^- (\d+) earlier messages? from the user, archived together as (archive:[0-9a-f]{32})(?:.*; the oldest (\d+) are no longer kept)?/.exec(line);
        if (archived) {
          // The list holds every message it counts except the ones its own block already said were dropped.
          const total = Number(archived[1]);
          const held = total - Number(archived[3] ?? 0);
          const entry = `(${held} earlier message${held === 1 ? '' : 's'}, archived as ${archived[2]})`;
          this.evicted.push(entry);
          this.evictedChars += entry.length;
          this.evictedTotal += total;
          this.grouped.set(entry, Math.max(0, held - 1));
          this.evictedGrouped += Math.max(0, held - 1);
          continue;
        }
        const quoted = /^- "(.*)"(?: \(whole message: (archive:[0-9a-f]{32})\))?$/.exec(line);
        if (quoted) this.instructions.push({ text: quoted[1], ...(quoted[2] ? { handle: quoted[2] } : {}), order: this.order++ });
      } else if (section === '## Commands the engine ran') {
        const ran = /^- (\S+) `(.*)` → (.+?)(?:; last line: (.*?))?(?: \(whole output: (archive:[0-9a-f]{32})\))?$/.exec(line);
        if (ran) {
          this.commands.push({ tool: ran[1], command: ran[2], status: ran[3], lastLine: ran[4] ?? '', ...(ran[5] ? { handle: ran[5] } : {}), order: this.order++ });
        }
      } else if (section === '## What the assistant said (claims, not verified)') {
        const quoted = /^- "(.*)"$/.exec(line);
        if (quoted) this.claims.push({ text: quoted[1], order: this.order++ });
      }
    }
    return !this.isEmpty();
  }

  isEmpty(): boolean {
    return !this.instructions.length && !this.claims.length && !this.commands.length && !this.evicted.length;
  }

  /**
   * The state as a system message's text, or null when there is nothing to carry. `archive` saves the list of the
   * user's earlier messages. Past `maxChars`, the oldest claims and commands are left out first, then the user's
   * messages after the first go into the archived list, so the task and the newest entries stay. Rendering small
   * changes nothing: the state keeps every entry for the next render.
   */
  render(archive: Archiver, maxChars = Number.POSITIVE_INFINITY): string | null {
    if (this.isEmpty()) return null;
    const instructions = [...this.instructions];
    const evicted = [...this.evicted];
    let evictedTotal = this.evictedTotal;
    const evictedGrouped = this.evictedGrouped;
    let claims = [...this.claims];
    const commands = [...this.commands];
    let omitted = 0;
    const placeholder = (): string => `archive:${'0'.repeat(32)}`;
    const build = (listHandle: () => string | null): string => {
      const quoted = instructions.some(entry => entry.text.includes(' […] '))
        ? 'quoted with omissions marked' : 'quoted exactly';
      const lines = [
        `${CONTINUATION_PREFIX} — kept from messages that compaction removed. It is not a summary: the user's messages are ${quoted}, commands are what the engine ran, and what the assistant said is a claim, not a verified fact.`,
      ];
      if (instructions.length || evicted.length) {
        lines.push('', '## What the user said');
        for (const entry of instructions) lines.push(`- "${entry.text}"${entry.handle ? ` (whole message: ${entry.handle})` : ''}`);
        if (evicted.length) {
          const handle = listHandle();
          const dropped = evictedTotal - evicted.length - evictedGrouped;
          const where = handle ? `archived together as ${handle} (read with ContextArchiveTool)` : 'not shown here, and could not be archived';
          lines.push(`- ${evictedTotal} earlier message${evictedTotal === 1 ? '' : 's'} from the user, ${where}${dropped ? `; the oldest ${dropped} are no longer kept` : ''}.`);
        }
      }
      if (commands.length) {
        lines.push('', '## Commands the engine ran');
        for (const entry of commands) {
          lines.push(`- ${entry.tool} \`${entry.command}\` → ${entry.status}${entry.lastLine ? `; last line: ${entry.lastLine}` : ''}${entry.handle ? ` (whole output: ${entry.handle})` : ''}`);
        }
      }
      if (claims.length) {
        lines.push('', '## What the assistant said (claims, not verified)');
        for (const entry of claims) lines.push(`- "${entry.text}"`);
      }
      if (omitted) lines.push('', `(${omitted} older command and claim entr${omitted === 1 ? 'y was' : 'ies were'} left out to fit the request.)`);
      return lines.join('\n');
    };
    // Trim against a placeholder handle of the real length, so the list is archived once, at the end.
    while (build(placeholder).length > maxChars) {
      if (claims.length) { claims = claims.slice(1); omitted++; }
      else if (commands.length) { trimCommand(commands); omitted++; }
      else if (instructions.length > 1) {
        const [moved] = instructions.splice(evictionIndex(instructions), 1);
        evicted.push(moved.handle ? `${moved.text} (whole message: ${moved.handle})` : moved.text);
        evictedTotal++;
      } else break;
    }
    return build(() => archive(`Earlier messages from the user, oldest first:\n${evicted.map((text) => `- ${text}`).join('\n')}`));
  }

  private addInstruction(text: string, archive: Archiver): void {
    const kept = quote(text, archive);
    // Two long messages can differ only in the archived middle.
    const same = (entry: Quote) => entry.text === kept.text && entry.handle === kept.handle;
    if (this.instructions.length && same(this.instructions[0])) return;
    this.instructions = this.instructions.filter((entry) => !same(entry));
    this.instructions.push({ ...kept, order: this.order++ });
    // The first message is the task: it stays. Past the cap the oldest acknowledgement, else the oldest of the rest, is
    // archived and named.
    while (this.instructions.length > MAX_INSTRUCTIONS) {
      const [evicted] = this.instructions.splice(evictionIndex(this.instructions), 1);
      const entry = evicted.handle ? `${evicted.text} (whole message: ${evicted.handle})` : evicted.text;
      this.evicted.push(entry);
      this.evictedChars += entry.length;
      this.evictedTotal++;
      while (this.evictedChars > MAX_EVICTED_CHARS && this.evicted.length > 1) {
        const dropped = this.evicted.shift()!;
        this.evictedChars -= dropped.length;
        this.evictedGrouped -= this.grouped.get(dropped) ?? 0;
      }
    }
  }

  private addClaim(sentence: string): void {
    this.claims = this.claims.filter((entry) => entry.text !== sentence);
    this.claims.push({ text: sentence, order: this.order++ });
    if (this.claims.length > MAX_CLAIMS) this.claims.shift();
  }

  private addCommand(call: { name: string; args: string }, content: string, archive: Archiver, result?: Message['commandResult']): void {
    let command = '';
    try { command = String((JSON.parse(call.args) as { command?: unknown }).command ?? ''); } catch { /* unparsable arguments */ }
    const { status, lastLine } = commandOutcome(content, result);
    const handle = HANDLE.exec(content)?.[0] ?? (content.length >= 512 ? archive(content) ?? undefined : undefined);
    this.commands.push({
      tool: call.name, args: command ? call.args : undefined, command: normalize(command).slice(0, 160) || '(no command recorded)', status, lastLine,
      ...(handle ? { handle } : {}), order: this.order++,
    });
    if (this.commands.length > MAX_COMMANDS) trimCommand(this.commands);
  }
}

/** Whether a message is a rendered continuation state. */
export function isContinuationMessage(message: { role: string; content?: unknown }): boolean {
  return message.role === 'system' && typeof message.content === 'string' && message.content.startsWith(CONTINUATION_PREFIX);
}
