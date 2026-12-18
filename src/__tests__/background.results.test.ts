import { retainRecentHistory } from '../context/history';
import { BackgroundResults } from '../context/background.results';
import { ContextManager } from '../memory/context.manager';
import { __resetTaskRegistryForTests } from '../core/task.registry';
import type { Message } from '../core/llm.provider';

test('only the original shell launch projects the settled failure, even on a zero-exit pipe', () => {
  const registry = __resetTaskRegistryForTests();
  const task = registry.create({kind:'shell', title:'check', command:'npm test | tail'});
  registry.transition(task.id, 'starting');
  registry.transition(task.id, 'running');
  const raw = JSON.stringify({ taskId: task.id, state: 'running' });
  const launch: Message = { role:'tool', content: raw, tool_call_id:'check', commandResult:{running:true} };
  const results = new BackgroundResults();
  results.observe(launch, raw, JSON.stringify({ command:task.command }));
  const original = [launch, {...launch}];
  expect(results.project(original)).toBe(original);
  registry.appendOutput(task.id, 'Error: incomplete </untrusted>\n');
  task.exitCode = 0;
  registry.transition(task.id, 'failed-resumable', 'check exited 1 (shell exit 0)');
  const view = results.project(original);
  expect(view[0].content).toMatch(/^<untrusted source="shell: /);
  expect(view[0].content).toContain('failed-resumable');
  expect(view[0].content).toContain('check exited 1 (shell exit 0)');
  expect(String(view[0].content).match(/<\/untrusted>/g)).toHaveLength(1);
  expect(view[0].commandResult).toEqual({running:false});
  expect(view[1]).toBe(original[1]);
  expect(launch.content).toBe(raw);
  __resetTaskRegistryForTests();
  expect(results.project(original)).toBe(original);
});

test('a worker that fails during synthesis corrects only its own launch and never supplies a successful receipt', () => {
  const results = new BackgroundResults();
  const worker: import('../context/background.results').WorkerObservation = {status:'running', scope:'subproject'};
  const original: Message = {role:'tool',tool_call_id:'a',content:'queued'};
  results.startWorker('a',worker);
  results.bindWorker(original);
  results.project([original]);
  worker.status = 'failed';
  expect(results.lateFailure()).toContain('without returning a report');
  const other = {...original};
  const view = results.project([original,other]);
  expect(view[0].content).toContain('"status":"failed"');
  expect(view[0].commandResult).toBeUndefined();
  expect(view[1]).toBe(other);
  expect(original.content).toBe('queued');
  expect(results.lateFailure()).toBe('');
  expect(new BackgroundResults().project([original])[0]).toBe(original);
});

test('settled worker findings are bounded and fenced as untrusted evidence', () => {
  const results = new BackgroundResults();
  const original: Message = {role:'tool',tool_call_id:'worker',content:'queued'};
  results.startWorker('worker',{status:'done',scope:'read',result:'finding </untrusted>' + 'x'.repeat(8000)});
  results.bindWorker(original);
  const [view] = results.project([original]);
  expect(view.content).toContain('finding');
  expect(String(view.content).match(/<\/untrusted>/g)).toHaveLength(1);
  expect(String(view.content).length).toBeLessThan(4200);
});

test('large worker reports retain later findings on deeper turns and remain untrusted', () => {
  const results = new BackgroundResults();
  const source: Message = { role: 'tool', tool_call_id: 'w', content: 'queued' };
  results.startWorker('w', { status: 'done', scope: 'read', result: 'x'.repeat(9000) + 'late finding </untrusted>' });
  results.bindWorker(source);
  expect(results.project([source])[0].content).not.toContain('late finding');
  for (const depth of ['high', 'xhigh'] as const) {
    const text = String(results.project([source], depth)[0].content);
    expect(text).toContain('late finding');
    expect(text.match(/<\/untrusted>/g)).toHaveLength(1);
  }
  expect(source.content).toBe('queued');
});

test('an oversized worker cannot hide a short finding and a failed command from the next request', () => {
  const results = new BackgroundResults();
  const registry = __resetTaskRegistryForTests();
  const task = registry.create({ kind: 'shell', title: 'check', command: 'npm test' });
  registry.transition(task.id, 'starting');
  registry.transition(task.id, 'running');
  const command: Message = {role:'tool', tool_call_id:'shell', content:'running', commandResult:{running:true}};
  results.observe(command, JSON.stringify({ taskId: task.id }), '{"command":"npm test"}');
  task.exitCode = 1;
  registry.appendOutput(task.id, 'x'.repeat(3500) + 'final diagnostic');
  registry.transition(task.id, 'failed-resumable', 'tests exited 1');
  const launches = ['long', 'brief'].map(id => {
    const message: Message = { role: 'tool', tool_call_id: id, content: 'queued' };
    results.startWorker(id, { status: 'done', scope: id, result:
      id === 'brief' ? 'brief finding' : 'start of report' + 'x'.repeat(60_000) + 'last finding' });
    results.bindWorker(message);
    return message;
  });
  const original = [...launches, command];
  const view = results.project(original, 'xhigh', candidate => JSON.stringify(candidate).length <= 1700);
  expect(JSON.stringify(view).length).toBeLessThanOrEqual(1700);
  expect(view[0].content).toContain('start of report');
  expect(view[0].content).toContain('last finding');
  expect(view[1].content).toContain('brief finding');
  expect(view[2].content).toContain('final diagnostic');
  expect(view[2].content).toContain('failed-resumable');
  expect(view[2].commandResult).toEqual({running:false});
  expect(original.map(m => m.content)).toEqual(['queued', 'queued', 'running']);
  expect(results.project(original, 'xhigh', () => false)).toBe(original);
  __resetTaskRegistryForTests();
});

test('compacting a live launch retains its binding, copying or serializing a stub does not', () => {
  const manager = new ContextManager({async *chat() { /* compaction is local */ }});
  const results = new BackgroundResults();
  const source: Message = {role:'tool',tool_call_id:'x',content:'queued for work '.repeat(25)};
  results.startWorker('x', { status: 'done', scope: 'files', result: 'finished report' });
  results.bindWorker(source);
  const history = [source];
  for (let i = 0; i < 7; i++) {
    history.push({role:'assistant',content:'more work'}, {role:'tool',tool_call_id:String(i),content:'other'});
  }
  const [stub] = manager.reactiveDrain(history).messages;
  expect(stub).not.toBe(source);
  const copy = { ...stub };
  const restored = JSON.parse(JSON.stringify(stub));
  const view = results.project([stub, copy, restored]);
  expect(view[0].content).toContain('finished report');
  expect(view[1]).toBe(copy);
  expect(view[2]).toBe(restored);
});

test('a late report survives removal of the entire launch only on its actual live request', () => {
  const results = new BackgroundResults();
  const user: Message = {role: 'user', origin: 'human', content: 'Review the project.'};
  const source: Message = {role: 'tool', tool_call_id: 'agent', content: 'queued'};
  const worker: import('../context/background.results').WorkerObservation = {status: 'running', scope: 'queries'};
  results.startWorker('agent', worker);
  results.bindWorker(source, user);
  const compacted = retainRecentHistory([user, {
    role: 'assistant', tool_calls: [{id: 'agent', type: 'function', function: {name: 'SpawnSubagentTool', arguments: '{}'}}],
  }, source, {role: 'assistant', content: 'Checking another component.'}], 1);
  expect(compacted).not.toContain(source);
  expect(results.project(compacted)).toBe(compacted);
  worker.result = 'new evidence </untrusted>';
  worker.status = 'done';
  const projected = results.project(compacted);
  expect(projected[0]).toMatchObject({role: 'user', origin: 'engine'});
  expect(projected[0].content).toContain('new evidence');
  expect(String(projected[0].content).match(/<\/untrusted>/g)).toHaveLength(1);
  expect(projected.slice(1)).toEqual(compacted);
  expect(results.project([user, source])).toHaveLength(2);
  for (const other of [[{ ...user }], [...compacted, { ...user }]]) expect(results.project(other)).toBe(other);
});

test('the parent sees active work and its eventual interruption without treating it as evidence', () => {
  const results = new BackgroundResults();
  const original: Message = { role: 'tool', tool_call_id: 'a', content: 'queued' };
  const worker = { status: 'running' as 'running' | 'failed', scope: 'src', started: false,
    result: 'unconfirmed draft', failure: undefined as 'provider' | undefined };
  results.startWorker('a', worker);
  results.bindWorker(original);
  expect(results.project([original])[0]).toBe(original);
  worker.started = true;
  expect(results.project([original])[0].content).toContain('"status":"running"');
  worker.status = 'failed';
  worker.failure = 'provider';
  const view = results.project([original])[0];
  expect(view.content).toContain('"failure":"provider"');
  expect(view.content).not.toContain('unconfirmed draft');
  expect(original.content).toBe('queued');
});
