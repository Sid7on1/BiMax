import { randomUUID } from 'node:crypto';
import type { MessagePort } from 'node:worker_threads';
import { engineEvents } from '../engine/events';
import type { SubAgentConfig } from './subagent.manager';

type Decision = { type: 'worker_decision'; id: string; allowed: boolean };
type Request = { type: 'worker_approval'; id: string; question: string; body: string };

// Only an interactive team worker may ask the owning chat. No stdin/stdout
// messages, replay, autonomous episodes, nested requests or standing grants.
function interactive(config: SubAgentConfig): boolean {
  return !!config.team?.id && config.depth === 1 && !config.botRun && !config.sandboxFloorRoot;
}

export function connectWorkerApprovals(config: SubAgentConfig, port: MessagePort | null): () => void {
  if (!port || !interactive(config)) return () => {};
  let pending: { id: string; resolve: (answer: string) => void } | undefined;
  const answer = (msg: Decision) => {
    if (!pending || msg?.type !== 'worker_decision' || msg.id !== pending.id) return;
    const current = pending;
    pending = undefined;
    current.resolve(msg.allowed === true ? 'Allow' : 'Deny');
  };
  const ask = (question: string, options: string[], resolve: (answer: string) => void,
    isAsk?: boolean, multi?: boolean, body?: string) => {
    if (pending || isAsk || multi || !body || !options.includes('Allow') || !options.includes('Deny')) {
      resolve('Deny');
      return;
    }
    const id = randomUUID();
    pending = { id, resolve };
    try { port.postMessage({ type: 'worker_approval', id, question, body } satisfies Request); }
    catch { answer({ type: 'worker_decision', id, allowed: false }); }
  };
  port.on('message', answer);
  engineEvents.on('veto_prompt', ask);
  return () => {
    engineEvents.off('veto_prompt', ask);
    port.off('message', answer);
    if (pending) answer({ type: 'worker_decision', id: pending.id, allowed: false });
  };
}

// Bound to one live Worker handle. Never trust a worker-supplied target,
// choice list or callback. A reply can authorize only this pending request.
export function workerApprovals(config: SubAgentConfig, send: (decision: Decision) => void) {
  const lifetime = new AbortController();
  let waiting = false;
  return {
    close: () => lifetime.abort(),
    receive(msg: Request) {
      if (lifetime.signal.aborted) return;
      const id = msg.id;
      const reply = (allowed: boolean) => {
        if (lifetime.signal.aborted) return;
        try { send({ type: 'worker_decision', id, allowed }); } catch { /* worker exited */ }
      };
      if (waiting || !interactive(config) || typeof id !== 'string' || !id || id.length > 64 ||
          typeof msg.question !== 'string' || !msg.question || msg.question.length > 4096 ||
          typeof msg.body !== 'string' || !msg.body || msg.body.length > 64_000) {
        reply(false);
        return;
      }
      waiting = true;
      let settled = false;
      const resolve = (answer: string) => {
        if (settled) return;
        settled = true;
        waiting = false;
        reply(answer === 'Allow');
      };
      const agent = config.agentType.replace(/[^\w .-]/g, '').slice(0, 64);
      try {
        if (!engineEvents.emit('worker_approval', 'Sub-agent ' + agent + ' · ' + msg.question,
          'Working folder: ' + config.cwd + '\n\n' + msg.body, resolve, lifetime.signal)) resolve('Deny');
      } catch { resolve('Deny'); }
    },
  };
}
