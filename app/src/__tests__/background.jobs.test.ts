import { engineReducer, initialEngineState, type EngineUiState } from '../renderer/src/engine.state';

const event = (state: EngineUiState, name: string, arg: object) =>
  engineReducer(state, { type: 'outbound', msg: { t: 'event', name, args: [arg] } as any });
const launch = (id: string) => ({ id, toolName: 'BashTool', input: '{}', status: 'success',
  output: JSON.stringify({ taskId: id, state: 'running' }), commandRunning: true });
const done = { id: 'done', role: 'system', content: 'finished',
  payload: { shellTask: { id: 'a', state: 'failed-resumable', exitCode: 7 } } };

test.each([true, false])('only the matching background job settles (result first: %s)', first => {
  let state = event(initialEngineState, 'tool_call_result', launch('b'));
  if (first) state = event(state, 'message', done);
  state = event(state, 'tool_call_result', launch('a'));
  if (!first) state = event(state, 'message', done);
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
