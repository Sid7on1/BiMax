import { isMainThread, workerData, type MessagePort } from 'node:worker_threads';
import type { EngineWorkerData, EmbeddedToolSpec } from '../engine/api';
import type { IGovernor } from '../core/interfaces';
import { buildTool } from './tool.factory';
import { outcomeBlocked, outcomeError, outcomeRejected } from './outcome';
import type { ToolRegistry } from './tool.registry';

/** Generic internal host client. Terminal, project config and MCP cannot create this transferred port. */
export function registerEmbeddedHostTools(registry: ToolRegistry, governor: IGovernor & { readonly mode?: string }, data?: EngineWorkerData): void {
  const actual: EngineWorkerData | undefined = data || (!isMainThread ? workerData : undefined);
  const port = actual?.bimaxEmbeddedToolsPort as MessagePort | undefined;
  const tools = actual?.bimaxEmbeddedTools;
  if (!port || !Array.isArray(tools)) return;
  const execute = embeddedClient(port);
  for (const spec of tools as EmbeddedToolSpec[]) {
    // A scoped screen capability is attended-only. Recheck the live mode at actual
    // dispatch too: tools resolved before a mode transition cannot retain permission.
    const scopedScreen = spec.scopeOnly === true && spec.outputSource === 'screen';
    const disabled = (): string | undefined => scopedScreen && !['interactive','auto','turbo','bypass'].includes(governor.mode ?? '')
      ? 'This Mac preview requires an interactive desktop turn; Plan, Strict and unattended modes cannot control apps.' : undefined;
    const tool = buildTool({ ...spec, isDestructive: true, approvalHandledInternally: true,
      refuseBeforeApproval: disabled,
      execute: async (args, context) => {
        const reason = disabled();
        if (reason) throw new Error(reason);
        const reply = await execute(spec.name, args, context?.signal);
        if (!scopedScreen || !reply || typeof reply !== 'object' || !('ok' in reply) || reply.ok !== false) return reply;
        // A host refusal must not appear as a successful tool call in a completion receipt.
        const code = 'code' in reply && typeof reply.code === 'string' && /^[a-z_]{1,32}$/.test(reply.code) ? reply.code : 'unavailable';
        const stop = (reason: string) => JSON.stringify({ok:false,blocked:true,executor:'stop',code,reason});
        if (code === 'declined') return outcomeRejected(stop('The person declined. The Mac preview ended. Do not try another input.'));
        if (code === 'outcome_unknown') return outcomeError('interrupted', stop('The Mac input might already have happened. The preview ended; do not retry it.'));
        if (['not_authorized','permission_required','cancelled'].includes(code))
          return outcomeBlocked(stop('The Mac preview is not currently authorized. Do not retry it.'));
        return outcomeError('external', 'Mac preview did not complete the operation (' + code + ').');
      },
    }, governor);
    if (scopedScreen) tool.disabledReason = disabled;
    registry.register(tool);
    registry.discover(spec.name);
  }
}

export function embeddedClient(port: MessagePort) {
  let next = 0, closed = false;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; cleanup(): void }>();
  const close = () => {
    if (closed) return;
    closed = true;
    for (const call of pending.values()) { call.cleanup(); call.reject(new Error('Embedded host ended; input was not replayed.')); }
    pending.clear(); port.close();
  };
  port.on('close', close); port.unref();
  port.on('message', reply => {
    const call = pending.get(reply?.id);
    if (!call) return;
    pending.delete(reply.id); call.cleanup();
    if (reply.error) call.reject(new Error(reply.error)); else call.resolve(reply.result);
  });
  return (name: string, args: unknown, signal?: AbortSignal): Promise<unknown> => {
    if (closed || signal?.aborted) return Promise.reject(new Error('Embedded operation stopped.'));
    if (pending.size >= 16 || JSON.stringify(args).length > 256_000) return Promise.reject(new Error('Embedded request exceeds its bounded capacity.'));
    const id = ++next;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        if (!pending.delete(id)) return;
        cleanup(); port.postMessage({ cancel: id }); reject(new Error('Embedded operation stopped; input was not replayed.'));
      };
      // Human approvals may take time; cancellation remains immediate. No reconnect or retry.
      const timer = setTimeout(cancel, 600_000); timer.unref();
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); };
      pending.set(id, { resolve, reject, cleanup }); signal?.addEventListener('abort', cancel, { once: true });
      try { port.postMessage({ id, name, args }); } catch { close(); }
    });
  };
}
