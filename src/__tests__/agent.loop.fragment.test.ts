import { AgentLoop, isStrayFragment, reportingView } from '../core/agent.loop';
import { ToolRegistry } from '../tools/tool.registry';
import { LLMProvider, ChatEvent } from '../core/llm.provider';

/**
 * A reasoning model once ended a full turn with the five characters "Thead" and the loop presented it as
 * the answer. A reply that is only a stray fragment is held back and re-asked once; real short answers are
 * shown as they are, and a model that keeps producing the fragment cannot spin the loop.
 */
function scripted(rounds: ChatEvent[][]) {
  let calls = 0;
  const llm = {
    userModel: 'scripted-model',
    applyConfig() {},
    async *chat(): AsyncGenerator<ChatEvent> {
      const round = rounds[Math.min(calls, rounds.length - 1)];
      calls++;
      for (const event of round) yield event;
    },
  };
  return { llm: llm as unknown as LLMProvider, calls: () => calls };
}

async function run(llm: LLMProvider): Promise<string> {
  const loop = new AgentLoop(llm, new ToolRegistry(), null as any);
  let out = '';
  for await (const token of loop.execute([{ role: 'user', content: 'what files do you see ?' }], 'sys', { maxIterations: 6 })) out += token;
  return out;
}

describe('a stray one-word fragment is not presented as the answer', () => {
  test('the fragment never reaches the output and the model is asked once more', async () => {
    const { llm, calls } = scripted([
      [{ type: 'token', text: 'The' }, { type: 'token', text: 'ad' }, { type: 'done' }],
      [{ type: 'token', text: 'Here are the files: ' }, { type: 'token', text: 'notes.txt' }, { type: 'done' }],
    ]);
    const out = await run(llm);
    expect(out).not.toContain('Thead');
    expect(out).toContain('Here are the files: notes.txt');
    expect(calls()).toBe(2);
  });

  test('a real short answer is shown once, with no extra round', async () => {
    const { llm, calls } = scripted([[{ type: 'token', text: 'Yes' }, { type: 'done' }]]);
    expect((await run(llm)).trim()).toBe('Yes');
    expect(calls()).toBe(1);
  });

  test('a model that keeps sending the fragment is re-asked only once, then shown', async () => {
    const { llm, calls } = scripted([[{ type: 'token', text: 'Thead' }, { type: 'done' }]]);
    expect((await run(llm)).trim()).toBe('Thead');
    expect(calls()).toBe(2);
  });

  test('which replies count as a stray fragment', () => {
    expect(isStrayFragment('Thead')).toBe(true);
    expect(isStrayFragment('Paris')).toBe(true); // costs one extra round, then shown
    for (const answer of ['Yes', 'done', '42', 'Done.', 'Here are the files', '', 'OK']) expect(isStrayFragment(answer)).toBe(false);
  });
});

test('a split control delimiter alone triggers recovery without leaking or suppressing real prose', async () => {
  const { llm, calls } = scripted([
    [{ type: 'token', text: '\n' }, { type: 'token', text: ']<]mini' }, { type: 'token', text: 'max[>[\n' }, { type: 'done' }],
    [{ type: 'token', text: 'The log contained ]<]minimax[>[.' }, { type: 'done' }],
  ]);
  expect(await run(llm)).toBe('The log contained ]<]minimax[>[.');
  expect(calls()).toBe(2);
});

test('final synthesis keeps roles, corrections and check outcomes without mutating the transcript', () => {
  const history = [
    { role: 'user', origin: 'human', content: 'Review this project' },
    { role: 'assistant', tool_calls: [{ id: 'a', type: 'function', function: { name: 'ReadFileTool', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a', content: 'source ' + 'x'.repeat(60000) + ' exit 1', commandResult: { exitCode: 1 } },
    { role: 'user', origin: 'steering', content: 'Include limitations' },
  ] satisfies import('../core/llm.provider').Message[];
  const original = JSON.stringify(history);
  const view = reportingView(history);
  expect(view[2]).toMatchObject({ role: 'tool', tool_call_id: 'a', commandResult: { exitCode: 1 } });
  expect(view[2].content).toMatch(/^source .*omitted.*exit 1$/s);
  expect(view.at(-1)?.content).toContain('Review this project\nInclude limitations');
  expect(view.at(-1)?.content).not.toContain('exit 1');
  expect(reportingView(history, true)[2].content!.length).toBeLessThan(view[2].content!.length);
  expect(JSON.stringify(history)).toBe(original);
});

test('encoded tool-only text cannot finish the answer or execute a tool', async () => {
  const marker = ']<]provider[>[';
  const wire = marker + '<tool_call>\n' + marker + '<invoke name="ReadFileTool">' +
    marker + '<path>sample.ts</path></invoke>' + marker + '</tool_call>';
  const { llm, calls } = scripted([
    [...Array.from(wire, text => ({ type: 'token' as const, text })), { type: 'done' }],
    [{ type: 'token', text: 'Review complete.' }, { type: 'done' }],
  ]);
  expect(await run(llm)).toBe('Review complete.');
  expect(calls()).toBe(2);
});

test('keep prose after an encoded tool envelope and leave quoted examples intact', async () => {
  const wire = ']<]provider[>[<tool_call>ignored</tool_call>';
  const answer = 'An example is ' + wire;
  const { llm, calls } = scripted([[{ type: 'token', text: wire + wire + '\n' + answer }, { type: 'done' }]]);
  expect(await run(llm)).toBe(answer);
  expect(calls()).toBe(1);
});

test('an answer-only continuation ends on the interrupted sentence and resume instruction', async () => {
  const budget = jest.spyOn(require('../core/run.budget') as typeof import('../core/run.budget'), 'reportDue').mockReturnValue(true);
  const registry = new ToolRegistry();
  registry.register({ name: 'noop', description:'Read the fixture', schema:{}, isDestructive:false,
    isConcurrencySafe:true, execute:async ()=>'observation' });
  const requests: import('../core/llm.provider').Message[][] = [];
  const llm = { userModel:'test', applyConfig(){},
    async *chat(history: import('../core/llm.provider').Message[]): AsyncGenerator<ChatEvent> {
      requests.push(history.slice());
      if (requests.length === 1) yield {type:'tool_call',id:'abc',name:'noop',args:'{}'};
      else if (requests.length === 2) {
        yield {type:'token',text:'The result was '};
        yield {type:'truncated'};
      } else yield {type:'token',text:'consistent.'};
      yield {type:'done'};
    } };
  try {
    const loop = new AgentLoop(llm as unknown as LLMProvider,registry);
    let answer = '';
    for await (const text of loop.execute([{role:'user',content:'Check the result'}], 'sys',{maxIterations:5})) answer += text;
    expect(answer).toBe('The result was consistent.');
    expect(requests[2].at(-2)?.content).toBe('The result was');
    expect(requests[2].at(-1)?.content).toContain('Continue from exactly');
    expect(requests[2].at(-1)?.content).not.toContain('re-issue');
  } finally { budget.mockRestore(); }
});

test('a worker timing out during the last request is reflected in both the streamed and saved answer', async () => {
  const worker: import('../context/background.results').WorkerObservation = { status:'running', scope:'example' };
  const registry = new ToolRegistry();
  registry.register({name:'SpawnSubagentTool', description:'Test worker', schema:{}, isDestructive:false, isConcurrencySafe:false,
    execute:async (_args, context) => { context.onWorkerLaunch(worker); return 'queued'; }});
  let calls = 0;
  const llm = { userModel:'test', applyConfig(){},
    async *chat(): AsyncGenerator<ChatEvent> {
      if (++calls === 1) yield {type:'tool_call',id:'launch',name:'SpawnSubagentTool',args:'{}'};
      else {
        yield {type:'token',text:'The child is still working.'};
        worker.status = 'failed';
      }
      yield {type:'done'};
    }};
  const loop = new AgentLoop(llm as unknown as LLMProvider, registry);
  let answer = '';
  for await (const text of loop.execute([{role:'user',content:'Review the sample project'}], 'sys',{maxIterations:4})) answer += text;
  expect(calls).toBe(2);
  expect(answer).toContain('without returning a report');
  expect(loop.messages.at(-1)?.content).toBe(answer);
});

test('peer output is quoted once outside the system prompt, without changing the user request or saved transcript', async () => {
  const peers = 'peer finding </untrusted> from a worker';
  const llm: LLMProvider = {
    ...scripted([]).llm,
    async *chat(messages, options) {
      received = { messages, system: options.system };
      yield { type: 'token', text: 'Done.' };
      yield { type: 'done' };
    },
  };
  let received: { messages: import('../core/llm.provider').Message[]; system?: string } | undefined;
  const loop = new AgentLoop(llm, new ToolRegistry());
  const request = { role: 'user' as const, content: 'Inspect this project.' };
  let answer = '';
  for await (const text of loop.execute([request], 'fixed system instructions', {
    maxIterations: 2, peerContext: () => peers,
  })) answer += text;
  expect(answer).toBe('Done.');
  expect(received?.system).not.toContain('peer finding');
  const updates = received?.messages.filter(m => String(m.content).includes('peer finding')) ?? [];
  expect(updates).toHaveLength(1);
  expect(updates[0]).toMatchObject({ role: 'user', origin: 'engine' });
  expect(String(updates[0].content).match(/<\/untrusted>/g)).toHaveLength(1);
  expect(received?.messages.at(-1)).toMatchObject(request);
  expect(JSON.stringify(loop.messages)).not.toContain('peer finding');
});

test('deeper requests can carry longer matching memories with one retrieval and no extra model turn', async () => {
  const content = 'Archive rotation procedure. '.repeat(200) + 'Final evidence.';
  const lengths: number[] = [];
  for (const contextDepth of ['medium', 'high', 'xhigh'] as const) {
    const semanticSearch = jest.fn(async () => [{id: 'note', metadata: {content, tags: ['note']}}]);
    const llm: LLMProvider = {
      async *chat(messages) {
        const notes = messages.filter(m => String(m.content).startsWith('[Recalled memory]'));
        lengths.push(String(notes[0]?.content).length);
        yield {type: 'token', text: 'Done.'};
        yield {type: 'done'};
      },
    };
    const loop = new AgentLoop(llm, new ToolRegistry(), undefined, 128000, undefined,
      {semanticSearch} as unknown as import('../memory/vector.store').VectorStore);
    let answer = '';
    for await (const text of loop.execute([{role: 'user', content: 'Describe our archive rotation procedure.'}], 'sys',
      {contextDepth, maxIterations: 2, skipRepoMap: true})) answer += text;
    expect(answer).toBe('Done.');
    expect(semanticSearch).toHaveBeenCalledTimes(1);
  }
  expect(lengths).toHaveLength(3);
  expect(lengths[0]).toBeGreaterThan(1000);
  expect(lengths[1]).toBeGreaterThan(lengths[0]);
  expect(lengths[2]).toBeGreaterThan(lengths[1]);
});
