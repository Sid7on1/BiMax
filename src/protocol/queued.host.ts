import { archiveOutput } from '../context/output.archive';
import { EventEmitter } from 'events';
import { ProtocolHost, HostHandlers } from './host';
import { AssistantStreamPosition, EventMsg, Outbound } from './protocol';
import { WireQueue, WireQueueStats, outboundClass } from './wire.queue';

/**
 * The engine's protocol endpoint over a bounded outbound queue — the part every transport shares.
 *
 * A transport supplies only a sink (`write` a serialized message, `onDrain` when it can take more) and a way to report
 * the one failure that cannot travel on the sink itself. Everything else is here once: the {@link WireQueue} with its
 * reserved capacity for approvals and lifecycle traffic, the visible notices when display output is withheld, and the
 * interrupt rule that discards queued display output for a cancelled turn so the stop is acknowledged promptly.
 * It was split out of stdio.host.ts when the monolith's MessagePort transport arrived (record 64, M3), so the two
 * transports could not drift; since M4 removed the stdio host, the port host is its one user.
 */
export interface QueuedHostOptions extends HostHandlers {
  emitter: EventEmitter;            // the engine's engineEvents
  maxQueuedBytes?: number;
  bulkHighWaterBytes?: number;
  bulkLowWaterBytes?: number;
}

export interface QueuedHostSink {
  /** Hand one serialized message to the transport. False: stop until `onDrain` fires. */
  write: (chunk: string) => boolean;
  priority?: (chunk: string) => void;
  onDrain: (listener: () => void) => () => void;
  /** The queue overflowed, so nothing more can be said on the sink; say it wherever the transport still can. */
  reportOverflow: (text: string) => void;
}

export interface QueuedHost {
  host: ProtocolHost;
  queue: WireQueue;
  /**
   * Send a message the engine itself originates rather than the host translating an engine event — the `health`
   * heartbeat. It takes the same queue, and so the same channel and class, as everything else: a heartbeat written
   * around the queue reaches only whatever the process's stdout happens to be, which in the monolith is a log file.
   */
  send: (msg: Outbound) => void;
  /** Detach from the engine and say what was never delivered. */
  dispose: () => void;
  stats: () => WireQueueStats;
}

const MAX_BURST_CHARS = 4096;
type PositionedToken = EventMsg & { args: [string, AssistantStreamPosition & Record<string, string | number>] };

function positioned(msg: Outbound): msg is PositionedToken {
  if (msg.t !== 'event' || msg.name !== 'stream_token' || msg.args.length !== 2) return false;
  const [text, at] = msg.args;
  return typeof text === 'string' && text.length < MAX_BURST_CHARS &&
    !!at && typeof at === 'object' && !Array.isArray(at) &&
    typeof at.itemId === 'string' && typeof at.turnId === 'string' && typeof at.timestamp === 'string' &&
    typeof at.sequence === 'number' && typeof at.offset === 'number';
}

export function createQueuedHost(sink: QueuedHostSink, opts: QueuedHostOptions, serialize: (msg: Outbound) => string): QueuedHost {
  let transportBroken = false;

  /**
   * A transport notice. Enqueued as CRITICAL deliberately: it is the one `event` that must survive the condition it
   * describes — a notice about withheld output that is itself withheld tells the user nothing. It rides the existing
   * `log` event, so no protocol version changes.
   */
  const notice = (level: 'warn' | 'error' | 'info', text: string): void => {
    if (transportBroken) return;
    queue.enqueue(serialize({
      t: 'event',
      name: 'log',
      args: [{ id: Date.now(), level, text: `[transport] ${text}`, timestamp: new Date().toISOString() }],
    } as Outbound), 'critical');
  };

  const queue = new WireQueue({
    write: sink.write,
    onDrain: sink.onDrain,
    ...(opts.maxQueuedBytes !== undefined ? { maxQueuedBytes: opts.maxQueuedBytes } : {}),
    ...(opts.bulkHighWaterBytes !== undefined ? { bulkHighWaterBytes: opts.bulkHighWaterBytes } : {}),
    ...(opts.bulkLowWaterBytes !== undefined ? { bulkLowWaterBytes: opts.bulkLowWaterBytes } : {}),
    onBulkPaused: ({ queuedBytes }) => {
      notice('warn', `output paused — the front-end is not draining (${queuedBytes} bytes queued). ` +
        `Display output is being withheld; approvals and lifecycle messages are not.`);
    },
    onBulkResumed: ({ refused }) => {
      notice('info', `output resumed — ${refused} display message(s) were withheld while the front-end was behind.`);
    },
    onOverflow: ({ queuedBytes, maxQueuedBytes }) => {
      // Past this point the queue refuses everything, so the notice cannot go out on the channel it is about.
      transportBroken = true;
      sink.reportOverflow(
        `output queue overflowed at ${queuedBytes}/${maxQueuedBytes} bytes; ` +
        `the front-end stopped reading. No further protocol output will be produced.`,
      );
    },
  });

  const enqueue = (msg: Outbound): void => {
    if (transportBroken) return;
    if (sink.priority && (msg.t === 'request' || msg.t === 'health' || msg.t === 'pong'
      || msg.t === 'event' && msg.name === 'request_closed')) {
      sink.priority(serialize(msg));
      return;
    }
    if (msg.t === 'event' && msg.name === 'session_restore') {
      const payload = msg.args[0];
      if (payload && typeof payload === 'object' && !Array.isArray(payload) && Array.isArray(payload.entries)) {
        // Keep the acknowledgement and newest whole records together, even
        // when the display queue is paused. The on-disk transcript is intact.
        const entries = payload.entries;
        const frame = (rows: typeof entries) => serialize({ ...msg, args: [{ ...payload, entries: rows }] });
        const budget = queue.restoreBudget();
        const note = { role: 'system', level: 'info', content: 'Only the latest messages fit in this view. The full history remains on disk.' };
        let bytes = Buffer.byteLength(frame([]));
        let start = entries.length;
        const sizes: number[] = [];
        while (start > 0) {
          const size = Buffer.byteLength(JSON.stringify(entries[start - 1])) + 1;
          if (bytes + size > budget) break;
          sizes.push(size);
          bytes += size;
          start--;
        }
        if (start > 0) {
          bytes += Buffer.byteLength(JSON.stringify(note)) + 1;
          while (start < entries.length && bytes > budget) {
            bytes -= sizes.pop()!;
            start++;
          }
          queue.enqueue(frame([note, ...entries.slice(start)]), 'critical');
          return;
        }
      }
    }
    if (sink.priority && msg.t === 'event' && msg.name === 'tool_call_result') {
      const call = msg.args[0];
      if (call && typeof call === 'object' && !Array.isArray(call) && typeof call.output === 'string'
        && Buffer.byteLength(call.output) > 256 * 1024) {
        const saved = archiveOutput(call.output);
        const output = saved ? `Large tool result saved as ${saved.handle} (${saved.bytes} bytes).`
          : 'Large tool result could not be archived. Check available storage and inspect the workspace before retrying.';
        queue.enqueue(serialize({ ...msg, args: [{ ...call, output }] }), 'critical');
        return;
      }
    }
    // Settlement must follow commentary and final text. Keep it in the
    // ordered queue, but never discard it with disposable display deltas.
    const ordered = sink.priority && msg.t === 'event' &&
      ['spinner_state', 'night_shift_verified', 'night_shift_budget', 'turn_failure', 'turn_limit', 'steer_unused', 'message', 'tool_call', 'tool_call_result', 'review_update', 'run_checkpoint_changed'].includes(msg.name);
    queue.enqueue(serialize(msg), ordered ? 'critical' : outboundClass(msg));
  };

  // A single network read can deliver many tiny deltas. Post the first immediately,
  // then combine only adjacent, positioned text from the same event-loop turn.
  // Every other message (including stop, approval and stream_discard) is a barrier.
  let scheduled: NodeJS.Immediate | undefined;
  let buffered: PositionedToken | undefined;
  const flush = (): void => {
    if (scheduled) clearImmediate(scheduled);
    scheduled = undefined;
    const pending = buffered;
    buffered = undefined;
    if (pending) enqueue(pending);
  };
  const send = (msg: Outbound): void => {
    if (transportBroken) return;
    if (!positioned(msg)) {
      if (scheduled) flush();
      enqueue(msg);
      return;
    }
    if (!scheduled) {
      scheduled = setImmediate(flush);
      enqueue(msg);
      return;
    }
    const [text, at] = msg.args;
    if (buffered) {
      const [prefix, start] = buffered.args;
      if (start.itemId === at.itemId && start.turnId === at.turnId && start.sequence === at.sequence
        && start.offset + prefix.length === at.offset && prefix.length + text.length <= MAX_BURST_CHARS) {
        buffered.args[0] = prefix + text;
        return;
      }
      enqueue(buffered);
    }
    buffered = { ...msg, args: [text, at] };
  };

  const host = new ProtocolHost(
    send,
    {
      onInput: opts.onInput,
      // Cancellation on one ordered channel: a stop acknowledgement cannot overtake display output already queued
      // ahead of it, so when the channel is genuinely congested the only way to make stop responsive is to discard
      // the queued output for the work being cancelled. Uncongested, nothing is dropped.
      onInterrupt: () => {
        flush();
        if (queue.congested()) {
          const dropped = queue.dropPendingBulk();
          if (dropped > 0) {
            notice('warn', `interrupted — ${dropped} queued display message(s) for the cancelled turn were discarded so the stop could be acknowledged.`);
          }
        }
        opts.onInterrupt?.();
      },
      onQuery: opts.onQuery,
      // F7: steering for the running turn. Handlers are passed by name, so a new one must be added here too.
      onSteer: opts.onSteer,
      onMenuSelect: opts.onMenuSelect, onConfigGet: opts.onConfigGet, onConfigSet: opts.onConfigSet,
      onCatalogGet: opts.onCatalogGet, onProviderSet: opts.onProviderSet,
      onResume: opts.onResume, onControls: opts.onControls,
    },
  );

  return {
    host,
    queue,
    send,
    stats: () => queue.snapshot(),
    dispose: () => {
      host.detach();
      flush();
      const unsent = queue.dispose();
      if (unsent.unsentMessages > 0) {
        sink.reportOverflow(`disposed with ${unsent.unsentMessages} message(s) (${unsent.unsentBytes} bytes) never written.`);
      }
    },
  };
}
