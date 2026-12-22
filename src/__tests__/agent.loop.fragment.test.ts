import * as runBudget from '../core/run.budget';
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

test.each([true, false])('a throttled continuation preserves the opening and resume instruction (reporting %s)', async reporting => {
  const budget = jest.spyOn(runBudget, 'reportDue').mockReturnValue(reporting);
  const registry = new ToolRegistry();
  registry.register({ name: 'ReadFileTool', description:'Read the fixture', schema:{}, isDestructive:false,
    isConcurrencySafe:true, execute:async (_args, context) => {
      context.reportEditEvidence({file:'fixture.ts',hash:'revision',text:'observation'});
      return 'observation';
    } });
  const limits: Array<number | undefined> = [];
  const requests: import('../core/llm.provider').Message[][] = [];
  const llm = { userModel:'test', applyConfig(){},
    async *chat(history: import('../core/llm.provider').Message[], options: {maxTokens?:number}): AsyncGenerator<ChatEvent> {
      limits.push(options.maxTokens);
      requests.push(history.slice());
      if (requests.length === 1) yield {type:'tool_call',id:'abc',name:'ReadFileTool',args:'{"path":"fixture.ts"}'};
      else if (requests.length === 2) {
        yield {type:'token',text:'The result was '};
        yield {type:'truncated'};
      } else if (requests.length === 3) {
        if (!reporting) yield {type:'token',text:'Partial abandoned continuation.'};
        yield {type:'error', kind:'transient', message:'limited', status:429, recoverable:true, retryAfterSecs:0};
      } else yield {type:'token',text:'consistent.'};
      yield {type:'done'};
    } };
  try {
    const loop = new AgentLoop(llm as unknown as LLMProvider,registry);
    let answer = '';
    for await (const text of loop.execute([{role:'user',content:'Check the result'}], 'sys',{maxIterations:5,onTextBoundary:()=>{answer='';}})) answer += text;
    expect(answer).toBe('The result was consistent.');
    expect(limits.slice(1)).toEqual(reporting ? [8192,8192,8192] : [undefined,undefined,undefined]);
    expect(requests[2].at(-2)?.content).toBe('The result was');
    expect(requests[2].at(-1)?.content).toContain('Continue from exactly');
    if (reporting) expect(requests[2].at(-1)?.content).not.toContain('re-issue');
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

test('requests carry matching memories with one retrieval and no extra model turn', async () => {
  const content = 'Archive rotation procedure. '.repeat(200) + 'Final evidence.';
  const lengths: number[] = [];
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
    {maxIterations: 2, skipRepoMap: true})) answer += text;
  expect(answer).toBe('Done.');
  expect(semanticSearch).toHaveBeenCalledTimes(1);
  expect(lengths).toHaveLength(1);
  expect(lengths[0]).toBeGreaterThan(1000);
});

test('a split trailing wire delimiter after progress discards the draft and retries without re-executing calls', async () => {
  const registry = new ToolRegistry();
  const execute = jest.fn(async () => 'collected result');
  registry.register({ name:'Inspect', description:'Observe', schema:{}, isDestructive:false, isConcurrencySafe:true, execute });
  const { llm, calls } = scripted([
    [{type:'tool_call',id:'first',name:'Inspect',args:'{}'},{type:'done'}],
    [...Array.from('Checking the next item.]<]adapter[>[', text => ({ type: 'token' as const, text })), {type:'done'}],
    [{type:'token',text:'The retried answer ends with [a reference].'}, {type:'done'}],
  ]);
  const budget = jest.spyOn(runBudget, 'reportDue').mockReturnValue(true);
  const loop = new AgentLoop(llm,registry);
  let output = '';
  try {
    for await (const part of loop.execute([{role:'user',content:'Inspect the result'}], 'sys', {
      maxIterations:4, onTextBoundary: () => { output = ''; },
    })) {
      expect(part).not.toContain(']<]');
      output += part;
    }
    expect(output).toBe('The retried answer ends with [a reference].');
    expect(calls()).toBe(3);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(loop.messages)).not.toContain('Checking the next item');
  } finally { budget.mockRestore(); }
});

test('a second malformed response terminates honestly without looping', async () => {
  const {llm, calls} = scripted([[{type:'token',text:']<]provider[>['},{type:'done'}]]);
  expect(await run(llm)).toContain('incomplete');
  expect(calls()).toBe(2);
});

test('a throttled worker still gets read tools without expanding into another generation of workers', async () => {
  const registry = new ToolRegistry();
  for (const name of ['SpawnSubagentTool', 'ReadFileTool']) {
    registry.register({name, description:'Observe', schema:{}, isDestructive:false,
      isConcurrencySafe:true, execute:async ()=>'fixture'});
  }
  const offers: string[][] = [];
  const llm: LLMProvider = {
    ...scripted([]).llm,
    async *chat(_messages, options): AsyncGenerator<ChatEvent> {
      offers.push(options?.tools?.map(t => t.name) ?? []);
      if (offers.length === 1) {
        options?.requestObserver?.({phase:'answered', status:429, id:'a'});
        yield {type:'error', kind:'transient', message:'limited', status:429, recoverable:true, retryAfterSecs:0};
      } else yield {type:'token',text:'Recovered.'};
      yield {type:'done'};
    },
  };
  const loop = new AgentLoop(llm,registry);
  for await (const _ of loop.execute([{role:'user',content:'Review this area'}], 'sys',
    {maxIterations:2, onWorkerProgress:()=>{}, contextMode:'full'})) { /* drain */ }
  expect(offers[0]).toContain('SpawnSubagentTool');
  expect(offers[1]).toContain('ReadFileTool');
  expect(offers[1]).not.toContain('SpawnSubagentTool');
});

test.each([false,true])('team workers return only the final report after a malformed tool handoff, duplicated frame %s', async repeated => {
  const { AgentPersona } = await import('../engine/personas/base.persona');
  class TeamPersona extends AgentPersona {}
  const registry = new ToolRegistry();
  const execute = jest.fn(async () => 'collected result');
  registry.register({ name:'Inspect', description:'Observe', schema:{}, isDestructive:false, isConcurrencySafe:true, execute });
  const marker = ']<]adapter[>[';
  const malformed = (repeated ? marker + marker + '<tool_call>\n' : 'Checking one more file.' + marker + '<tool_call>\n' + marker) +
    '<invoke\n[{"name":"Inspect","arguments":{}}]\n</tool_call>';
  const { llm, calls } = scripted([
    [{type:'token',text:'Starting inspection.'},{type:'tool_call',id:'first',name:'Inspect',args:'{}'},{type:'done'}],
    [...Array.from(malformed, text => ({type:'token' as const,text})),{type:'done'}],
    [{type:'token',text:'The inspection found one result.'},{type:'done'}],
  ]);
  const persona = new TeamPersona({name:'Team', roleDescription:'Inspect', allowedTools:['Inspect']}, registry, llm as import('../core/llm.adapter').LlmAdapter);
  const loop = new AgentLoop(llm, registry);
  const report = await persona['runPass'](loop, 'sys', {maxIterations:4, onWorkerProgress:jest.fn()});
  expect(report).toBe('The inspection found one result.');
  expect(calls()).toBe(3);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(loop.messages)).not.toContain(marker);
});

test('read-only synthesis lets the agent reconcile open work once after the answer', async () => {
  const { RunState } = await import('../core/agent.run.state');
  const { DiscoveryLoad } = await import('../context/report.evidence');
  const { createTodoWriteTool, clearActiveTodos, getActiveTodos } = await import('../tools/implementations/todo.tool');
  const registry = new ToolRegistry();
  registry.register(createTodoWriteTool({ approveTaskExecution: async () => undefined } as unknown as import('../core/interfaces').IGovernor));
  const seen = jest.spyOn(RunState.prototype,'hasInspectedSources','get').mockReturnValue(true);
  const budget = jest.spyOn(DiscoveryLoad.prototype,'pressure').mockReturnValue('report');
  const spawn = jest.fn(async ()=>'started');
  registry.register({ name:'SpawnSubagentTool', description:'Delegate', schema:{}, isDestructive:false,
    isConcurrencySafe:false, execute:spawn });
  const offers: string[][] = [];
  const toolOffers: boolean[] = [];
  let statusOptions: string[] = [];
  let deliveredView = '';
  const llm: LLMProvider = {
    ...scripted([]).llm,
    async *chat(_messages,options): AsyncGenerator<ChatEvent> {
      offers.push(options?.tools?.map(t=>t.name) ?? []);
      toolOffers.push(!!options?.tools?.some(t=>t.name==='TodoWriteTool'));
      if(toolOffers.length===3) {
        expect(options?.toolChoice?.function.name).toBe('TodoWriteTool');
        statusOptions = options!.tools![0].input_schema.properties.statuses.items.enum;
        deliveredView = JSON.stringify(_messages);
        yield {type:'tool_call',id:'old',name:'SpawnSubagentTool',args:'{"prompt":"stale"}'};
      }
      if(toolOffers.length!==2) yield {type:'tool_call',id:'todo'+toolOffers.length,name:'TodoWriteTool',
        args:JSON.stringify(toolOffers.length===1 ? {todos:[{content:'Read the sample',status:'in_progress'}]} : {statuses:['completed']})};
      else yield {type:'token',text:'The sample is readable.'};
      yield {type:'done'};
    },
  };
  try {
    const loop = new AgentLoop(llm,registry);
    let answer = '';
    for await (const part of loop.execute([{role:'user',content:'Explain the sample'}],'sys',{maxIterations:4})) answer+=part;
    expect(toolOffers).toEqual([true,false,true]);
    expect(spawn).not.toHaveBeenCalled();
    expect(offers[0]).toContain('SpawnSubagentTool');
    expect(offers[1]).toEqual([]);
    expect(offers[2]).toEqual(['TodoWriteTool']);
    expect(statusOptions).toEqual(['pending','completed']);
    expect(deliveredView).toContain('deliveredResponse');
    expect(deliveredView).not.toContain('in_progress');
    expect(getActiveTodos()[0].status).toBe('completed');
    expect(answer).toContain('The sample is readable.');
  } finally { seen.mockRestore(); budget.mockRestore(); clearActiveTodos(); }
});

test.each([true, false])('worker handoff waits for evidence and avoids provider churn under pressure (%s)', async throttled => {
  const { RunState } = await import('../core/agent.run.state');
  const seen = jest.spyOn(RunState.prototype,'hasInspectedSources','get').mockReturnValue(false);
  const registry = new ToolRegistry();
  registry.register({ name:'ReadFileTool', description:'Read', schema:{}, isDestructive:false,
    isConcurrencySafe:true, execute:async () => { seen.mockReturnValue(true); return 'sample observation'; } });
  const offers: string[][] = [];
  const llm: LLMProvider = {
    ...scripted([]).llm,
    async *chat(_messages,options): AsyncGenerator<ChatEvent> {
      offers.push(options?.tools?.map(t=>t.name) ?? []);
      if (throttled) options?.requestObserver?.({phase:'answered', status:429, id:'test'});
      if (offers.length===1) yield {type:'tool_call',id:'read',name:'ReadFileTool',args:'{"path":"sample.ts"}'};
      else yield {type:'token',text:'A source observation.'};
      yield {type:'done'};
    },
  };
  try {
    const loop = new AgentLoop(llm,registry);
    let result = '';
    for await (const part of loop.execute([{role:'user',content:'Review'}],'sys',
      {maxIterations:3,onWorkerProgress:()=>{},reportRequested:()=>true,workerEvidence:()=>'Partial source only'})) result += part;
    if (throttled) {
      expect(result).toContain('Partial source only');
      expect(offers).toHaveLength(1);
      return;
    }
    expect(result).toContain('A source observation.');
    expect(offers[0]).toContain('ReadFileTool');
    expect(offers[1]).toEqual([]);
  } finally { seen.mockRestore(); }
});

test('final reconciliation cannot erase, rename or silently drop pending items', async () => {
  const { reconcileTodos } = await import('../tools/implementations/todo.tool');
  const todos = [{content:'Inspect',status:'completed' as const},{content:'Observe',status:'pending' as const}];
  for (const patch of [{todos:[]}, {statuses:['completed']}, {statuses:['completed','unknown']},
    {todos:[todos[0],todos[0]]}]) expect(reconcileTodos(JSON.stringify(patch),todos)).toBeUndefined();
  expect(reconcileTodos(JSON.stringify({todos}),todos)).toBe(JSON.stringify({todos}));
  expect(reconcileTodos(JSON.stringify({statuses:['completed','pending']}),todos,true)).toBe(JSON.stringify({todos}));
  for (const payload of [{todos},{statuses:['completed','in_progress']},{statuses:['completed','completed'],todos}]) {
    expect(reconcileTodos(JSON.stringify(payload),todos,true)).toBeUndefined();
  }
  expect(todos[1].status).toBe('pending');
});

test('a status cutoff preserves open items and the answer still receives the complete observation', async () => {
  const { RunState } = await import('../core/agent.run.state');
  const { DiscoveryLoad } = await import('../context/report.evidence');
  const { createTodoWriteTool, clearActiveTodos, getActiveTodos } = await import('../tools/implementations/todo.tool');
  const registry = new ToolRegistry();
  const seen = jest.spyOn(RunState.prototype,'hasInspectedSources','get').mockReturnValue(true);
  const budget = jest.spyOn(DiscoveryLoad.prototype,'pressure').mockReturnValue('report');
  registry.register(createTodoWriteTool({approveTaskExecution:async()=>undefined} as unknown as import('../core/interfaces').IGovernor));
  const requests: string[] = [];
  const limits: Array<number|undefined> = [];
  const llm: LLMProvider = {
    ...scripted([]).llm,
    async *chat(messages,opts): AsyncGenerator<ChatEvent> {
      requests.push(JSON.stringify(messages));
      limits.push(opts?.maxTokens);
      if (requests.length===1) yield {type:'tool_call',id:'t',name:'TodoWriteTool',
        args:JSON.stringify({todos:[{content:'Review dependency',status:'in_progress'}]})};
      else if(requests.length===3) yield {type:'truncated'};
      else yield {type:'token',text:'The remaining dependency could not be verified.'};
      yield {type:'done'};
    },
  };
  try {
    const loop = new AgentLoop(llm, registry);
    const sample = 'x'.repeat(18000);
    const history = [{role:'user',content:'Review'},{role:'assistant',tool_calls:[
      {id:'a',type:'function',function:{name:'ReadFileTool',arguments:'{"path":"service.ts"}'}}]},
      {role:'tool',tool_call_id:'a',content:sample}] satisfies import('../core/llm.provider').Message[];
    for await (const _ of loop.execute(history,'sys',{maxIterations:4})) { /* drain */ }
    expect(requests).toHaveLength(3);
    expect(requests[2]).toContain('currentChecklist');
    expect(requests[2]).toContain('The remaining dependency could not be verified.');
    expect(requests[2]).not.toContain(sample);
    expect(requests[1]).toContain(sample);
    expect(limits[2]).toBeLessThan(limits[1]!);
    expect(loop.messages.at(-1)?.content).toContain('The remaining dependency could not be verified.');
    expect(getActiveTodos()[0].status).toBe('in_progress');
  } finally { seen.mockRestore(); budget.mockRestore(); clearActiveTodos(); }
});

test('a scoped worker that hits the output limit while reporting hands back evidence without escalating',async()=>{
  const { RunState } = await import('../core/agent.run.state');
  const seen = jest.spyOn(RunState.prototype,'hasInspectedSources','get').mockReturnValue(false);
  const registry = new ToolRegistry();
  registry.register({ name:'ReadFileTool',description:'Read',schema:{},isDestructive:false,isConcurrencySafe:true,
    execute:async()=>{seen.mockReturnValue(true);return 'observed';}});
  const {llm,calls}=scripted([
    [{type:'tool_call',id:'a',name:'ReadFileTool',args:'{"path":"fixture.ts"}'},{type:'done'}],
    [{type:'truncated'},{type:'done'}],
    [{type:'token',text:'Redundant retry.'},{type:'done'}],
  ]);
  try {
    let report='';
    for await (const t of new AgentLoop(llm,registry).execute([{role:'user',content:'Inspect'}],'sys',
      {maxIterations:4,onWorkerProgress:()=>{},reportRequested:()=>true,workerEvidence:()=>'Partial, observed'})) report+=t;
    expect(report).toBe('Partial, observed');
    expect(calls()).toBe(2);
  } finally {seen.mockRestore();}
});

test('an answer with a real handoff reserves the longer reply up front, without raising the ceiling', async () => {
  const { RunState } = await import('../core/agent.run.state');
  const { DiscoveryLoad } = await import('../context/report.evidence');
  const seen = jest.spyOn(RunState.prototype,'hasInspectedSources','get').mockReturnValue(true);
  const budget = jest.spyOn(DiscoveryLoad.prototype,'pressure').mockReturnValue('report');
  const registry = new ToolRegistry();
  registry.register({name:'SpawnSubagentTool', description:'Worker', schema:{}, isDestructive:false, isConcurrencySafe:false,
    execute:async (_args,ctx) => {
      // The active queue no longer includes a settled worker.
      ctx.onWorkerLaunch({status:'done',started:false,scope:'finding',result:'Observed value'});
      return 'started';
    }});
  const requests: Array<{limit?:number; input:string}> = [];
  const llm: LLMProvider = {...scripted([]).llm,async *chat(messages,options): AsyncGenerator<ChatEvent> {
    requests.push({limit:options.maxTokens,input:JSON.stringify(messages)});
    if (requests.length===1) yield {type:'tool_call',id:'launch',name:'SpawnSubagentTool',args:'{}'};
    else yield {type:'token',text:'The observation is consistent.'};
    yield {type:'done'};
  }};
  try {
    for await (const _ of new AgentLoop(llm,registry).execute([{role:'user',content:'Compare the modules'}],'sys',{maxIterations:3})) { /* drain */ }
    expect(requests).toHaveLength(2);
    expect(requests[1].limit).toEqual(16384);
    expect(requests[1].input).toContain('Observed value');
  } finally {seen.mockRestore();budget.mockRestore();}
});

test('a complete assignment in a length-limited turn stays registered, malformed JSON never starts', async () => {
  const registry = new ToolRegistry();
  const started: {args:unknown; tracked:boolean}[] = [];
  registry.register({name:'SpawnSubagentTool',description:'Worker',schema:{},isDestructive:false,isConcurrencySafe:false,
    execute:async (_args,ctx) => {
      started.push({args:_args,tracked:typeof ctx.onWorkerLaunch === 'function'});
      ctx.onWorkerLaunch?.({status:'done',scope:'entry',result:'Observed in the child'});
      return 'started';
    }});
  const {llm} = scripted([
    [{type:'tool_call',id:'a',name:'SpawnSubagentTool',args:'{"prompt":"check"}',truncated:true},
     {type:'tool_call',id:'b',name:'SpawnSubagentTool',args:'{"prompt":"unfin',truncated:true},
     {type:'truncated'},{type:'done'}],
    [{type:'token',text:'The inspection has ended.'},{type:'done'}],
  ]);
  const loop = new AgentLoop(llm,registry);
  for await (const part of loop.execute([{role:'user',content:'Review'}],'sys',{maxIterations:3})) { expect(typeof part).toBe('string'); }
  expect(started).toEqual([{args:{prompt:'check'},tracked:true}]);
});

test.each([false,true])('a multi-round worker gets synthesis space when the deadline allows it (due %s)', async due => {
  const { RunState } = await import('../core/agent.run.state');
  const seen = jest.spyOn(RunState.prototype,'hasInspectedSources','get').mockReturnValue(true);
  const deadline = jest.spyOn(runBudget,'reportDue').mockReturnValue(false);
  const registry = new ToolRegistry();
  let reads = 0;
  registry.register({name:'ReadFileTool',description:'Read',schema:{},isDestructive:false,isConcurrencySafe:true,
    execute:async()=>{if (++reads===2) deadline.mockReturnValue(due);return 'source';}});
  const limits: Array<number|undefined> = [];
  const llm: LLMProvider = {...scripted([]).llm,async *chat(_messages,options): AsyncGenerator<ChatEvent> {
    limits.push(options.maxTokens);
    if (limits.length<3) yield {type:'tool_call',id:String(limits.length),name:'ReadFileTool',args:JSON.stringify({path:limits.length+'.ts'})};
    else yield {type:'token',text:'Two files inspected.'};
    yield {type:'done'};
  }};
  try {
    let report='';
    for await (const part of new AgentLoop(llm,registry).execute([{role:'user',content:'Compare implementations'}],'sys',
      {maxIterations:4,onWorkerProgress:()=>{},reportRequested:()=>reads>=2,workerEvidence:()=>'Partial'})) report+=part;
    expect(report).toBe('Two files inspected.');
    expect(limits).toEqual([undefined,undefined,due?undefined:8192]);
  } finally {seen.mockRestore();deadline.mockRestore();}
});

test('a report containing progress and an encoded action is discarded, never executed or saved as final', async () => {
  const registry = new ToolRegistry();
  const execute = jest.fn(async () => 'prior evidence');
  registry.register({name:'ReadFileTool',description:'Read',schema:{},execute,isDestructive:false,isConcurrencySafe:true});
  const due = jest.spyOn(runBudget,'reportDue').mockReturnValue(true);
  const {llm,calls}=scripted([
    [{type:'tool_call',name:'ReadFileTool',id:'one',args:'{"path":"index.ts"}'},{type:'done'}],
    [{type:'token',text:'I will investigate the other files.]<]wire[>['},
      {type:'token',text:'<tool_call>{"name":"ReadFileTool"}</tool_call>'},{type:'done'}],
    [{type:'token',text:'The source has one exported function.'},{type:'done'}],
  ]);
  try {
    let text='';
    const loop=new AgentLoop(llm,registry);
    for await (const part of loop.execute([{role:'user',content:'Describe the exports.'}],'base',
      {maxIterations:5,onTextBoundary:()=>{text='';}})) text+=part;
    expect(text).toBe('The source has one exported function.');
    expect(JSON.stringify(loop.messages)).not.toContain('I will investigate');
    expect(calls()).toBe(3);
    expect(execute).toHaveBeenCalledTimes(1);
  } finally { due.mockRestore(); }
});

test.each(['corrected','malformed','cancel'] as const)('report status transaction after an invalid response (%s)',async mode=>{
  const {RunState}=await import('../core/agent.run.state');
  const {DiscoveryLoad}=await import('../context/report.evidence');
  const {clearActiveTodos,createTodoWriteTool,getActiveTodos}=await import('../tools/implementations/todo.tool');
  clearActiveTodos();
  const registry=new ToolRegistry();
  registry.register(createTodoWriteTool({approveTaskExecution:async()=>undefined} as unknown as import('../core/interfaces').IGovernor));
  const seen=jest.spyOn(RunState.prototype,'hasInspectedSources','get').mockReturnValue(true);
  const budget=jest.spyOn(DiscoveryLoad.prototype,'pressure').mockReturnValue('report');
  const controller=new AbortController();
  const items=Array.from({length:7},(_,i)=>({content:'Review section '+i,status:'pending'}));
  const calls:string[][]=[];
  const prompts:string[]=[];
  const llm:LLMProvider={...scripted([]).llm,async *chat(_messages,opts): AsyncGenerator<ChatEvent>{
    calls.push(opts?.tools?.map(t=>t.name)??[]);
    prompts.push(opts?.system??'');
    if(calls.length===2) yield {type:'token',text:'The first six sections are supported. The last is unverified.'};
    else {
      const args=calls.length===1?{todos:items}:calls.length===4 && mode==='corrected'
        ?{statuses:[...Array(6).fill('completed'),'pending']}:{statuses:['completed']};
      yield {type:'tool_call',id:'item'+calls.length,name:'TodoWriteTool',args:JSON.stringify(args)};
      if(calls.length===3 && mode==='cancel') controller.abort();
    }
    yield {type:'done'};
  }};
  try {
    const loop=new AgentLoop(llm,registry);
    let out='';
    for await (const part of loop.execute([{role:'user',content:'Review each section.'}],'base',
      {maxIterations:6,signal:controller.signal,progressInstructions:'work-only-progress'})) out+=part;
    expect(calls).toHaveLength(mode==='cancel'?3:4);
    expect(calls.slice(1)).toEqual(mode==='cancel'?[[],['TodoWriteTool']]:[[],['TodoWriteTool'],['TodoWriteTool']]);
    expect(getActiveTodos().map(i=>i.content)).toEqual(items.map(i=>i.content));
    expect(getActiveTodos().filter(i=>i.status==='completed')).toHaveLength(mode==='corrected'?6:0);
    expect(out).toBe('The first six sections are supported. The last is unverified.');
    expect(prompts[0]).toContain('work-only-progress');
    expect(prompts.slice(1).join('')).not.toContain('work-only-progress');
    expect(loop.messages.at(-1)?.content).toBe(out);
  }finally{clearActiveTodos();seen.mockRestore();budget.mockRestore();}
});

test('a large solo synthesis reserves unused capacity without evicting any evidence',async()=>{
  const {RunState}=await import('../core/agent.run.state');
  const seen=jest.spyOn(RunState.prototype,'hasInspectedSources','get').mockReturnValue(true);
  const due=jest.spyOn(runBudget,'reportDue').mockReturnValue(true);
  const registry=new ToolRegistry();
  registry.register({name:'ReadFileTool',description:'Read',schema:{},isDestructive:false,isConcurrencySafe:true,
    execute:async()=> 'details '.repeat(5000)+'final source line'});
  const limits:(number|undefined)[]=[];
  let evidence='';
  const llm:LLMProvider={...scripted([]).llm,async *chat(history,opts):AsyncGenerator<ChatEvent>{
    limits.push(opts?.maxTokens);
    if(limits.length===1) for(const id of ['alpha','beta','gamma','delta']) {
      yield {type:'tool_call',id,name:'ReadFileTool',args:JSON.stringify({path:id+'.ts'})};
    } else {evidence=JSON.stringify(history);yield {type:'token',text:'The sources agree.'};}
    yield {type:'done'};
  }};
  try {
    for await(const _ of new AgentLoop(llm,registry,undefined,128000).execute([{role:'user',content:'Compare files'}],'sys',{maxIterations:4})) void _;
    expect(evidence.match(/final source line/g)).toHaveLength(4);
    expect(limits).toEqual([undefined,16384]);
  }finally{seen.mockRestore();due.mockRestore();}
});

test('a cutoff before a large final answer reserves spare space on the first tool-free attempt', async () => {
  const { RunState } = await import('../core/agent.run.state');
  const seen = jest.spyOn(RunState.prototype, 'hasInspectedSources', 'get').mockReturnValue(true);
  const limits: (number|undefined)[] = [];
  const due = jest.spyOn(runBudget,'reportDue').mockImplementation(() => limits.length >= 2);
  const registry = new ToolRegistry();
  registry.register({name:'ReadFileTool',description:'Read',schema:{},isDestructive:false,isConcurrencySafe:true,
    execute:async()=> 'details '.repeat(5000)+'retained end'});
  const llm:LLMProvider={...scripted([]).llm,async *chat(history,opts):AsyncGenerator<ChatEvent>{
    limits.push(opts?.maxTokens);
    if(limits.length===1) {
      for(const id of ['alpha','beta','gamma','delta'])
        yield {type:'tool_call',id,name:'ReadFileTool',args:JSON.stringify({path:id+'.ts'})};
    } else if (limits.length===2) {
      yield {type:'thinking',text:'incomplete'};
      yield {type:'truncated'};
    } else {
      expect(opts?.tools ?? []).toHaveLength(0);
      expect(JSON.stringify(history).match(/retained end/g)).toHaveLength(4);
      yield {type:'token',text:'The four sources agree.'};
    }
    yield {type:'done'};
  }};
  try {
    for await(const _ of new AgentLoop(llm,registry,undefined,128000).execute([{role:'user',content:'Compare files'}],'sys',{maxIterations:4})) void _;
    expect(limits).toEqual([undefined,undefined,16384]);
  } finally {seen.mockRestore();due.mockRestore();}
});

test('a pre-answer outcome attempt cannot consume the post-answer checklist update', async () => {
  const {RunState} = await import('../core/agent.run.state');
  const {DiscoveryLoad} = await import('../context/report.evidence');
  const {OutcomeManager, __setOutcomeManager} = await import('../outcome/outcome.manager');
  __setOutcomeManager(new OutcomeManager());
  const {createTodoWriteTool, clearActiveTodos, getActiveTodos} = await import('../tools/implementations/todo.tool');
  const registry = new ToolRegistry();
  registry.register(createTodoWriteTool({approveTaskExecution:async()=>undefined} as unknown as import('../core/interfaces').IGovernor));
  const seen = jest.spyOn(RunState.prototype,'hasInspectedSources','get').mockReturnValue(true);
  const pressure = jest.spyOn(DiscoveryLoad.prototype,'pressure').mockReturnValue('report');
  const active = jest.spyOn(OutcomeManager.prototype,'wasTouchedThisTurn').mockReturnValue(true);
  const pending = jest.spyOn(OutcomeManager.prototype,'continuationPrompt').mockReturnValue('Formal outcome remains unresolved.');
  const offers:string[][]=[];
  const llm:LLMProvider={...scripted([]).llm,async *chat(messages,opts):AsyncGenerator<ChatEvent>{
    offers.push(opts?.tools?.map(t=>t.name) ?? []);
    if(offers.length===1) yield {type:'tool_call',id:'create',name:'TodoWriteTool',
      args:JSON.stringify({todos:[{content:'Present the report',status:'pending'}]})};
    else if(offers.length===2) yield {type:'tool_call',id:'wrong',name:'ReadFileTool',args:'{}'};
    else if(offers.length===3) yield {type:'token',text:'Here are the observations. Formal outcome remains unresolved.'};
    else {
      expect(JSON.stringify(messages)).toContain('deliveredResponse');
      yield {type:'tool_call',id:'update',name:'TodoWriteTool',args:JSON.stringify({statuses:['completed']})};
    }
    yield {type:'done'};
  }};
  try {
    for await(const _ of new AgentLoop(llm,registry).execute([{role:'user',content:'Present a report'}],'sys',{maxIterations:6})) void _;
    expect(offers.slice(1)).toEqual([['TodoWriteTool'],[],['TodoWriteTool']]);
    expect(getActiveTodos()[0]?.status).toBe('completed');
    expect(pending).toHaveBeenCalled();
  } finally {seen.mockRestore();pressure.mockRestore();active.mockRestore();pending.mockRestore();clearActiveTodos();__setOutcomeManager(null);}
});

test('a budget forecast and a failed answer attempt do not consume the final status transaction',async()=>{
  const {RunState}=await import('../core/agent.run.state');
  const {clearActiveTodos,createTodoWriteTool,getActiveTodos}=await import('../tools/implementations/todo.tool');
  clearActiveTodos();
  const registry=new ToolRegistry();
  registry.register(createTodoWriteTool({approveTaskExecution:async()=>undefined} as unknown as import('../core/interfaces').IGovernor));
  const seen=jest.spyOn(RunState.prototype,'hasInspectedSources','get').mockReturnValue(true);
  const due=jest.spyOn(runBudget,'reportDue').mockReturnValue(true);
  const entries:string[][]=[];
  const llm:LLMProvider={...scripted([]).llm,async *chat(messages,opts):AsyncGenerator<ChatEvent>{
    entries.push(opts?.tools?.map(t=>t.name)??[]);
    if(entries.length===1) yield {type:'tool_call',id:'todo',name:'TodoWriteTool',
      args:JSON.stringify({todos:[{content:'Deliver the assessment',status:'in_progress'},{content:'Inspect service',status:'pending'}]})};
    else if(entries.length===2) {
      yield {type:'error',kind:'transient',message:'throttled',recoverable:true,status:429,retryAfterSecs:0};
      return;
    } else if(entries.length===3) yield {type:'token',text:'Assessment delivered. The service was unavailable.'};
    else {
      expect(JSON.stringify(messages)).toContain('Assessment delivered');
      yield {type:'token',text:'{"statuses":["completed","pending"]}'};
    }
    yield {type:'done'};
  }};
  try {
    const loop=new AgentLoop(llm,registry);
    let out='';
    for await (const part of loop.execute([{role:'user',content:'Review this project'}],'sys',{maxIterations:8})) out+=part;
    expect(entries.slice(1)).toEqual([[],[],['TodoWriteTool']]);
    expect(getActiveTodos().map(t=>t.status)).toEqual(['completed','pending']);
    expect(out).toBe('Assessment delivered. The service was unavailable.');
    expect(loop.messages.at(-1)?.content).toBe(out);
  } finally {due.mockRestore();seen.mockRestore();clearActiveTodos();}
});

test('reserve the last available discovery round for an answer using the read and current receipt', async () => {
  const { RunState } = await import('../core/agent.run.state');
  const seen = jest.spyOn(RunState.prototype, 'hasInspectedSources', 'get').mockReturnValue(true);
  const registry = new ToolRegistry();
  registry.register({name:'ReadFileTool',description:'Read',schema:{},isDestructive:false,isConcurrencySafe:true,
    execute:async () => 'export const tax = 3;'});
  const requests:{tools:number,body:string}[] = [];
  const llm:LLMProvider = {...scripted([]).llm, async *chat(messages, opts):AsyncGenerator<ChatEvent> {
    const tools=opts?.tools?.length ?? 0;
    requests.push({tools,body:JSON.stringify(messages)});
    if (tools) yield {type:'tool_call',id:'read'+requests.length,name:'ReadFileTool',args:JSON.stringify({path:'tax.ts'})};
    else yield {type:'token',text:'The observed rate is 3.'};
    yield {type:'done'};
  }};
  try {
    const loop=new AgentLoop(llm,registry);
    let text='';
    for await (const t of loop.execute([{role:'user',content:'Explain the rate.'}], 'system',
      {maxIterations:2, verificationSnapshot:()=> 'captured result'})) text+=t;
    expect(text).toBe('The observed rate is 3.');
    expect(requests.map(r => r.tools)).toEqual([1,0]);
    expect(requests[1].body).toContain('tax = 3');
    expect(requests[1].body).toContain('captured result');
    expect(loop.messages.at(-1)?.content).toBe(text);
  } finally {seen.mockRestore();}
});

describe('a final report after inspection', () => {
  test.each([true, false])('a bare promise is discarded and corrected once (answer delivered = %s)', async complete => {
    const registry = new ToolRegistry();
    const execute = jest.fn(async () => 'export const retryLimit = 4;');
    registry.register({name:'ReadFileTool', description:'Read', schema:{}, execute, isDestructive:false, isConcurrencySafe:true});
    const due = jest.spyOn(runBudget, 'reportDue').mockReturnValue(true);
    const promise = 'I’ll investigate the other files now.';
    const answer = 'The retry limit in index.ts is 4.';
    const {llm, calls} = scripted([
      [{type:'tool_call', name:'ReadFileTool', id:'inspect', args:'{"path":"index.ts"}'}, {type:'done'}],
      [{type:'token', text:promise}, {type:'done'}],
      [{type:'token', text:complete ? answer : 'Let me review the implementation.'}, {type:'done'}],
    ]);
    try {
      const loop = new AgentLoop(llm, registry);
      let visible = '';
      const boundary = jest.fn(() => { visible = ''; });
      for await (const part of loop.execute([{role:'user', content:'Read index.ts and report the retry limit.'}], 'base',
        {maxIterations:6, onTextBoundary:boundary})) visible += part;
      expect(calls()).toBe(3);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(loop.messages)).not.toContain('investigate the other files');
      if (complete) {
        expect(visible).toBe(answer);
        expect(loop.messages.at(-1)?.content).toBe(answer);
      } else {
        expect(visible).toMatch(/answer is incomplete/);
        expect(JSON.stringify(loop.messages)).not.toContain('Let me review');
      }
    } finally { due.mockRestore(); }
  });

  test('keeps genuine answers, blockers, questions, and progress followed by a result', async () => {
    const {onlyWorkPromise} = await import('../core/response.sanitizer');
    for (const answer of [
      'I will check after you approve the command.',
      'I’ll review the file. The problem was a missing guard.',
      'I’ll inspect that if you grant access.',
      'I’ll review this next.\nThe first check found two failures.',
      'Let me check whether you mean the API or the renderer?',
      'The guard is in src/index.ts.',
      '“I will inspect the project.”',
    ]) expect(onlyWorkPromise(answer)).toBe(false);
  });
});
