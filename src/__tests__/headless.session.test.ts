import { mkdirSync } from 'node:fs';
import { hashFileText } from '../memory/file-state-cache';
import { engineEvents, type MessageEntry } from '../engine/events';
import { HeadlessSession, type HeadlessDeps } from '../protocol/headless.session';
import '../engine/commands/meta';
import { globalCommandRegistry } from '../engine/commands/registry';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgentLoop } from '../core/agent.loop';
import { currentRun, readRunCheckpoint } from '../core/run.checkpoint';
import { GlobalPrompter } from '../engine/prompter';
import { ToolRegistry } from '../tools/tool.registry';
import type { LLMProvider } from '../core/llm.provider';
import { Governor } from '../governor/governor';
import { EventBus } from '../core/event.bus';
import { createWriteFileTool } from '../tools/implementations/file.tool';
import { createMultiEditTool } from '../tools/implementations/multiedit.tool';
import { createEditFileTool } from '../tools/implementations/edit.tool';
import { isDiffApprovalEnabled, registerDiffApprover, setDiffApprovalEnabled } from '../engine/diffApproval';
import { getAgentMode } from '../engine/agentMode';
import { applyAgentMode } from '../engine/applyMode';
import { ProtocolHost } from '../protocol/host';
import type { Outbound } from '../protocol/protocol';

// The headless session must honor /tier identically to Ink's FullScreen: a set_tier event pins the
// model tier and reflects it in the footer via a model_tier emit. (Routing itself is exercised at
// the turn level; here we pin the keystone behavior — set_tier → pin → model_tier — without an LLM.)
describe('HeadlessSession — set_tier routing parity', () => {
  it('pins the tier on set_tier and clears it on auto, emitting model_tier each time', () => {
    // Constructor only wires the set_tier listener; deps aren't touched until a turn runs.
    new HeadlessSession({ personas: {}, options: {}, graphStore: {} as any });

    const seen: any[] = [];
    const onTier = (p: any) => seen.push(p);
    engineEvents.on('model_tier', onTier);
    try {
      engineEvents.emit('set_tier', 'heavy');
      engineEvents.emit('set_tier', 'auto');
    } finally {
      engineEvents.off('model_tier', onTier);
    }

    expect(seen).toEqual([
      { tier: 'heavy', pinned: 'heavy' }, // pinned heavy
      { tier: 'lite', pinned: null },     // auto clears the pin; footer points at lite by default
    ]);
  });

  it('runs an engine continuation without fabricating a visible user message', async () => {
    const execute = jest.fn(async (_prompt: string, onToken: (token: string) => void, options: any) => {
      expect(options.internalTurn).toBe(true);
      onToken('Coordinator continued the outcome.');
      return '';
    });
    const persona = { messages: [], execute } as any;
    const llmAdapter = { userModel: 'same-model', liteModel: 'same-model' } as any;
    const session = new HeadlessSession({
      personas: { bimax: persona },
      options: { llmAdapter, maxToolIterations: 5, governor: { mode: 'default' } },
      graphStore: {} as any,
    });
    const messages: any[] = [];
    const onMessage = (message: any) => messages.push(message);
    engineEvents.on('message', onMessage);
    try {
      await expect(session.dispatchAutonomous('Implement the next outcome step.')).resolves.toBe('completed');
    } finally {
      engineEvents.off('message', onMessage);
    }
    expect(execute).toHaveBeenCalledTimes(1);
    expect(messages.some(message => message.role === 'user')).toBe(false);
    expect(messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'assistant', content: 'Coordinator continued the outcome.' }),
    ]));
  });

  it.each([false, true])('keeps analysis alongside an incidental failed check only when no edits were recorded (edited=%s)', async edited => {
    const answer = 'The worker owns the queue. Its state is lost on restart.';
    const execute = async (_prompt: string, onToken: (text: string) => void) => {
      if (edited) engineEvents.emit('review_change', { file: 'worker.ts' });
      engineEvents.emit('review_evidence', { command: 'npm test', ok: false });
      onToken(answer);
    };
    const session = new HeadlessSession({
      personas: { bimax: { messages: [], execute } as any },
      options: { llmAdapter: { userModel: 'model', liteModel: 'model' }, governor: { mode: 'default' } },
      graphStore: {} as any,
    });
    const replies: string[] = [];
    const collect = (msg: any) => { if (msg.segment === 'response') replies.push(msg.content); };
    engineEvents.on('message', collect);
    try {
      await session.dispatch('Trace how the worker persists the queue in this project.');
    } finally {
      engineEvents.off('message', collect);
    }
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain('`npm test` failed.');
    expect(replies[0].includes(answer)).toBe(!edited);
  });

  it('persists slash-command settings through the headless dependency', async () => {
    const saveConfig = jest.fn().mockResolvedValue({});
    const applyConfig = jest.fn();
    const session = new HeadlessSession({
      personas: {},
      options: { model: 'old/model', llmAdapter: { applyConfig } },
      graphStore: {} as any,
      saveConfig,
    });
    await session.dispatch('/model new/model');
    expect(applyConfig).toHaveBeenCalledWith({ model: 'new/model' });
    expect(saveConfig).toHaveBeenCalledWith({ model: 'new/model' });
  });

  it('aborts the active engine continuation immediately when interrupted', async () => {
    const execute = jest.fn((_prompt: string, _onToken: any, options: any) => new Promise<void>(resolve => {
      options.signal.addEventListener('abort', () => resolve(), { once: true });
    }));
    const session = new HeadlessSession({
      personas: { bimax: { messages: [], execute } as any },
      options: { llmAdapter: { userModel: 'model', liteModel: 'model' }, maxToolIterations: 5, governor: { mode: 'default' } },
      graphStore: {} as any,
    });
    const turn = session.dispatch('perform a multi-step coding task');
    await new Promise(resolve => setImmediate(resolve));
    session.interrupt();
    await turn;
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('keeps a Desktop project greeting out of the repair harness and does not repeat it after a stall', async () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_DESKTOP_ONE_MODEL: '1',
      BIMAX_DESKTOP_RUN_CHECKPOINT: path.join(tmpdir(), 'bimax-unused-greeting-checkpoint.json') });
    const execute = jest.fn();
    const converse = jest.fn().mockRejectedValue(new Error('LLM stream timeout: test stall'));
    const session = new HeadlessSession({
      personas: { bimax: { messages: [], execute, converse } as any }, options: {}, graphStore: {} as any,
    });
    const onMessage = jest.fn();
    engineEvents.on('message', onMessage);
    try {
      await session.dispatch('hi', undefined, undefined, 'greeting');
      expect(converse).toHaveBeenCalledTimes(1);
      expect(execute).not.toHaveBeenCalled();
      expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({ role: 'system', level: 'error',
        content: expect.stringContaining('LLM stream timeout') }));
    } finally {
      engineEvents.off('message', onMessage);
      env.restore();
    }
  });

  it('streams chat code once and leaves project actions on the regular route', async () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_DESKTOP_ONE_MODEL: '1',
      BIMAX_DESKTOP_RUN_CHECKPOINT: path.join(tmpdir(), 'bimax-unused-inline-code-checkpoint.json') });
    const snippet = '```python\nprint("Hello, World!")\n```';
    const converse = jest.fn(async (_prompt: string, onToken: (token: string) => void) => { onToken(snippet); });
    const execute = jest.fn(async (_prompt: string, onToken: (token: string) => void) => { onToken('Project answer'); });
    const llmAdapter = { userModel: 'selected-model', liteModel: 'quick-model' };
    const session = new HeadlessSession({
      personas: { bimax: { messages: [], execute, converse } as any }, options: { llmAdapter },
      graphStore: {} as any,
    });
    const message = jest.fn();
    engineEvents.on('message', message);
    try {
      const prompt = 'give me the code for hello world in python here';
      await session.dispatch(prompt, undefined, undefined, 'snippet');
      expect(converse).toHaveBeenCalledTimes(1);
      expect(converse).toHaveBeenCalledWith(prompt, expect.any(Function), expect.objectContaining({ inlineCode: true, useLite: false }));
      expect(execute).not.toHaveBeenCalled();
      expect(message.mock.calls.filter(([item]) => item.role === 'assistant'))
        .toEqual([[expect.objectContaining({ content: snippet })]]);
      await session.dispatch('Create hello.py with a greeting.', undefined, undefined, 'project');
      expect(execute).toHaveBeenCalledTimes(1);
      expect(converse).toHaveBeenCalledTimes(1);
    } finally {
      engineEvents.off('message', message);
      env.restore();
    }
  });

  it('does not give a failed snippet request access to tools on retry', async () => {
    const execute = jest.fn();
    const converse = jest.fn().mockRejectedValue(new Error('Fixture provider stopped responding'));
    const session = new HeadlessSession({
      personas: { bimax: { messages: [], execute, converse } as any },
      options: {}, graphStore: {} as any,
    });
    await session.dispatch('Show me a Go code snippet.');
    expect(converse).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  });
});

test('streams commentary and a final answer around two tool rounds within one user turn', async () => {
  const registry = new ToolRegistry();
  let releaseSlow!: () => void;
  const slow = new Promise<void>(resolve => { releaseSlow = resolve; });
  registry.register({ name: 'InspectTool', description: 'Inspect a fixture', isDestructive: false,
    isConcurrencySafe: true, schema: { type: 'object', properties: { target: { type: 'string' } } },
    execute: async ({ target }) => {
      if (target === 'slow') { await slow; return 'slow result'; }
      return 'fast result';
    },
  });
  registry.register({ name: 'CheckTool', description: 'Check a fixture', isDestructive: false, isConcurrencySafe: false,
    schema: { type: 'object', properties: {} }, execute: async () => { throw new Error('fixture mismatch'); },
  });
  let round = 0;
  const provider: LLMProvider = { chat: async function* (messages, options) {
    round++;
    if (round === 1) {
      yield { type: 'thinking', text: 'private provider reasoning' };
      yield { type: 'token', text: 'I’ll inspect ' };
      yield { type: 'token', text: 'both inputs.' };
      yield { type: 'tool_call', id: 'slow', name: 'InspectTool', args: '{"target":"slow"}' };
      yield { type: 'tool_call', id: 'fast', name: 'InspectTool', args: '{"target":"fast"}' };
    } else if (round === 2) {
      expect(messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['slow', 'fast']);
      expect(messages.filter(m => m.content === 'I’ll inspect both inputs.')).toHaveLength(1);
      yield { type: 'token', text: 'Superseded partial draft. ' };
      yield { type: 'error', message: 'fixture connection reset', kind: 'transient', recoverable: true, retryAfterSecs: 0 };
      return;
    } else if (round === 3) {
      expect(options.tools?.map(tool => tool.name)).toContain('ReportProgress');
      yield { type: 'tool_call', id: 'progress', name: 'ReportProgress', args: JSON.stringify({ message: 'Both inputs loaded. I’ll check their agreement.' }) };
      yield { type: 'tool_call', id: 'check', name: 'CheckTool', args: '{}' };
    } else {
      expect(messages.at(-1)?.content).toContain('fixture mismatch');
      expect(messages.find(message => message.tool_call_id === 'progress')?.content).toContain('Progress message acknowledged');
      yield { type: 'token', text: 'Both inputs loaded. ' };
      yield { type: 'token', text: 'The comparison failed.' };
    }
    yield { type: 'done' };
  } };
  const loop = new AgentLoop(provider, registry);
  const persona = { messages: [], execute: async (query: string, onToken: (text: string) => void, options: any) => {
    for await (const token of loop.execute([{ role: 'user', content: query }], '', { ...options, askForCompletionCheck: false })) onToken(token);
  } };
  const session = new HeadlessSession({ personas: { bimax: persona as any },
    options: { llmAdapter: provider, maxToolIterations: 5 }, graphStore: {} as any });
  const sent: Outbound[] = [];
  const host = new ProtocolHost(msg => {
    sent.push(msg);
    if (msg.t === 'event' && msg.name === 'tool_call_result' && (msg.args[0] as any)?.id === 'fast') releaseSlow();
  });
  host.attach(engineEvents);
  try {
    await session.dispatch('Inspect both inputs and check their agreement.', { names: ['InspectTool', 'CheckTool'] }, undefined, 'timeline-fixture');
  } finally { host.detach(); }
  const events = sent.flatMap(msg => msg.t === 'event' ? [msg] : []);
  expect(events.filter(e => e.name === 'message').map(e => e.args[0] as any).filter(m => m.level === 'error')).toEqual([]);
  const relevant = events.flatMap(({ name, args }) => {
    const value = args[0] as any;
    if (name === 'message' && value.role !== 'system') return [value.segment ?? value.role];
    if (name === 'tool_call' || name === 'tool_call_result') return [`${value.id}:${value.status}`];
    return [];
  });
  expect(relevant).toEqual(['user', 'commentary', 'slow:running', 'fast:running', 'fast:success', 'slow:success',
    'commentary', 'check:running', 'check:error', 'response']);
  const prose = events.filter(e => e.name === 'message').map(e => e.args[0] as any).filter(m => m.role === 'assistant');
  expect(prose.map(m => [m.turnId, m.sequence, m.content])).toEqual([
    ['timeline-fixture', 0, 'I’ll inspect both inputs.'],
    ['timeline-fixture', 2, 'Both inputs loaded. I’ll check their agreement.'],
    ['timeline-fixture', 3, 'Both inputs loaded. The comparison failed.'],
  ]);
  expect(events.some(e => e.name === 'stream_discard')).toBe(true);
  expect(events.findIndex(e => e.name === 'stream_token')).toBeLessThan(events.findIndex(e => e.name === 'tool_call'));
  expect(JSON.stringify(events)).not.toContain('private provider reasoning');
  expect(round).toBe(4);
  expect(session.isBusy).toBe(false);
});

test.each([true, false])('an explained loop stop is distinct from an empty provider reply (%s)', async stopped => {
  const persona = { messages: [], execute: async () => {
    if (stopped) {
      engineEvents.emit('turn_failure', { kind: 'loop_limit' });
      engineEvents.emit('message', { role: 'system', content: 'Stopped repeated attempts.' });
    }
    return '';
  } };
  const session = new HeadlessSession({ personas: { bimax: persona as any }, options: { llmAdapter: {} }, graphStore: {} as any });
  const seen: string[] = [];
  const onMessage = (m: {content: string}) => seen.push(m.content);
  engineEvents.on('message', onMessage);
  try { await expect(session.dispatchAutonomous('Check the project.')).resolves.toBe('failed'); }
  finally { engineEvents.off('message', onMessage); }
  expect(seen.some(s => s.includes('empty response'))).toBe(!stopped);
});

test.each([true, false])('an edit at the tool limit stays incomplete with its actual receipt (passed=%s)', async passed => {
  const execute = async (_: string, onToken: (text: string) => void) => {
    engineEvents.emit('review_change', { file: 'transform.js' });
    engineEvents.emit('review_evidence', { command: 'npm test', ok: passed });
    engineEvents.emit('turn_failure', { kind: 'loop_limit' });
    onToken(passed ? 'Changed the transform. The integration case is still open.' : 'All tests passed.');
  };
  const session = new HeadlessSession({
    personas: { bimax: { messages: [], execute } as any },
    options: { llmAdapter: {} }, graphStore: {} as any,
  });
  const seen: string[] = [];
  const onMessage = (m: MessageEntry) => { if (m.segment === 'response') seen.push(m.content); };
  engineEvents.on('message', onMessage);
  try { await expect(session.dispatchAutonomous('Check the transform.')).resolves.toBe('failed'); }
  finally { engineEvents.off('message', onMessage); }
  expect(seen).toHaveLength(1);
  expect(seen[0]).toContain('Partial result');
  expect(seen[0]).toContain('transform.js');
  expect(seen[0]).toContain(passed ? 'integration case is still open' : '`npm test` failed');
  expect(seen[0]).not.toContain('All tests passed');
});

test('Stop preserves already delivered commentary and marks the unfinished response as interrupted', async () => {
  const persona = { messages: [], execute: async (_: string, onToken: (text: string) => void, options: any) => {
    onToken('I’ll inspect the input.');
    options.onTextBoundary('commentary', 'I’ll inspect the input.');
    onToken('The relevant line is');
    session.interrupt();
  } };
  const session = new HeadlessSession({ personas: { bimax: persona as any }, options: { llmAdapter: {} }, graphStore: {} as any });
  const seen: any[] = [];
  const onMessage = (m: any) => seen.push(m);
  engineEvents.on('message', onMessage);
  try { await expect(session.dispatchAutonomous('Inspect the fixture now.')).resolves.toBe('interrupted'); }
  finally { engineEvents.off('message', onMessage); }
  expect(seen.filter(m => m.role === 'assistant').map(m => [m.segment, m.content])).toEqual([
    ['commentary', 'I’ll inspect the input.'], ['interrupted', 'The relevant line is'],
  ]);
});

// A menu crosses the wire as a MessageEntry whose payload carries the id the engine keyed its
// registry on. Both ids used to differ (`ui-…` on the entry, `menu-N` in the registry), so a
// front-end replying with the message id matched nothing: `selectMenu` fell through to
// "dispatch the value as a command", and every option whose value is NOT a command (a model id,
// a rule index, `__custom__`) silently did nothing.
describe('HeadlessSession — menu id + label contract', () => {
  function emitAndCapture(menu: any): { entry: any; session: HeadlessSession } {
    const session = new HeadlessSession({ personas: {}, options: {}, graphStore: {} as any });
    const seen: any[] = [];
    const onMessage = (m: any) => { if (m.uiComponent === 'menu') seen.push(m); };
    engineEvents.on('message', onMessage);
    try {
      (session as any).emitMenu(menu);
    } finally {
      engineEvents.off('message', onMessage);
    }
    return { entry: seen[0], session };
  }

  it('emits one id on both the message and its payload, and that id runs onSelect', () => {
    const onSelect = jest.fn();
    const { entry, session } = emitAndCapture({
      title: 'Pick a model',
      options: [{ label: 'Fast', value: 'vendor/fast-model' }],
      onSelect,
    });

    expect(entry.payload.id).toBe(entry.id);

    // Replying with the MESSAGE id (what the desktop renderer has) must reach the real handler.
    session.selectMenu(entry.id, 'vendor/fast-model');
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: 'vendor/fast-model' }));
  });

  it('strips terminal bracket decoration from option labels but never from values', () => {
    const { entry } = emitAndCapture({
      title: 'Codebase Map',
      options: [
        { label: '[ Start Indexing ]', value: '/index force' },
        { label: 'Skip', value: '' },
      ],
    });
    expect(entry.payload.options.map((o: any) => o.label)).toEqual(['Start Indexing', 'Skip']);
    expect(entry.payload.options[0].value).toBe('/index force');
  });
});


describe('HeadlessSession — clear drains the previous turn', () => {
  it('clears every persona after cancellation settles before admitting the next input', async () => {
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    let release!: () => void;
    const drain = new Promise<void>(resolve => { release = resolve; });
    let oldSignal!: AbortSignal;
    const persona: any = { messages: [{ role: 'user', content: 'old task' }], resetContextSession: jest.fn() };
    persona.execute = jest.fn(async (prompt: string, onToken: any, options: any) => {
      if (prompt === 'perform the old coding task') {
        oldSignal = options.signal;
        started();
        await drain;
        persona.messages.push({ role: 'assistant', content: 'late old result' });
        onToken('late old result');
      } else {
        expect(persona.messages).toEqual([]);
        onToken('new result');
      }
    });
    const other: any = { messages: [{ role: 'assistant', content: 'other old task' }], resetContextSession: jest.fn() };
    const session = new HeadlessSession({ personas: { bimax: persona, other }, options: {
      llmAdapter: { userModel: 'model', liteModel: 'model' }, governor: { mode: 'default' },
    }, graphStore: {} as any });
    const events: string[] = [];
    const onClear = () => events.push('clear');
    const onToken = (token: string) => events.push(token);
    engineEvents.on('clear', onClear);
    engineEvents.on('stream_token', onToken);
    try {
      const old = session.dispatch('perform the old coding task');
      await ready;
      const clear = session.dispatch('/clear force');
      const next = session.dispatch('perform the new coding task');
      expect(oldSignal.aborted).toBe(true);
      expect(events).toEqual([]);
      release();
      await Promise.all([old, clear, next]);
      // Drain the old handler, but suppress tokens delivered after Stop.
      expect(events).toEqual(['clear', 'new result']);
      expect(other.messages).toEqual([]);
      expect(persona.execute).toHaveBeenCalledTimes(2);
      expect(other.resetContextSession).toHaveBeenCalled();
    } finally {
      engineEvents.off('clear', onClear);
      engineEvents.off('stream_token', onToken);
    }
  });
});


it('does not announce or emit clear when history replacement is refused', async () => {
  const onClear = jest.fn();
  engineEvents.on('clear', onClear);
  try {
    const result = await globalCommandRegistry.execute('/clear force', {
      restoreMessages: () => false,
    } as any);
    expect(onClear).not.toHaveBeenCalled();
    expect(result).toMatchObject({ type: 'message', level: 'info' });
    expect((result as any).content).toContain('still busy');
  } finally { engineEvents.off('clear', onClear); }
});

test('a host-scoped hello uses the full persona with exactly that scope and separate visible words', async () => {
 const execute=jest.fn(async (_prompt:string,token:(s:string)=>void)=>{token('Observed fixture.');return '';});
 const converse=jest.fn(),persona={messages:[],execute,converse} as any;
 const session=new HeadlessSession({personas:{bimax:persona},options:{llmAdapter:{userModel:'same',liteModel:'same'},maxToolIterations:5},graphStore:{} as any});
 const messages:any[]=[],listener=(m:any)=>messages.push(m);engineEvents.on('message',listener);
 try {await session.dispatch('hello',{names:['NativeHost','AskUserTool'],required:'NativeHost'},'@CU hello · Fixture','queued-one');}
 finally {engineEvents.off('message',listener);}
 expect(converse).not.toHaveBeenCalled();expect(execute).toHaveBeenCalledTimes(1);
 expect(execute.mock.calls[0][0]).toBe('hello');
 expect((execute.mock.calls[0] as any[])[2]).toMatchObject({toolNames:['NativeHost','AskUserTool'],requireTool:'NativeHost'});
 expect(messages.find(m=>m.role==='user')).toMatchObject({id:'input-queued-one',content:'@CU hello · Fixture'});
});

test('repository reports use this turn’s evidence and prose alone does not create a repair report', async () => {
  const execute = jest.fn(async (prompt: string, onToken: (text: string) => void, options: import('../core/agent.loop').AgentLoopOptions) => {
    if (prompt.includes('path.util.ts')) {
      engineEvents.emit('review_change', { tool: 'EditFileTool', file: 'src/tools/path.util.ts' });
      // A tool round commits progress before the result. A token after the
      // final result is an answer and must survive alongside the receipt.
      const progress = 'I will run the tests again.';
      onToken(progress);
      options.onTextBoundary?.('commentary', progress);
      engineEvents.emit('review_test_report', {
        command: 'node verify.cjs', passes: 3, reportedCoverageFiles: ['src/tools/path.util.ts'],
      });
      engineEvents.emit('tool_call_result', { id: 'check', toolName: 'BashTool', status: 'success' });
    } else {
      onToken(prompt.includes('books') ? 'A bookshelf holds books.' : 'Which test is failing?');
    }
  });
  const session = new HeadlessSession({
    personas: { bimax: { messages: [], execute } as any },
    options: { llmAdapter: { userModel: 'model', liteModel: 'model' } },
    graphStore: {} as any,
  });
  const messages: string[] = [];
  const failures: unknown[] = [];
  const commentary: string[] = [];
  const onMessage = (entry: { role: string; content: string; segment?: string }) => {
    if (entry.role === 'assistant') (entry.segment === 'commentary' ? commentary : messages).push(entry.content);
  };
  const onFailure = (event: unknown) => failures.push(event);
  engineEvents.on('message', onMessage);
  engineEvents.on('turn_failure', onFailure);
  try {
    await session.dispatch('Fix the failing test in path.util.ts. Run node verify.cjs.');
    await session.dispatch('Repair the failing test in the project.');
    await session.dispatch('Explain how books fit on a shelf.');
  } finally {
    engineEvents.off('message', onMessage);
    engineEvents.off('turn_failure', onFailure);
  }
  expect(commentary).toEqual(['I will run the tests again.']);
  expect(messages).toEqual([
    'Changed `src/tools/path.util.ts`.\n\n`node verify.cjs` reported 3 passing tests. The runner reported coverage for `src/tools/path.util.ts`.',
    'Which test is failing?',
    'A bookshelf holds books.',
  ]);
  expect(failures).toEqual([]);
});

test('Desktop still opens plan review when the model explicitly requests it', async () => {
  const cwd = process.cwd();
  const existing = process.env.BIMAX_DESKTOP_RUN_CHECKPOINT;
  const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'bimax-project-dispatch-')));
  const root = path.join(scratch, 'project');
  mkdirSync(root);
  const file = path.join(scratch, 'run.json');
  process.chdir(root);
  process.env.BIMAX_DESKTOP_RUN_CHECKPOINT = file;
  const prompt = 'Invoices lose the last cent. Show me a staged plan before making changes.';
  const edit = jest.fn();
  const registry = new ToolRegistry();
  for (const name of ['EditFileTool', 'WriteFileTool']) {
    registry.register({ name, description: 'Edit a file', isDestructive: true, isConcurrencySafe: false,
      schema: { type: 'object', properties: { path: { type: 'string' } } }, execute: edit });
  }
  const chat: LLMProvider['chat'] = async function* (messages, options) {
    const names = options.tools?.map(tool => tool.name);
    if (names?.includes('PlanProjectRepair')) {
      if (messages.some(message => message.content === prompt)) {
        yield { type: 'tool_call', id: 'choose-repair', name: 'PlanProjectRepair', args: '{"files":["money.src"]}' };
      } else yield { type: 'token', text: 'Invoices can be printed.' };
    } else if (!messages.some(message => message.role === 'tool')) {
      expect(names).toEqual(['FindProjectFiles', 'ReadProjectFiles']);
      yield { type: 'tool_call', id: 'inspect', name: 'ReadProjectFiles', args: '{"files":["money.src","quality.md"]}' };
    } else {
      yield { type: 'token', text: JSON.stringify([{ files: ['money.src'], goal: 'Keep the final cent',
        check: { cwd: '.', argv: ['node', 'audit.cjs'], evidenceFile: 'quality.md', successLine: 'Invoice checked' } }]) };
    }
    yield { type: 'done' };
  };
  const provider = { chat: jest.fn(chat), userModel: 'test-model', liteModel: 'test-model' };
  const execute = jest.fn(async (query: string, onToken: (text: string) => void, options: any) => {
    const run = currentRun();
    if (run?.staged) {
      expect(readRunCheckpoint(file, root)?.planApproval).toBe('approved');
      const step = run.begin('EditFileTool', { path: 'money.src' });
      writeFileSync('money.src', 'rounded arithmetic');
      const proofs = [{ path: path.join(root, 'money.src'), hash: hashFileText('rounded arithmetic') }];
      const revision = await run.observePlanEdits(step, proofs);
      expect(revision).toBeDefined();
      run.finish(step, true, undefined, undefined, false, proofs, revision);
      run.finish(run.begin('BashTool', { command: 'node audit.cjs' }), true, 0, '{"stdout":"Invoice checked"}');
      return;
    }
    const loop = new AgentLoop(provider, registry);
    for await (const chunk of loop.execute([{ role: 'user', content: query }], '', options)) onToken(chunk);
  });
  const ask = jest.spyOn(GlobalPrompter, 'ask').mockImplementation(async (_question, _options, details) => {
    expect(details?.body).toContain('node audit.cjs');
    expect(readRunCheckpoint(file, root)).toMatchObject({ planApproval: 'pending', steps: [] });
    expect(edit).not.toHaveBeenCalled();
    return 'Approve plan';
  });
  try {
    writeFileSync('money.src', 'loses a cent');
    writeFileSync('quality.md', 'Run node audit.cjs and require Invoice checked');
    execFileSync('git', ['init', '-q']);
    execFileSync('git', ['add', 'money.src', 'quality.md']);
    const session = new HeadlessSession({ personas: { bimax: { messages: [], execute } as any },
      options: { llmAdapter: provider, maxToolIterations: 4 }, graphStore: {} as any });
    await session.dispatch('How are invoices printed?', undefined, undefined, 'chat-1');
    expect(provider.chat).toHaveBeenCalledTimes(1);
    expect(existsSync(file)).toBe(false);
    expect(ask).not.toHaveBeenCalled();
    await session.dispatch(prompt, undefined, undefined, 'repair-1');
    expect(ask).toHaveBeenCalledTimes(1);
    expect(edit).not.toHaveBeenCalled();
    expect(provider.chat).toHaveBeenCalledTimes(4);
    expect(readRunCheckpoint(file, root)).toMatchObject({ id: 'repair-1', status: 'completed' });
  } finally {
    ask.mockRestore();
    process.chdir(cwd);
    if (existing === undefined) delete process.env.BIMAX_DESKTOP_RUN_CHECKPOINT;
    else process.env.BIMAX_DESKTOP_RUN_CHECKPOINT = existing;
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('composer rules change real project approvals, including after leaving a read-only work style', async () => {
  const previousCwd = process.cwd();
  const root = realpathSync(mkdtempSync(path.join(previousCwd, '.approval-test-')));
  const oldRoot = process.env.BIMAX_THREAD_ROOT;
  const oldWorkspace = process.env.WORKSPACE_ROOT;
  const oldDiffApproval = isDiffApprovalEnabled();
  const oldMode = getAgentMode();
  process.env.BIMAX_THREAD_ROOT = process.env.WORKSPACE_ROOT = root;
  const governor = new Governor(new EventBus());
  const session = new HeadlessSession({ personas: {}, options: { governor }, graphStore: {} as any });
  const prompts = jest.spyOn(GlobalPrompter, 'ask').mockResolvedValue('Deny');
  const diff = jest.fn();
  const tool = createWriteFileTool(governor);
  const file = path.join(root, 'note.txt');
  registerDiffApprover(diff);
  try {
    process.chdir(root);
    session.applyControls({ mode: 'explore', autonomy: 'plan' });
    await expect(governor.approveTaskExecution('FILE_WRITE', { targetPath: file, context: { cwd: root } })).rejects.toThrow('Plan mode');

    session.applyControls({ autonomy: 'ask' });
    expect(getAgentMode()).toBe('general');
    expect(governor.mode).toBe('interactive');
    await expect(tool.execute({ path: file, content: 'ask\n' }, { cwd: root })).rejects.toThrow('Action declined');
    expect(existsSync(file)).toBe(false);
    prompts.mockResolvedValueOnce('Allow');
    await tool.execute({ path: file, content: 'ask\n' }, { cwd: root });
    expect(readFileSync(file, 'utf8')).toBe('ask\n');
    expect(prompts).toHaveBeenCalledTimes(2);
    expect(diff).not.toHaveBeenCalled();
    prompts.mockClear();

    session.applyControls({ mode: 'code', autonomy: 'auto' });
    const routine = path.join(root, 'routine.txt');
    await tool.execute({ path: routine, content: 'auto\n' }, { cwd: root });
    expect(readFileSync(routine, 'utf8')).toBe('auto\n');
    const edit = createEditFileTool(governor);
    writeFileSync(file, 'ask\nkeep\ntail\n');
    await edit.execute({ path: file, oldString: 'ask\nkeep', newString: 'two\nlines' }, { cwd: root });
    expect(readFileSync(file, 'utf8')).toBe('two\nlines\ntail\n');
    await createMultiEditTool(governor).execute({ edits: [
      { path: file, oldString: 'two', newString: 'three' },
      { path: file, oldString: 'tail', newString: 'end' },
    ] }, { cwd: root });
    expect(readFileSync(file, 'utf8')).toBe('three\nlines\nend\n');
    expect(prompts).not.toHaveBeenCalled();
    await expect(tool.execute({ path: file, content: 'replace' }, { cwd: root })).rejects.toThrow('Action declined');
    for (const args of [
      { oldString: 'three\nlines\nend', newString: 'all' },
      { oldString: 'three', newString: 'all', replaceAll: true },
      { oldString: 'three', newString: '' },
    ]) {
      await expect(edit.execute({ path: file, ...args }, { cwd: root })).rejects.toThrow('Action declined');
    }
    await expect(governor.approveTaskExecution('FILE_DELETE', { targetPath: file, context: { cwd: root }, isDestructive: true })).rejects.toThrow('Action declined');
    session.applyControls({ autonomy: 'ask' });
    prompts.mockClear();
    prompts.mockResolvedValueOnce('Allow');
    await edit.execute({ path: file, oldString: 'three', newString: 'confirmed' }, { cwd: root });
    expect(readFileSync(file, 'utf8')).toBe('confirmed\nlines\nend\n');
    expect(prompts).toHaveBeenCalledTimes(1);
    expect(prompts).toHaveBeenCalledWith(expect.any(String), expect.any(Array),
      expect.objectContaining({ body: expect.stringContaining('+confirmed') }));
    expect(diff).not.toHaveBeenCalled();

    session.applyControls({ autonomy: 'full' });
    expect(governor.budget.enabled).toBe(false);
    await expect(governor.approveTaskExecution('FILE_WRITE', { targetPath: file, context: { cwd: root } })).rejects.toThrow('Action declined');
    session.applyControls({ autonomy: 'ask' });
    expect(governor.budget.enabled).toBe(true);
  } finally {
    process.chdir(previousCwd);
    if (oldRoot === undefined) delete process.env.BIMAX_THREAD_ROOT; else process.env.BIMAX_THREAD_ROOT = oldRoot;
    if (oldWorkspace === undefined) delete process.env.WORKSPACE_ROOT; else process.env.WORKSPACE_ROOT = oldWorkspace;
    registerDiffApprover(null);
    setDiffApprovalEnabled(oldDiffApproval);
    applyAgentMode(oldMode, governor);
    prompts.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);

test('silent tool rounds create ordered public progress without extra provider messages or requests', async () => {
  const registry = new ToolRegistry();
  registry.register({ name: 'ReadFileTool', description: 'Inspect a fixture', isDestructive: false,
    isConcurrencySafe: true, schema: { type: 'object', properties: { path: { type: 'string' } } },
    execute: async ({ path }) => 'Observed ' + path,
  });
  let round = 0;
  const provider: LLMProvider = { chat: async function* (messages) {
    expect(JSON.stringify(messages)).not.toContain('I’ve read 5');
    round++;
    if (round <= 10) yield { type: 'tool_call', id: 'r' + round, name: 'ReadFileTool', args: JSON.stringify({ path: 'input' + round + '.ts' }) };
    else yield { type: 'token', text: 'All inputs inspected.' };
    yield { type: 'done' };
  } };
  const loop = new AgentLoop(provider, registry);
  const persona = { messages: [], execute: async (query: string, onToken: (text: string) => void, options: any) => {
    for await (const token of loop.execute([{ role: 'user', content: query }], '', { ...options, maxToolIterations: 15 })) onToken(token);
  } };
  const session = new HeadlessSession({ personas: { bimax: persona as any },
    options: { llmAdapter: provider, maxToolIterations: 15 }, graphStore: {} as any });
  const events: string[] = [];
  const host = new ProtocolHost(event => {
    if (event.t !== 'event') return;
    const arg = event.args[0] as any;
    if (event.name === 'tool_call_result') events.push(arg.id);
    if (event.name === 'message' && arg.role === 'assistant') events.push(arg.segment + ':' + arg.content);
  });
  host.attach(engineEvents);
  try { await session.dispatch('Inspect the ten inputs.', { names: ['ReadFileTool'] }, undefined, 'silent-fixture'); }
  finally { host.detach(); }
  expect(events).toEqual(['r1','r2','r3','r4','r5','commentary:I’ve read 5 files so far.',
    'r6','r7','r8','r9','r10','commentary:I’ve read 5 more files (10 total).','response:All inputs inspected.']);
  expect(round).toBe(11);
});

test('worker shutdown marks interruption immediately and waits for a pending approval to unwind', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bimax-shutdown-'));
  const file = path.join(dir, 'checkpoint.json');
  const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_DESKTOP_RUN_CHECKPOINT: file });
  let ready!: () => void;
  const waiting = new Promise<void>(resolve => { ready = resolve; });
  let release!: () => void;
  const detached = new Promise<void>(resolve => { release = resolve; });
  const execute = async (_text: string, _stream: unknown, options: { signal: AbortSignal }) => {
    const run = currentRun()!;
    const checked = run.begin('BashTool', { command: 'npm test' });
    run.finish(checked, true, 0);
    run.verification('npm test', true, 1);
    const pending = run.begin('BashTool', { command: 'git diff --stat' });
    ready();
    await detached;
    expect(options.signal.aborted).toBe(true);
    run.toolNotStarted(pending);
  };
  const session = new HeadlessSession({
    personas: { bimax: { messages: [], execute } as any },
    options: { llmAdapter: {}, governor: { mode: 'default' } }, graphStore: {} as any,
  });
  try {
    const turn = session.dispatch('Run npm test. Inspect the diff.', undefined, undefined, 'shutdown');
    await Promise.race([waiting, turn.then(() => { throw new Error('Turn ended before the pending approval'); })]);
    const finished = session.shutdown();
    expect(readRunCheckpoint(file, process.cwd())).toMatchObject({ status: 'interrupted' });
    release();
    await finished;
    expect(readRunCheckpoint(file, process.cwd())).toMatchObject({
      status: 'interrupted', verification: { command: 'npm test', passes: 1 },
      steps: [{ exitCode: 0 }, { notStarted: true }],
    });
    await turn;
  } finally {
    release();
    env.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each(['provider', 'empty_response'] as const)('%s after commentary is an interruption, never a final answer', async kind => {
  const notice = kind === 'provider' ? 'Provider rate limit reached.' : 'No response was produced.';
  const persona = { messages: [], execute: async (_: string, onToken: (text: string) => void, options: any) => {
    onToken('Checking the first result.');
    options.onTextBoundary('commentary', 'Checking the first result.');
    engineEvents.emit('turn_failure', { kind });
    onToken(notice);
  } };
  const session = new HeadlessSession({ personas: { bimax: persona as any }, options: { llmAdapter: {} }, graphStore: {} as any });
  const seen: any[] = [];
  const onMessage = (m: any) => seen.push(m);
  engineEvents.on('message', onMessage);
  try { await session.dispatchAutonomous('Inspect the fixture now.'); }
  finally { engineEvents.off('message', onMessage); }
  expect(seen.filter(m => m.role === 'assistant').map(m => [m.segment, m.content])).toEqual([
    ['commentary', 'Checking the first result.'], ['interrupted', notice],
  ]);
});

test('worker milestones stay separate from the final report, private tokens and the tool count', async () => {
  const registry = new ToolRegistry();
  const inspect = jest.fn(async () => 'observed');
  registry.register({ name: 'InspectTool', description: 'Inspect a fixture', isDestructive: false,
    isConcurrencySafe: true, schema: { type: 'object', properties: {} }, execute: inspect });
  const updates: string[] = [];
  let rounds = 0;
  const provider: LLMProvider = { chat: async function* (_messages, options) {
    if (++rounds === 1) {
      expect(options.tools?.map(tool => tool.name)).toContain('ReportProgress');
      yield { type: 'thinking', text: 'private reasoning' };
      yield { type: 'tool_call', id: 'p', name: 'ReportProgress', args: '{"message":"Checking the second input."}' };
      yield { type: 'tool_call', id: 's', name: 'InspectTool', args: '{}' };
    } else yield { type: 'token', text: 'The inputs match.' };
    yield { type: 'done' };
  } };
  const loop = new AgentLoop(provider, registry);
  let answer = '';
  for await (const text of loop.execute([{ role: 'user', content: 'Compare inputs' }], '', {
    toolNames: ['InspectTool'], streamToolActivity: true, onWorkerProgress: message => updates.push(message),
  })) answer += text;
  expect(updates).toEqual(['Checking the second input.']);
  expect(answer.trim()).toBe('The inputs match.');
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(rounds).toBe(2);
});

it.each([
  ['Describe the queue in this project.',false,false],
  ['Run npm test',false,true],
  ['Update the queue in this project.',true,true],
] as const)('preserves failed diagnostics and distinguishes requested work for %s', async (prompt, edited, incomplete) => {
  const execute = async (_prompt: string, onToken: (text: string) => void) => {
    engineEvents.emit('tool_call_result', {toolName:'ReadFileTool',status:'success',input:'{}',output:'queue'} as import('../engine/events').ToolCallEntry);
    if (edited) engineEvents.emit('review_change',{file:'queue.ts'});
    engineEvents.emit('review_evidence',{command:'npm test',ok:false});
    onToken('The queue uses volatile storage.');
  };
  const session = new HeadlessSession({
    personas:{bimax:{messages:[],execute} as never},
    options:{llmAdapter:{userModel:'model',liteModel:'model'},governor:{mode:'default'}},graphStore:{} as never,
  });
  const failed = jest.fn();
  const replies: string[] = [];
  const collect = (m: {segment?:string;content:string}) => { if(m.segment==='response') replies.push(m.content); };
  engineEvents.on('turn_failure',failed);
  engineEvents.on('message',collect);
  try { await session.dispatch(prompt); }
  finally { engineEvents.off('turn_failure',failed); engineEvents.off('message',collect); }
  expect(replies.join('')).toContain('`npm test` failed.');
  expect(failed.mock.calls.length>0).toBe(incomplete);
});

test.each(['desktop', 'worker'])('standalone progress needs an action or a direct answer on %s', async surface => {
  const registry = new ToolRegistry();
  const inspect = jest.fn(async () => 'verified fixture');
  registry.register({ name: 'InspectTool', description: 'Read a fixture', isDestructive: false,
    isConcurrencySafe: true, schema: { type: 'object', properties: {} }, execute: inspect });
  const updates: string[] = [];
  const discarded: string[] = [];
  const offered: string[][] = [];
  const feedback: string[] = [];
  let round = 0;
  const loop = new AgentLoop({ async *chat(messages, options) {
    offered.push(options.tools?.map(tool => tool.name) ?? []);
    round++;
    if (round === 1) {
      yield { type: 'tool_call', id: 'update', name: 'ReportProgress', args: '{"message":"Task complete."}' };
    } else if (round === 2) {
      // Some providers repeat even when the schema is withheld.
      yield { type: 'tool_call', id: 'again', name: 'ReportProgress', args: '{"message":"Done."}' };
    } else if (round === 3) {
      feedback.push(...messages.filter(m => m.role === 'tool').map(m => String(m.content)));
      yield { type: 'tool_call', id: 'read', name: 'InspectTool', args: '{}' };
    } else yield { type: 'token', text: 'Verified the fixture.' };
    yield { type: 'done' };
  } }, registry);
  let answer = '';
  for await (const text of loop.execute([{ role: 'user', content: 'Inspect the fixture' }], '', {
    toolNames: ['InspectTool'], maxIterations: 5, streamToolActivity: true,
    ...(surface === 'worker' ? { onWorkerProgress: (message: string) => updates.push(message) }
      : { onTextBoundary: (kind: string, message?: string) => {
        if (kind === 'commentary') updates.push(message ?? '');
        else discarded.push(kind);
      } }),
  })) answer += text;
  expect(offered.map(names => names.includes('ReportProgress'))).toEqual([true, false, false, true]);
  expect(offered.every(names => names.includes('InspectTool'))).toBe(true);
  expect(feedback).toHaveLength(2);
  for (const message of feedback) expect(message).toContain('give the final answer directly');
  expect(updates).toEqual([]);
  if (surface === 'desktop') expect(discarded.slice(0, 2)).toEqual(['discard', 'discard']);
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(answer.trim()).toBe('Verified the fixture.');
});

test.each([
  ['Both fixes are applied. The tests now pass.', 'No verification result was recorded'],
  ['The edits are applied and validated. Tests not yet verified.', 'Changed `src/retry.ts`.'],
  ['I changed the retry guard.', 'No verification result was recorded'],
  ['Updated the guard. Tests were skipped.', 'Updated the guard. Tests were skipped.'],
  ['Both original tests remain, all requested coverage is preserved.', 'Preservation of test coverage was not verified.'],
  ['I preserved all requested coverage. Tests not run.', 'Preservation of test coverage was not verified.'],
] as const)('an unverified edit reconciles the final answer and future history for %s', async (draft, expected) => {
  const history: { role: string; content: string }[] = [];
  const execute = async (_: string, onToken: (token: string) => void) => {
    engineEvents.emit('review_test_report', { command: 'node --test', passes: 2 });
    engineEvents.emit('review_change', { tool: 'EditFileTool', file: 'src/retry.ts' });
    history.push({ role: 'assistant', content: draft });
    onToken(draft);
  };
  const session = new HeadlessSession({
    personas: { bimax: { messages: history, execute } as unknown as HeadlessDeps['personas'][string] },
    options: { llmAdapter: { userModel: 'model', liteModel: 'model' } }, graphStore: {} as HeadlessDeps['graphStore'],
  });
  const messages: string[] = [];
  const tokens: string[] = [];
  const onMessage = (e: {role: string; content: string}) => { if (e.role === 'assistant') messages.push(e.content); };
  const onToken = (token: string) => { tokens.push(token); };
  engineEvents.on('message', onMessage);
  engineEvents.on('stream_token', onToken);
  try {
    await session.dispatch('Fix the two failing tests in src/retry.ts. No commands or test execution.');
  } finally {
    engineEvents.off('message', onMessage);
    engineEvents.off('stream_token', onToken);
  }
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain(expected);
  expect(messages[0]).not.toMatch(/fixes are applied|tests now pass|applied and validated|coverage is preserved|preserved all requested coverage/i);
  expect(history.at(-1)?.content).toBe(messages[0]);
  expect(tokens.join('')).not.toContain('tests now pass');
});

test('an explicit editing turn cannot finish on an unsupported write claim', async () => {
  const execute = async (_: string, onToken: (token: string) => void) => {
    engineEvents.emit('review_edit_requested');
    onToken('Done. I updated both files and all tests passed.');
  };
  const session = new HeadlessSession({
    personas: { bimax: { messages: [], execute } as unknown as HeadlessDeps['personas'][string] },
    options: { llmAdapter: { userModel: 'model' } }, graphStore: {} as HeadlessDeps['graphStore'],
  });
  const answers: string[] = [];
  const onMessage = (m: MessageEntry) => { if (m.role === 'assistant') answers.push(m.content); };
  const failed = jest.fn();
  engineEvents.on('message', onMessage);
  engineEvents.on('turn_failure', failed);
  try {
    await session.dispatch('Fix both tests. Edit only tests.ts using file tools. No commands.');
  } finally {
    engineEvents.off('message', onMessage);
    engineEvents.off('turn_failure', failed);
  }
  expect(answers).toEqual([expect.stringContaining('No file change was recorded')]);
  expect(failed).toHaveBeenCalledWith({ kind: 'incomplete' });
});
