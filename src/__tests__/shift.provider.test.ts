import timers = require('node:timers/promises');
import { AgentLoop } from '../core/agent.loop';
import type { LLMProvider } from '../core/llm.provider';
import { ToolRegistry } from '../tools/tool.registry';

afterEach(() => jest.restoreAllMocks());

test('only a fresh offline exchange in a long run can use one additional bounded cooldown', async () => {
  jest.replaceProperty(process, 'env', { ...process.env, BIMAX_DESKTOP_ONE_MODEL: '1', BIMAX_UNATTENDED: '1',
    BIMAX_THREAD_ROOT: process.cwd(), BIMAX_SHIFT_BRANCH: 'bimax/night-qa', BIMAX_SHIFT_UNTIL: String(Date.now() + 180000) });
  const pause = jest.spyOn(timers, 'setTimeout').mockResolvedValue(undefined);
  const signal = new AbortController().signal;
  const loop = new AgentLoop({ userModel: 'qa', async *chat() { yield { type: 'done' as const }; } } as LLMProvider, new ToolRegistry());
  const retry = async (edits = {}, state = {}, released = false) => {
    const attempt = { transientRetries: 2, MAX_TRANSIENT_RETRIES: 2, rateWaitSpentMs: 0, ...state };
    const event = { type: 'error', status: 0, recoverable: true, kind: 'transient', message: 'Connection error.', ...edits };
    const outcome = await (loop as any).afterProviderError(attempt, event, {}, signal, released).next();
    return outcome.value === 'retry';
  };
  expect(await retry()).toBe(true);
  expect(pause).toHaveBeenCalledWith(30000, undefined, { signal });
  expect(await retry({ retryAfterSecs: 45 })).toBe(true);
  expect(pause).toHaveBeenLastCalledWith(45000, undefined, { signal });
  expect(await retry({}, { transientRetries: 3 })).toBe(false);
  expect(await retry({}, { rateWaitSpentMs: 100000 })).toBe(false);
  expect(await retry({ streamInterrupted: 'during_generation' })).toBe(false);
  expect(await retry({ status: 403 })).toBe(false);
  expect(await retry({}, {}, true)).toBe(false);
  process.env.BIMAX_SHIFT_UNTIL = String(Date.now() + 20000);
  expect(await retry()).toBe(false);
  process.env.BIMAX_SHIFT_UNTIL = String(Date.now() + 180000);
  delete process.env.BIMAX_UNATTENDED;
  expect(await retry()).toBe(false);
  expect(pause).toHaveBeenCalledTimes(2);
});
