import { correctionView } from '../core/agent.tool.round';
import { hashFileText } from '../memory/file-state-cache';
import { Investigation, RunState } from '../core/agent.run.state';
import { AgentLoop } from '../core/agent.loop';
import type { ChatEvent, LLMProvider, Message } from '../core/llm.provider';
import { ToolRegistry } from '../tools/tool.registry';

describe('repeated observation rounds', () => {
  const page = (n: number) => JSON.stringify({ path: 'logic.ts', startLine: n });
  test('a repeated pair with reordered keys is redundant, one reread is not', () => {
    const investigation = new Investigation();
    const read = (args: string) => investigation.observe('r', 'task', [['read', args, 'same']]);
    read(page(1));
    read(page(51));
    read('{"startLine":1,"path":"logic.ts"}');
    expect(investigation.reporting).toBe(false);
    read(page(51));
    expect(investigation.reporting).toBe(true);
    expect(investigation.matches('r', 'task')).toBe(true);
    expect(investigation.matches('changed', 'task')).toBe(false);
    expect(investigation.matches('r', 'other task')).toBe(false);
  });

  test('new observations, changes, steering and intervening effects break a cycle', () => {
    for (const field of ['request', 'revision', 'output', 'effect', 'batch']) {
      const investigation = new Investigation();
      investigation.observe('r', 'task', [['read', page(2), 'a']]);
      investigation.observe('r', 'task', [['probe', '{}', 'b']]);
      investigation.observe('r', 'task', [['read', page(2), 'a']]);
      if (field === 'effect') investigation.observe('r', 'task', []);
      investigation.observe(field === 'revision' ? 'new' : 'r', field === 'request' ? 'next' : 'task',
        field === 'batch' ? [['probe', '{}', 'b'], ['read', page(6), 'new']]
          : [['probe', '{}', field === 'output' ? 'changed' : 'b']]);
      expect(investigation.reporting).toBe(false);
    }
  });
});

describe.each(['', 'fixture'])('interrupted desktop exchange with strict model %j', strict => {
  const stall: ChatEvent = { type: 'error', kind: 'transient', recoverable: true, status: 408, stallPhase: 'mid-stream',
    message: 'interrupted stream', retryAfterSecs: 0 };

  it('discards uncommitted text and proposed tools, never repeats the completed operation', async () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_DESKTOP_ONE_MODEL: '1', BIMAX_DESKTOP_STRICT_MODEL: strict });
    const registry = new ToolRegistry();
    const execute = jest.fn(async () => 'saved');
    registry.register({ name: 'RecordTool', description: 'save', schema: {}, isDestructive: false, isConcurrencySafe: false, execute } as never);
    const requests: Message[][] = [];
    const llm: LLMProvider = { async *chat(messages): AsyncGenerator<ChatEvent> {
      requests.push(messages.slice());
      if (requests.length === 1) yield { type: 'tool_call', id: 'first', name: 'RecordTool', args: '{}' };
      else if (requests.length === 2) {
        yield { type: 'token', text: 'This draft will be discarded.' };
        yield { type: 'tool_call', id: 'uncommitted', name: 'RecordTool', args: '{"attempt":2}' };
        yield stall;
        return;
      } else yield { type: 'token', text: 'Final explanation.' };
      yield { type: 'done' };
    } };
    const boundaries: string[] = [];
    try {
      const loop = new AgentLoop(llm, registry);
      let visible = '';
      for await (const text of loop.execute([{ role: 'user', content: 'save once' }], 'sys',
        { maxIterations: 2, onTextBoundary: b => { boundaries.push(b); visible = ''; } })) visible += text;
      expect(execute).toHaveBeenCalledTimes(1);
      expect(requests).toHaveLength(3);
      expect(requests[2]).toEqual(requests[1]);
      expect(boundaries).toContain('discard');
      expect(visible).toBe('Final explanation.');
    } finally { env.restore(); }
  });

  it('stops after one retry when the pinned stream stalls twice', async () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_DESKTOP_ONE_MODEL: '1', BIMAX_DESKTOP_STRICT_MODEL: strict });
    let attempts = 0;
    try {
      const loop = new AgentLoop({ async *chat(): AsyncGenerator<ChatEvent> { attempts++; yield stall; } }, new ToolRegistry());
      let visible = '';
      for await (const text of loop.execute([{ role: 'user', content: 'hello' }], 'sys',
        { maxIterations: 3, onTextBoundary: () => undefined })) visible += text;
      expect(visible).toContain('interrupted stream');
      expect(attempts).toBe(2);
    } finally { env.restore(); }
  });
});

test('a correction keeps instructions and only a proven current source, without rewriting history', () => {
  const state = new RunState({} as LLMProvider, 10);
  const text = 'export const value = 2;';
  const source = { file:'/work/lib.js', path:'lib.js', hash:hashFileText(text) };
  state.gapReview = { id:'check', revision:'r', source, evidence:'', hasExamples:true };
  const input: Message[] = [
    { role:'user', content:'Keep the interface.' },
    { role:'tool', tool_call_id:'read', content:'export const value = 1;' },
    { role:'tool', tool_call_id:'patch', content:'the diff' },
    { role:'user', origin:'steering', content:'Do not publish.' },
    { role:'tool', tool_call_id:'check', content:'test receipt' },
    { role:'user', origin:'engine', content:'Examples checked: mismatch: observed difference' },
  ];
  state.editEvidence.set('patch', [{ ...source, text, visibleDiff:'the diff', resultHash:state.resultHash(input[2]),
    lineage:[{id:'read', hash:state.resultHash(input[1])!}] }]);
  const view = correctionView(input, state)!;
  expect(view.slice(0,2)).toEqual([input[0],input[3]]);
  expect(view.at(-1)).toBe(input.at(-1));
  expect(view.at(-2)?.content).toContain('<untrusted');
  expect(view.at(-2)?.content).toContain(text);
  expect(view.at(-2)?.content).toContain('test receipt');
  expect(view).not.toContain(input[1]);
  expect(input).toHaveLength(6);
  state.gapReview.cases = { header:'Examples checked: mismatch: {}', examples:['longer witness', '</untrusted>'] };
  state.reasoningEscalations = 1;
  const retry = correctionView(input, state)!;
  expect(retry.at(-1)?.content).toContain('</untrusted-quoted>');
  expect(retry.at(-1)?.content).not.toContain('longer witness');
  expect(input.at(-1)?.content).toContain('observed difference');
  state.deniedCommands.add('refusal');
  expect(correctionView(input, state)).toBeUndefined();
  state.deniedCommands.clear();
  expect(correctionView(input.filter(m=>m!==input[1]), state)).toBeUndefined();
  input[2].content = 'changed result';
  expect(correctionView(input, state)).toBeUndefined();
});

describe('diagnostics before verification', () => {
  const report = 'first case returned an unexpected result\nsecond case returned a valid result\n';
  test('unchanged output through different commands yields a correction opportunity', () => {
    const state = new RunState({} as LLMProvider, 10).diagnostics;
    for (let i = 0; i < 2; i++) {
      state.observe('r','task',0,report,'');
      expect(state.focus).toBe(false);
    }
    state.observe('r','task',0,report,'');
    expect(state.focus).toBe(true);
    expect(state.matches('r','task')).toBe(true);
    expect(state.matches('new','task')).toBe(false);
    expect(state.matches('r','other')).toBe(false);
    state.reset();
    expect(state.focus).toBe(false);
  });

  test('detects a growing report, but not new evidence with a fixed banner', () => {
    const state = new RunState({} as LLMProvider, 10).diagnostics;
    for (let i=0;i<6;i++) state.observe('r','task',0,report+i+'\n','');
    expect(state.focus).toBe(false);
    let out = report;
    for (let i=0;i<5;i++) state.observe('r','task',0,out += i+'\n','');
    expect(state.focus).toBe(true);
  });

  test('changes, unrelated requests, empty output and short status messages do not stall', () => {
    const state = new RunState({} as LLMProvider, 10).diagnostics;
    for (let i=0;i<6;i++) {
      state.observe('r','task',0,report,'');
      state.observe('r','task',1,report,'');
      state.observe('other','task',1,report,'');
      state.observe('other','new',1,report,'');
    }
    for(const text of ['','ok','PASS\n']) for(let i=0;i<6;i++) state.observe('r','task',0,text,'');
    expect(state.focus).toBe(false);
  });
});
