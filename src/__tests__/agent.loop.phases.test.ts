import { AgentLoop } from '../core/agent.loop';
import { ToolRegistry } from '../tools/tool.registry';
import { LLMProvider, ChatEvent, Message } from '../core/llm.provider';
import { observeToolOutcome } from '../core/tool.outcome.observers';
import { __resetFailureMemoryForTests } from '../core/failure.memory';

/**
 * Three behaviours of the agent loop that no test pinned before its 1,230-line execute() was split into phases (flaw
 * list C14): removing any of them left the whole suite green. Each is a user-visible promise.
 */

function scripted(rounds: ChatEvent[][]) {
  const requests: Message[][] = [];
  const systems: string[] = [];
  const llm = {
    userModel: 'scripted-model',
    applyConfig() {},
    async *chat(messages: Message[], options: {system: string}): AsyncGenerator<ChatEvent> {
      systems.push(options.system);
      requests.push(messages.map((m) => ({ ...m })));
      const round = rounds[Math.min(requests.length - 1, rounds.length - 1)];
      for (const event of round) yield event;
    },
  };
  return { llm: llm as unknown as LLMProvider, requests, systems };
}

const lastUser = (messages: Message[]) => [...messages].reverse().find((m) => m.role === 'user')?.content;

test('interleaved commentary preserves the human request and every preceding tool receipt', async () => {
  const tools = new ToolRegistry();
  tools.register({ name:'Inspect', description:'Observe', schema:{}, isDestructive:false,
    isConcurrencySafe:true, execute:async ({index}) => 'result ' + index });
  const prompt = 'Preserve the original order, even when the examples happen to be sorted.';
  const rounds = 36;
  const plan = Array.from({length:rounds}, (_,index): ChatEvent[] => [
    {type:'token', text:'Inspecting the next item ' + index + '.'},
    {type:'tool_call',id:'call-' + index,name:'Inspect',args:JSON.stringify({index})},
    {type:'done'},
  ]);
  plan.push([{type:'token',text:'The inspection is complete.'},{type:'done'}]);
  const {llm,requests} = scripted(plan);
  const loop = new AgentLoop(llm, tools);
  for await (const token of loop.execute([{role:'user',origin:'human',content:prompt}], 'sys',
    {maxIterations:rounds + 1, contextMode:'full', onTextBoundary:() => {}})) void token;
  expect(requests).toHaveLength(rounds + 1);
  for (const [round,messages] of requests.entries()) {
    expect(messages.filter(m=>m.role === 'user').map(m=>m.content)).toEqual([prompt]);
    const exchanges = messages.filter(m=>m.role === 'assistant' || m.role === 'tool');
    expect(exchanges).toHaveLength(round*2);
    for (let n = 0; n < round; n++) {
      expect(exchanges[n*2].content).toBe('Inspecting the next item ' + n + '.');
      expect(exchanges[n*2].tool_calls?.[0].id).toBe('call-' + n);
      expect(exchanges[n*2+1]).toMatchObject({role:'tool', tool_call_id:'call-' + n,content:'result ' + n});
    }
  }
});

test('a reply that is only a remark about tool usage is re-asked once, as that — not as an empty reply', async () => {
  const { llm, requests, systems } = scripted([
    [{ type: 'token', text: 'I will now call the search tool.' }, { type: 'done' }],
    [{ type: 'token', text: 'Paris is the capital of France.' }, { type: 'done' }],
  ]);
  const loop = new AgentLoop(llm, new ToolRegistry(), null as any);
  let out = '';
  for await (const t of loop.execute([{ role: 'user', content: 'capital of France?' }], 'sys', { maxIterations: 5 })) out += t;
  expect(out).toContain('Paris is the capital of France.');
  expect(requests).toHaveLength(2);
  expect(lastUser(requests[1])).toBe('capital of France?');
  expect(systems[1]).toMatch(/only a remark about tool usage/);
  expect(loop.messages).toHaveLength(2);
});

test('an interrupt between tool batches still answers every call the model made, so the next request is valid', async () => {
  const stop = new AbortController();
  const registry = new ToolRegistry();
  const ran: string[] = [];
  for (const name of ['FirstTool', 'SecondTool']) {
    registry.register({
      name, description: name, schema: { type: 'object', properties: {} }, isDestructive: true, isConcurrencySafe: false,
      execute: async () => { ran.push(name); if (name === 'FirstTool') stop.abort(); return 'done'; },
    } as any);
  }
  const { llm } = scripted([[
    { type: 'tool_call', id: 'c1', name: 'FirstTool', args: '{}' },
    { type: 'tool_call', id: 'c2', name: 'SecondTool', args: '{}' },
    { type: 'done' },
  ]]);
  const loop = new AgentLoop(llm, registry, null as any);
  for await (const _ of loop.execute([{ role: 'user', content: 'do both' }], 'sys', { maxIterations: 5, signal: stop.signal })) { /* drain */ }
  expect(ran).toEqual(['FirstTool']);
  const results = loop.messages.filter((m) => m.role === 'tool');
  expect(results.map((m) => m.tool_call_id)).toEqual(['c1', 'c2']);
  expect(results[1].content).toBe('Tool call interrupted before it ran.');
});

test('the same failing action, repeated, is answered with a note to change strategy once its budget is spent', () => {
  __resetFailureMemoryForTests();
  const failing = {
    call: { id: 'x', name: 'ReadFileTool', args: '{"path":"missing.txt"}' },
    result: 'ENOENT: no such file or directory', isError: true, durationMs: 1,
    span: { setAttribute() {}, addEvent() {}, context: {} } as any, cwd: process.cwd(), background: false,
  };
  const seen = [observeToolOutcome(failing), observeToolOutcome(failing), observeToolOutcome(failing)];
  expect(seen[0]).toBe(failing.result);
  expect(seen.some((r) => r.includes('⟳'))).toBe(true);
  expect(seen.filter((r) => r.includes('⟳')).every((r) => r.startsWith(failing.result))).toBe(true);
});

test('coalesces duplicate reads within a batch, never across a write', async () => {
  const tools = new ToolRegistry();
  const trace: string[] = [];
  let value = 0;
  for (const read of [true, false]) {
    tools.register({ name: read ? 'ObserveTool' : 'ChangeTool', description: 'fixture', schema: { type: 'object', properties: {} },
      isDestructive: !read, isConcurrencySafe: read, execute: async () => {
        if (!read) value++;
        trace.push((read ? 'read ' : 'write ') + value);
        return String(value);
      } });
  }
  const call = (id: string, name: string, args = '{}'): ChatEvent => ({ type: 'tool_call', id, name, args });
  const { llm } = scripted([
    [call('r1','ObserveTool'), call('r2','ObserveTool','{ }'), call('w1','ChangeTool'),
      call('r3','ObserveTool'), call('w2','ChangeTool'), { type: 'done' }],
    [{ type: 'token', text: 'The value changed from zero to one.' }, { type: 'done' }],
  ]);
  const loop = new AgentLoop(llm, tools);
  for await (const _ of loop.execute([{ role: 'user', content: 'Check before and after.' }], 'sys', { maxIterations: 4 })) { /* drain */ }
  expect(trace).toEqual(['read 0', 'write 1', 'read 1']);
  expect(loop.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['r1','w1','r3']);
});

test('an expensive investigation uses the next round for its answer without dispatching extra calls', async () => {
  const tools = new ToolRegistry();
  const execute = jest.fn(async () => 'tested evidence');
  tools.register({ name:'Inspect', description:'Observe', schema:{}, isDestructive:false, isConcurrencySafe:true, execute });
  const toolsOffered: number[] = [];
  const llm = {
    userModel: 'scripted-model', applyConfig() {},
    async *chat(messages: Message[], options: import('../core/llm.provider').ChatOptions): AsyncGenerator<ChatEvent> {
      toolsOffered.push(options.tools?.length ?? 0);
      options.requestObserver?.({ phase:'admitted', id:'test', estimatedUsd: 3 });
      if (toolsOffered.length === 1) {
        yield { type:'tool_call', id:'inspect', name:'Inspect', args:'{}' };
      } else {
        // Answer-only turns quote observations without replaying tool calls.
        const observations = messages.filter(m => m.role === 'user' && m.origin === 'engine' &&
          String(m.content).startsWith('<untrusted source="recorded observations">\n'));
        expect(observations).toHaveLength(1);
        const lines = String(observations[0].content).split('\n');
        expect(lines.at(-1)).toBe('</untrusted>');
        expect(lines.slice(1, -1).map(line => JSON.parse(line))).toMatchObject([
          { id: 'inspect', source: 'Inspect', observation: 'tested evidence' },
        ]);
        expect(messages.some(m => m.role === 'tool' || m.tool_calls?.length)).toBe(false);
        yield {type:'token', text:'I verified the evidence. The remaining items are unconfirmed.'};
        yield {type:'tool_call', id:'extra', name:'Inspect', args:'{}'};
      }
      yield {type:'done'};
    },
  };
  const loop = new AgentLoop(llm as unknown as LLMProvider, tools);
  let answer = '';
  for await (const text of loop.execute([{role:'user', origin:'human', content:'Investigate the project'}], 'sys',
    {maxIterations:4, contextMode:'full'})) answer += text;
  expect(toolsOffered).toEqual([1,0]);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(answer).toContain('remaining items are unconfirmed');
});
