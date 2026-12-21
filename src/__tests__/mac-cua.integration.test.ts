import { MessageChannel } from 'node:worker_threads';
import { bindEmbeddedTools } from '../../app/src/main/embedded.tools';
import { createMacCuaBinding } from '../../app/src/main/mac-cua.binding';
import type { IGovernor } from '../core/interfaces';
import { embeddedClient, registerEmbeddedHostTools } from '../tools/embedded.host';
import { ToolRegistry } from '../tools/tool.registry';

const NAME = 'MacComputerTool';
const APP = 'com.apple.calculator';
const SNAPSHOT = 'f9edaae9-eb39-463f-a5c2-d00c51201605';
const observed = {
  ok: true, app: APP, snapshot: SNAPSHOT,
  nodes: [{ ref: 'n1', role: 'AXButton', label: '7', actions: ['press'] }],
};
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

// Only the native side and the human are simulated: register the production tool schema,
// then cross Node's actual MessagePort and the Electron main-process binding (no private app).
test('scoped tool works over the real worker port and is absent from ordinary tool menus', async () => {
  const channel = new MessageChannel();
  const order: string[] = [];
  const native = jest.fn(async (r: { op: string }) => {
    order.push(r.op);
    return r.op === 'observe' ? observed : { ok: true, performed: true };
  });
  const confirm = jest.fn(async () => { order.push('confirm'); return true; });
  const binding = createMacCuaBinding({ bundle: APP, allowed: () => true, request: native, confirm, close: () => {} });
  const release = bindEmbeddedTools(channel.port1, binding);
  try {
    const registry = new ToolRegistry();
    const governor = { mode:'interactive', approveTaskExecution: jest.fn() } as unknown as IGovernor;
    registerEmbeddedHostTools(registry, governor, {
      bimaxEngineRoot: '/', bimaxEnginePort: channel.port2,
      bimaxEmbeddedToolsPort: channel.port2, bimaxEmbeddedTools: binding.tools,
    });
    expect(registry.isSent(NAME, 'full')).toBe(false);
    expect(registry.isSent(NAME, 'smart')).toBe(false);
    expect(registry.searchDeferred('select:' + NAME)).toEqual([]);
    const tool = registry.getTool(NAME)!;
    expect(tool.scopeOnly).toBe(true);
    expect(tool.outputSource).toBe('screen');
    const first = await tool.execute({ action: 'observe' }, {});
    expect(first).toMatchObject({ ok: true, snapshot: SNAPSHOT });
    await expect(tool.execute({ action: 'press', snapshot: first.snapshot, ref: 'n1' }, {}))
      .resolves.toMatchObject({ ok: true });
    expect(order).toEqual(['observe', 'confirm', 'press']);
    expect(native.mock.calls[1][0]).toMatchObject({ op: 'press', snapshot: SNAPSHOT, ref: 'n1' });
    expect(confirm).toHaveBeenCalledTimes(1);
  } finally {
    release(); channel.port2.close();
  }
});

test('closing the owning engine while a real port call awaits approval never dispatches the input', async () => {
  const { port1, port2 } = new MessageChannel();
  const asked = deferred<void>();
  const answer = deferred<boolean>();
  const native = jest.fn(async (_r: { op: string }) => observed);
  const closeNative = jest.fn();
  const binding = createMacCuaBinding({
    bundle: APP, allowed: () => true, request: native, close: closeNative,
    confirm: async () => { asked.resolve(); return answer.promise; },
  });
  const close = bindEmbeddedTools(port1, binding);
  const call = embeddedClient(port2);
  try {
    await expect(call(NAME, { action: 'observe' })).resolves.toMatchObject({ ok: true });
    const action = call(NAME, { action: 'press', snapshot: SNAPSHOT, ref: 'n1' });
    const rejected = expect(action).rejects.toThrow(/ended|stopped/i);
    await asked.promise;
    close();
    await rejected;
    answer.resolve(true);
    // Give the approval continuation a chance to run even though its caller has gone.
    await tick();
    expect(native.mock.calls.map(([r]) => r.op)).toEqual(['observe']);
    expect(closeNative).toHaveBeenCalledTimes(1);
  } finally {
    answer.resolve(false); close(); port2.close();
  }
});
