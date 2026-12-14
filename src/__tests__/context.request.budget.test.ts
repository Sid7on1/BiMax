import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { encode } from 'gpt-tokenizer';
import { AgentLoop } from '../core/agent.loop';
import { ToolRegistry } from '../tools/tool.registry';
import { buildTool } from '../tools/tool.factory';
import { CONTINUATION_PREFIX, ContinuationState } from '../context/continuation';
import { ContextManager } from '../memory/context.manager';
import { retainRecentHistory } from '../context/history';
import type { Message } from '../core/llm.provider';

/**
 * Record 50 step 6c: one budget at the request boundary. The request that leaves fits the window, what gave way is
 * recorded, and a request that cannot fit is not sent.
 */

const governor = { approveTaskExecution: async () => {} } as any;
const QUESTION = 'Which file sets the retry limit for uploads?';

function prose(chars: number): string {
  const sentence = 'Follow the project rules carefully and verify every change before reporting it. ';
  return sentence.repeat(Math.ceil(chars / sentence.length)).slice(0, chars);
}

/** Tokens in a request as sent, measured independently of the engine: system prompt, schemas, every message. */
function sentTokens(request: { messages: any[]; options: any }): number {
  return encode(String(request.options.system ?? '')).length
    + encode(JSON.stringify(request.options.tools ?? [])).length
    + request.messages.reduce((sum, m) => sum + 4 + encode(typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')).length
      + (m.tool_calls ? encode(JSON.stringify(m.tool_calls)).length : 0), 0);
}

async function turn(shape: { window: number; systemChars: number; toolChars: number; history: any[]; question?: string }) {
  const requests: Array<{ messages: any[]; options: any }> = [];
  const llm = {
    maxTokens: Math.min(4096, Math.floor(shape.window * 0.15)),
    async *chat(messages: any[], options: any = {}) {
      const main = options.system !== undefined;
      if (main) {
        requests.push({ messages: messages.map((m) => ({ ...m })), options });
        options.requestObserver?.({ id: 'fixture-request', phase: 'dispatched' });
      }
      yield { type: 'token', text: main ? 'It is src/config/limits.ts.' : '## Goal\nContinue the task.' };
    },
  } as any;
  const tools = new ToolRegistry();
  tools.register(buildTool({
    name: 'GrepTool', description: prose(shape.toolChars), isDestructive: false,
    schema: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] },
    execute: async () => 'no matches',
  }, governor));
  const loop = new AgentLoop(llm, tools, undefined, shape.window);
  let text = '';
  const question = shape.question ?? QUESTION;
  for await (const chunk of loop.execute([...shape.history, { role: 'user', content: question }], prose(shape.systemChars), { maxIterations: 1 })) {
    text += chunk;
  }
  return { requests, text, manager: (loop as any).contextManager };
}

let temp: string;
let previousStateDir: string | undefined;
beforeAll(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bimax-request-budget-'));
  previousStateDir = process.env.BIMAX_STATE_DIR;
  process.env.BIMAX_STATE_DIR = path.join(temp, 'state');
});
afterAll(() => {
  if (previousStateDir === undefined) delete process.env.BIMAX_STATE_DIR;
  else process.env.BIMAX_STATE_DIR = previousStateDir;
  fs.rmSync(temp, { recursive: true, force: true });
});

test('the request sent fits the window, carries the question, and records what gave way', async () => {
  const history = [
    { role: 'user', content: 'Constraint: never touch the migrations folder.' },
    ...Array.from({ length: 29 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', content: `Earlier turn ${i}: ${prose(200)}` })),
  ];
  const { requests, manager } = await turn({ window: 3000, systemChars: 6000, toolChars: 6000, history });

  expect(requests).toHaveLength(1);
  expect(sentTokens(requests[0])).toBeLessThanOrEqual(3000);
  expect(sentTokens(requests[0]) + manager.lastRequest.outputReserve + manager.lastRequest.margin).toBeLessThanOrEqual(3000);
  expect(requests[0].messages.at(-1)).toMatchObject({ role: 'user', content: QUESTION });
  // What gave way is still carried: the constraint is quoted in the continuation state that went with the request.
  const continuation = requests[0].messages.find((m) => String(m.content).startsWith(CONTINUATION_PREFIX));
  expect(String(continuation?.content)).toContain('never touch the migrations folder');
  expect(manager.lastRequest).toMatchObject({ window: 3000, sent: true });
  expect(manager.lastRequest.steps.length).toBeGreaterThan(0);
});

test('with room to spare nothing gives way', async () => {
  const history = Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `Turn ${i}: ${prose(120)}` }));
  const { requests, manager } = await turn({ window: 128000, systemChars: 2000, toolChars: 500, history });
  expect(requests[0].messages.filter((m) => m.role !== 'system')).toHaveLength(7);
  expect(manager.lastRequest.steps).toEqual([]);
});

test('a request whose instructions alone exceed the window is not sent, and the turn says why', async () => {
  const { requests, text, manager } = await turn({ window: 1000, systemChars: 8000, toolChars: 400, history: [] });
  expect(requests).toHaveLength(0);
  expect(text).toContain("does not fit the model's context window, so nothing was sent");
  expect(text).toContain('instructions and tool definitions alone');
  expect(manager.lastRequest).toMatchObject({ sent: false });
});

test('the latest message is never dropped to make room: a turn too large to send is refused instead', async () => {
  const { requests, text } = await turn({ window: 2000, systemChars: 400, toolChars: 200, history: [], question: prose(12000) });
  expect(requests).toHaveLength(0);
  expect(text).toContain('The latest message and the work since it are too large');
});

test('rendered within a character budget, the continuation state keeps the task and changes nothing', () => {
  const archived = new Map<string, string>();
  const archive = (saved: string) => {
    const handle = `archive:${String(archived.size + 1).padStart(32, '0')}`;
    archived.set(handle, saved);
    return handle;
  };
  const state = new ContinuationState();
  state.absorb([
    ...Array.from({ length: 8 }, (_, i) => ({ role: 'user', content: `instruction number ${i}: ${prose(60)}` })),
    ...Array.from({ length: 6 }, (_, i) => ({ role: 'assistant', content: `Attempt ${i} failed because the fixture was stale.` })),
  ] as any, archive);
  const full = state.render(archive)!;
  const small = state.render(archive, 700)!;
  expect(full.length).toBeGreaterThan(700);
  expect(small.length).toBeLessThanOrEqual(700);
  expect(small).toContain('"instruction number 0:');
  expect(small).toContain('left out to fit the request');
  // Rendering small is not destructive: the full state renders the same again.
  expect(state.render(archive)).toBe(full);
});


test('every correction to the current request survives repeated trimming in order', () => {
  const requests: Message[] = [
    { role: 'user', origin: 'human', content: 'Repair the upload.' },
    { role: 'user', origin: 'steering', content: 'Preserve the old transport.' },
    { role: 'user', origin: 'steering', content: 'Use the existing tests.' },
  ];
  const history: Message[] = [{ role: 'user', content: 'Previous task' }, ...requests, { role: 'assistant', content: 'Working' }];
  expect(retainRecentHistory(retainRecentHistory(history, 1), 1).slice(0, 3)).toEqual(requests);
});

test('an early large read can leave the active turn without losing the final tool exchange or asking for a summary', async () => {
  const chat = jest.fn();
  const manager = new ContextManager({ chat });
  const history: Message[] = [{ role: 'user', origin: 'human', content: QUESTION }];
  for (const id of ['first', 'last']) {
    history.push({ role: 'assistant', tool_calls: [{ id, type: 'function', function: { name: 'ReadFileTool', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: id, content: id === 'first' ? prose(10000) : 'limit = 2' });
  }
  const result = await manager.fitWithin(history, 500);
  expect(result.tokens).toBeLessThanOrEqual(500);
  expect(result.messages[0]).toEqual(history[0]);
  expect(result.messages[2].content).toMatch(/archive:/);
  expect(result.messages.slice(-2)).toEqual(history.slice(-2));
  expect(chat).not.toHaveBeenCalled();
});

function exchange(ids: string[], size: number): Message[] {
  return [
    { role: 'assistant', content: '', tool_calls: ids.map(id => ({
      id, type: 'function' as const, function: { name: 'EditFileTool', arguments: JSON.stringify({ text: prose(size) }) },
    })) },
    ...ids.map(id => ({ role: 'tool' as const, tool_call_id: id, content: 'Result ' + id })),
  ];
}

test('one long task sheds old calls as whole exchanges while keeping steering and the latest parallel results', async () => {
  const chat = jest.fn();
  const manager = new ContextManager({ chat });
  const original: Message = { role: 'user', origin: 'human', content: QUESTION };
  const correction: Message = { role: 'user', origin: 'steering', content: 'Keep the same API.' };
  const latest = exchange(['left', 'right'], 30);
  const history = [original, ...exchange(['old', 'older'], 12000), correction, ...latest];
  const fit = await manager.fitWithin(history, 500);
  expect(fit.tokens).toBeLessThanOrEqual(500);
  expect(fit.messages.filter(m => m.role !== 'system')).toEqual([original, correction, ...latest]);
  expect(chat).not.toHaveBeenCalled();
});

test('an oversized final exchange stays intact and does not spend a futile summary request', async () => {
  const chat = jest.fn(async function* () { yield { type: 'token' as const, text: 'Summary.' }; });
  const manager = new ContextManager({ chat }, 4000);
  const history: Message[] = Array.from({ length: 32 }, () => ({ role: 'assistant', content: prose(120) }));
  const latest = exchange(['last'], 12000);
  const fit = await manager.fitWithin([...history, { role: 'user', content: QUESTION }, ...latest], 500);
  expect(fit.tokens).toBeGreaterThan(500);
  expect(fit.messages.slice(-2)).toEqual(latest);
  expect(chat).not.toHaveBeenCalled();
});

test('a disposable outline cannot force an extra provider request', async () => {
  const chat = jest.fn(async function* () { yield { type: 'token' as const, text: 'Summary.' }; });
  const manager = new ContextManager({ chat }, 4000);
  const history: Message[] = Array.from({ length: 32 }, () => ({ role: 'assistant', content: prose(120) }));
  const request: Message = { role: 'user', origin: 'human', content: '[RepoMap] is the label I want to change.' };
  const checked = await manager.checkAndCompact([...history, { role: 'system', content: '[RepoMap]' + prose(14000) }, request], 'smart', undefined, 2000);
  const fit = await manager.fitWithin(checked, 2000);
  expect(fit.messages).toEqual([...history, request]);
  expect(chat).not.toHaveBeenCalled();
});

test('summary preserves a complete parallel group behind a correction even when the default suffix cannot fit', async () => {
  const chat = jest.fn(async function* () { yield { type: 'token' as const, text: 'Summary.' }; });
  const manager = new ContextManager({ chat }, 4000);
  const backlog: Message[] = Array.from({ length: 32 }, () => ({ role: 'assistant', content: prose(380) }));
  const request: Message = { role: 'user', origin: 'human', content: QUESTION };
  const correction: Message = { role: 'user', origin: 'steering', content: 'Keep the old API.' };
  const last = exchange(['one', 'two'], 60);
  const fit = await manager.fitWithin([request, ...backlog, ...last, correction], 500);
  expect(chat).toHaveBeenCalledTimes(1);
  expect(fit.tokens).toBeLessThanOrEqual(500);
  expect(fit.messages).toContainEqual(request);
  expect(fit.messages.slice(-4)).toEqual([...last, correction]);
});

test('discovery and summary keep the active task with steering and omit injected attachment text', async () => {
  const { focusTermsFromMessages } = await import('../memory/context.manager');
  const chat = jest.fn(async function* (_messages: Message[]) { yield { type: 'token' as const, text: 'Summary.' }; });
  const manager = new ContextManager({ chat }, 4000);
  const original: Message = { role: 'user', origin: 'human', humanText: 'Preserve InvoiceCard', content: 'Preserve InvoiceCard\nInjectedAttachment' };
  const steering: Message = { role: 'user', origin: 'steering', content: 'Update CheckoutPanel' };
  const history: Message[] = [{ role: 'user', origin: 'human', content: 'OlderTask' }, original,
    ...Array.from({ length: 30 }, (): Message => ({ role: 'assistant', content: 'Working' })), steering];
  const terms = focusTermsFromMessages(history);
  expect(terms).toEqual(expect.arrayContaining(['InvoiceCard', 'CheckoutPanel']));
  expect(terms).not.toContain('OlderTask');
  const longRequest = Array.from({ length: 60 }, (_, i) => 'InvoiceField' + i).join(' ');
  expect(focusTermsFromMessages([{ ...original, humanText: longRequest }, steering])).toContain('CheckoutPanel');
  const compacted = await manager.compact(history, undefined, false);
  const payload = String(chat.mock.calls[0][0][1].content);
  expect(payload).toContain('InvoiceCard');
  expect(payload).toContain('CheckoutPanel');
  expect(payload).not.toContain('InjectedAttachment');
  expect(compacted.filter(m => m.role === 'user')).toEqual([original, steering]);
});

test('measured provider overhead releases old output without spending a summary call or splitting the latest batch', async () => {
  const { createRunBudget, inRunBudget, reserveRun } = await import('../core/run.budget');
  const tools = new ToolRegistry();
  tools.register(buildTool({
    name: 'InspectTool', description: 'Inspect records', isDestructive: false,
    schema: { type: 'object', properties: { index: { type: 'number' } } },
    execute: async ({ index }) => 'recent record ' + index + prose(750),
  }, governor));
  const budget = createRunBudget();
  const history: Message[] = [{ role: 'user', origin: 'human', content: QUESTION }];
  history.push({ role: 'assistant', tool_calls: [{ id: 'old', type: 'function', function: { name: 'InspectTool', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'old', content: prose(12000) });
  let rounds = 0;
  let last: Message[] = [];
  const provider: import('../core/llm.provider').LLMProvider = {
    async *chat(messages, options) {
      expect(options.system).toBeDefined();
      if (!rounds++) {
        options.requestObserver?.({ id: 'budget', phase: 'dispatched', inputEstimate: 15000 });
        reserveRun(20000, 0).settle();
        yield { type: 'usage', prompt: 123000, completion: 100 };
        for (let index = 0; index < 8; index++)
          yield { type: 'tool_call', name: 'InspectTool', id: 'new-' + index, args: JSON.stringify({ index }) };
      } else {
        last = messages.slice();
        yield { type: 'token', text: 'All records inspected.' };
      }
      yield { type: 'done' };
    },
  };
  await inRunBudget(budget, async () => {
    const loop = new AgentLoop(provider, tools, undefined, 128000);
    for await (const _ of loop.execute(history, 'sys', { maxIterations: 3 })) { /* drain */ }
    expect(new BigInt64Array(budget)[0]).toBe(20000n);
  });
  expect(rounds).toBe(2);
  expect(last.find(m => m.tool_call_id === 'old')?.content).toContain('archive:');
  for (let i = 0; i < 8; i++)
    expect(last.find(m => m.tool_call_id === 'new-' + i)?.content).toContain('recent record ' + i);
});

test('a provider rejection constrains later rounds even after a successful tool call', async () => {
  const tools = new ToolRegistry();
  tools.register(buildTool({
    name: 'InspectTool', description: 'Inspect records', isDestructive: false,
    schema: { type: 'object', properties: {} },
    execute: async () => 'Latest evidence ' + prose(13000),
  }, governor));
  const seen: Message[][] = [];
  const provider: import('../core/llm.provider').LLMProvider = {
    async *chat(messages) {
      seen.push(messages.slice());
      if (seen.length === 1) {
        yield { type: 'error', kind: 'context', recoverable: true, message: 'Context length exceeded' };
        return;
      }
      if (seen.length === 2) yield { type: 'tool_call', id: 'latest', name: 'InspectTool', args: '{}' };
      else yield { type: 'token', text: 'The inspection is complete.' };
      yield { type: 'done' };
    },
  };
  const history: Message[] = [{ role: 'user', origin: 'human', content: QUESTION }];
  for (let i = 0; i < 3; i++) history.push(
    {role:'assistant', tool_calls:[{id:'prior-'+i, type:'function', function:{name:'InspectTool',arguments:'{}'}}]},
    {role:'tool', tool_call_id:'prior-'+i, content:'Previous '+i+prose(10000)});
  const loop = new AgentLoop(provider, tools, undefined, 128000);
  for await (const _ of loop.execute(history, 'sys', { maxIterations: 4, skipRepoMap: true })) { /* drain */ }
  expect(seen).toHaveLength(3);
  const last = seen[2];
  expect(last.some(m => m.content === QUESTION)).toBe(true);
  expect(last.find(m => m.tool_call_id === 'latest')?.content).toContain('Latest evidence');
  const prior = (messages: Message[]) => messages.filter(m => String(m.content).startsWith('Previous ')).length;
  expect(prior(last)).toBeLessThan(prior(seen[1]));
});
