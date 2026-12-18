import { engineReducer, initialEngineState, isVisibleTranscriptItem, type EngineUiState } from '../renderer/src/engine.state';

const event = (state: EngineUiState, name: string, arg: object) =>
  engineReducer(state, { type: 'outbound', msg: { t: 'event', name, args: [arg] } as any });
const launch = (id: string) => ({ id, toolName: 'BashTool', input: '{}', status: 'success',
  output: JSON.stringify({ taskId: id, state: 'running' }), commandRunning: true });
const done = { id: 'done', role: 'system', content: 'finished',
  payload: { shellTask: { id: 'a', state: 'failed-resumable', exitCode: 7, diagnostic: 'check failed here' } } };

test.each([true, false])('only the matching background job settles (result first: %s)', first => {
  let state = event(initialEngineState, 'tool_call_result', launch('b'));
  if (first) state = event(state, 'message', done);
  state = event(state, 'tool_call_result', launch('a'));
  if (!first) state = event(state, 'message', done);
  expect(state.items).toHaveLength(2);
  expect(JSON.stringify(state.items)).toContain('check failed here');
  expect(state.items.filter(it => it.kind === 'tool').map(it => it.call)).toMatchObject([
    { id: 'b', commandRunning: true }, { id: 'a', commandRunning: undefined, status: 'error', exitCode: 7 },
  ]);
});

test('restoring a completed job does not revive the background indicator', () => {
  const state = event(initialEngineState, 'session_restore', { entries: [
    { role: 'tool', ...launch('a') }, { ...done, payload: { shellTask: { id: 'a', state: 'completed', exitCode: 0 } } },
  ] });
  expect(state.items[0]).toMatchObject({ call: { status: 'success', exitCode: 0, commandRunning: undefined } });
});

test.each([true, false])('verified retries resolve only their own attempts (restore: %s)', restore => {
  const attempt = { role: 'tool', toolName: 'BashTool', status: 'success', outcome: 'ok',
    input: '{"command":"npm test"}', id: 'same-model-id', exitCode: 0, verificationProblem: 'failed' };
  const entries = [
    { ...attempt, activityId: 'unrelated' },
    { ...attempt, activityId: 'denied', outcome: 'rejected' },
    { ...attempt, activityId: 'retry' },
    { ...attempt, activityId: 'ok', verificationProblem: undefined, recoveredActivityIds: ['retry', 'denied'] },
  ];
  const state = restore ? event(initialEngineState, 'session_restore', { entries })
    : entries.reduce((state, e) => event(state, 'tool_call_result', e), initialEngineState);
  const calls = state.items.flatMap(item => item.kind === 'tool' ? [item.call] : []);
  expect(calls.map(call => call.recovered)).toEqual([undefined, undefined, true, undefined]);
  expect(calls[2].verificationProblem).toBe('failed');
});

const spawn = { role: 'tool', id: 'launch', activityId: 'worker-a', toolName: 'SpawnSubagentTool',
  status: 'success', outcome: 'ok', output: 'TASK_QUEUED: Sub-agent BiMax spawned as subagent-a1.' };
const timeout = { id: 'subagent-result-subagent-a1', role: 'system', level: 'info',
  payload: { workerFailure: { activityId: 'worker-a' } }, content: 'Sub-agent timed out before returning a report.' };
const answer = { role: 'assistant', id: 'response', content: 'Here are the findings.', segment: 'response' };

test.each([false, true])('worker timeout updates only its launch and never appends to the answer (early: %s)', early => {
  let state = event(initialEngineState, 'tool_call_result', { ...spawn, activityId: 'worker-b' });
  if (early) state = event(state, 'message', timeout);
  state = event(state, 'tool_call_result', spawn);
  state = event(state, 'message', answer);
  if (!early) state = event(state, 'message', timeout);
  expect(state.items).toMatchObject([
    { kind: 'tool', call: { activityId: 'worker-b', status: 'success' } },
    { kind: 'tool', call: { activityId: 'worker-a', status: 'error', output: timeout.content } },
    { kind: 'msg', msg: answer },
  ]);
});

test('legacy timeout is folded into the correct tool when a chat reopens, other errors remain visible', () => {
  const old = { role: 'system', id: timeout.id, level: 'error',
    content: '✗ Sub-agent BiMax (subagent-a1) failed: Worker for task subagent-a1 timed out after 600000ms' };
  const other = { role: 'system', id: 'unrelated', level: 'error', content: 'Unable to save.' };
  const state = event(initialEngineState, 'session_restore', { entries: [spawn, answer, old, other] });
  expect(state.items).toMatchObject([
    { kind: 'tool', call: { outcome: 'error', output: timeout.content } },
    { kind: 'msg', msg: answer },
    { kind: 'msg', msg: other },
  ]);
  expect(JSON.stringify(state.items)).not.toContain('600000ms');
});

const warning = { ...done, level: 'warn', content: 'Background command failed: npm run check' };
const oldRow = { role: 'tool', id: 'original', toolName: 'BashTool', status: 'error', outcome: 'error',
  input: JSON.stringify({ command: 'npm run check', background: true }), exitCode: 7,
  output: JSON.stringify({ taskId: 'a', state: 'failed-resumable', exitCode: 7 }) };

test.each(['restoreThread', 'session_restore', 'late'])('old background warnings fold into the failed tool on %s', path => {
  const other = { role: 'system', id: 'other', level: 'warn', content: 'Unable to save.' };
  const entries = [oldRow, answer, warning, other];
  const state = path === 'restoreThread'
    ? engineReducer(initialEngineState, { type: 'restoreThread', state: { ...initialEngineState,
      items: entries.map(e => e.role === 'tool' ? { kind: 'tool', call: e } : { kind: 'msg', msg: e }) as EngineUiState['items'] } })
    : path === 'session_restore' ? event(initialEngineState, path, { entries })
    : entries.reduce((s, e) => event(s, e.role === 'tool' ? 'tool_call_result' : 'message', e), initialEngineState);
  const replay = event(state, 'message', warning);
  expect(replay.items).toMatchObject([
    { kind: 'tool', call: { status: 'error', exitCode: 7, output: expect.stringContaining('check failed here') } },
    { kind: 'msg', msg: answer }, { kind: 'msg', msg: other },
  ]);
  expect(replay.items.filter(isVisibleTranscriptItem)).toHaveLength(3);
});

test('early failure stays off the answer until its tool arrives and cannot rewrite another result', () => {
  let state = event(initialEngineState, 'message', warning);
  expect(state.items.filter(isVisibleTranscriptItem)).toHaveLength(0);
  const unrelated = { ...oldRow, input: '{}', exitCode: 0, status: 'success', outcome: 'ok' };
  state = event(state, 'tool_call_result', unrelated);
  state = event(state, 'tool_call_result', launch('a'));
  expect(state.items).toMatchObject([{ call: unrelated }, { call: { status: 'error', exitCode: 7 } }]);
});

test('a cancelled queue ticket is marked not run without appending to the answer', () => {
  const start = event(initialEngineState, 'tool_call_result', spawn);
  const state = event(start, 'message', { ...timeout, payload: { workerFailure: { activityId: 'worker-a', notStarted: true } },
    content: 'Queued assignment did not start.' });
  expect(state.items).toMatchObject([{ kind: 'tool', call: { outcome: 'blocked' } }]);
});
