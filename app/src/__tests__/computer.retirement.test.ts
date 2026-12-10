import { buildEngineChildEnv } from '../main/coding.runtime.paths';
import { ThreadManager } from '../main/thread.manager';
import { initialEngineState } from '../renderer/src/engine.state';

test('parent and explicitly supplied retired settings cannot reach an engine', () => {
  const keys = ['BIMAX_COMPUTER_LOOK', 'BIMAX_COMPUTER_USE', 'BIMAX_COMPUTER_PRESS',
    'BIMAX_COMPUTER_PIP', 'BIMAX_COMPUTER_VISIBLE', 'BIMAX_COMPUTER_RECORD', 'BIMAX_COMPUTER_APPROVALS'];
  const old = Object.fromEntries(keys.map(k => [k, '1']));
  const env = buildEngineChildEnv({ parentEnv: old, extraEnv: old, path: '/usr/bin', projectDir: '/project' });
  keys.forEach(k => expect(env[k]).toBeUndefined());
  expect(env.BIMAX_CWD).toBe('/project');
  expect(env.BIMAX_HEADLESS).toBe('1');
});

test('the app denies an old engine host request without showing an approval or changing its chat', () => {
  const engine = { sendFromRenderer: jest.fn(), dispose: jest.fn(), openProject: jest.fn() };
  const approval = jest.fn();
  const manager = new ThreadManager({ engine: () => engine, save: jest.fn(), changed: jest.fn(), message: jest.fn(),
    selected: jest.fn(), approval });
  const id = manager.create('/project', 'coding question');
  manager.receive(id, { t: 'ready', protocol: 3 });
  engine.sendFromRenderer.mockClear();
  for (const capability of ['look', 'press', 'type', 'scroll'] as const) {
    manager.receive(id, { t: 'host_call', id: 71, capability, op: 'old_operation', args: {} });
    expect(engine.sendFromRenderer).toHaveBeenLastCalledWith({ t: 'host_result', id: 71, ok: false,
      error: 'Computer Use has been removed from Bimax.', value: { code: 'unavailable' } });
  }
  expect(approval).not.toHaveBeenCalled();
  manager.dispose();
});

test('a recovered Computer Use request is skipped and the next ordinary message is delivered', () => {
  const engine = { sendFromRenderer: jest.fn(), dispose: jest.fn(), openProject: jest.fn() };
  const message = jest.fn();
  const manager = new ThreadManager({ engine: () => engine, save: jest.fn(), changed: jest.fn(), message,
    selected: jest.fn(), approval: jest.fn() }, [{
    summary: { id: 'older', root: '/project', title: 'Old project', status: 'stopped', updatedAt: 3, peers: [] },
    state: initialEngineState,
    inputs: [
      { id: 'retired', display: 'Open Finder', text: 'Open Finder', route: {}, state: 'queued', at: 1 },
      { id: 'coding', display: 'Check this file', text: 'Check this file', state: 'queued', at: 2 },
    ],
  }]);
  expect(() => manager.steer('older', '@CU open Finder')).toThrow('Computer Use has been removed');
  manager.start('older');
  manager.receive('older', { t: 'ready', protocol: 3 });
  expect(engine.sendFromRenderer.mock.calls.map(([payload]) => payload).filter(payload => payload.t === 'input'))
    .toEqual([{ t: 'input', text: 'Check this file', inputId: 'coding' }]);
  expect(JSON.stringify(manager.get('older').state.items)).toContain('The queued request “Open Finder” was skipped');
  expect(manager.get('older').inputs?.map(input => input.id)).toEqual(['coding']);
  manager.dispose();
});
