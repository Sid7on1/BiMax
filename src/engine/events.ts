import { EventEmitter } from 'events';
import { appStore } from '../state/app.state';
import { recordToolCall } from './toolHistory';
import { isReplayActive } from '../core/replay.scope';

/** The normal worker owns its app bridge. An isolated session can supply a bus without one. */
export class EngineEvents extends EventEmitter {
  private chars = 0;
  private closed = false;

  constructor(private readonly appBridge = false) {
    super();
    this.setMaxListeners(50);
  }

  get tokenEstimate(): number { return Math.round(this.chars / 4); }

  close(): void {
    this.closed = true;
    this.removeAllListeners();
  }

  emit(event: string | symbol, ...args: any[]): boolean {
    // The lab's recorded calls are evaluation data. Delivering them here also writes them to the
    // live session recorder, review state and UI, so suppress the entire live event seam in replay.
    if (this.closed || isReplayActive()) return false;
    const result = super.emit(event, ...args);
    
    if (event === 'cost_update' && typeof args[0] === 'number' && args[0] > 0) this.chars += args[0];
    if (!this.appBridge) return result;
    // Bridge to new appStore state
    try {
      if (event === 'log') {
        const payload = args[0];
        if (typeof payload === 'string') {
          appStore.setState(prev => ({
            logs: [...prev.logs, { id: Date.now() + Math.random(), level: 'info', text: payload, timestamp: new Date() }]
          }));
        } else if (payload && payload.text) {
          appStore.setState(prev => ({
            logs: [...prev.logs, payload]
          }));
        }
      } else if (event === 'message') {
        appStore.setState(prev => ({
          messages: [...prev.messages, args[0]]
        }));
      } else if (event === 'spinner_state') {
        appStore.setState({ spinner: { status: args[0], message: args[1] || '' } });
      } else if (event === 'status') {
        appStore.setState({ statusText: args[0] });
      } else if (event === 'veto_prompt') {
        appStore.setState({ vetoResolver: { question: args[0], options: args[1], resolve: args[2] } });
      } else if (event === 'tool_call') {
        const tc = args[0];
        appStore.setState(prev => {
          const arr = [...prev.streamingToolCalls];
          const idx = arr.findIndex(t => t.id === tc.id);
          if (idx !== -1) arr[idx] = tc; else arr.push(tc);
          return { streamingToolCalls: arr };
        });
      } else if (event === 'todo_update') {
        appStore.setState({ todos: args[0] || [] });
      } else if (event === 'tool_call_result') {
        const tc = args[0];
        appStore.setState(prev => {
          const arr = [...prev.streamingToolCalls];
          const idx = arr.findIndex(t => t.id === tc.id);
          if (idx !== -1) arr[idx] = tc;
          return { streamingToolCalls: arr };
        });
        // Capture the finished call (with its full, untruncated output) for the /output viewer.
        try { recordToolCall(tc); } catch { /* best-effort */ }
      }
    } catch (e) {
      // Ignore bridging errors
    }
    
    return result;
  }
}

// One module instance per engine worker. Keep the existing binding for tools and command registrations.
export const engineEvents = new EngineEvents(true);

export function getSessionTokenEstimate(): number {
  return engineEvents.tokenEstimate;
}

export type AgentState = 'idle' | 'thinking' | 'decomposing' | 'executing' | 'vetoing' | 'blocked' | 'responding';

export type LogLevel = 'info' | 'warn' | 'error' | 'success' | 'debug';

export interface LogEntry {
  id: number;
  level: LogLevel;
  text: string;
  timestamp: Date;
}

export interface ToolCallEntry {
  verificationProblem?: 'failed' | 'empty' | 'missing' | 'changed';
  /** Earlier attempts of this exact check resolved by this receipt. */
  recoveredActivityIds?: string[];
  outcome?: import('../tools/outcome').OutcomeStatus;
  exitCode?: number;
  commandRunning?: true;
  parts?: import('../protocol/presentation').PresentationPart[];
  id: string;
  activityId?: string;
  /** A snapshot loaded for review. Model coverage is tracked separately. */
  reviewRead?: true;
  listedDirectories?: string[];
  toolName: string;
  input: string;
  output: string;
  status: 'running' | 'success' | 'error';
  startTime: Date;
  endTime?: Date;
  // Set when this call was made by a sub-agent (worker thread) rather than the main loop. The UI
  // indents and labels such calls so /swarm & /speculate work is legible instead of an opaque
  // "Subagent (running…)" line. `parentId` is the spawning task id; `agentLabel` is the agent type.
  parentId?: string;
  agentLabel?: string;
}

export interface MessageEntry {
  id: string;
  origin?: 'steering';
  turnId?: string;
  sequence?: number;
  segment?: import('../protocol/protocol').AssistantSegmentKind;
  role: 'user' | 'assistant' | 'system';
  level?: 'info' | 'warn' | 'error' | 'success';
  uiComponent?: string;
  payload?: any;
  content: string;
  toolCalls?: ToolCallEntry[];
  // Wall-clock the model spent in its reasoning channel this turn. Rendered as a collapsed
  // "Thought for Ns" line (Claude Code style) once thinking finishes.
  thoughtMs?: number;
  timestamp: Date;
}

// Events (live wires — keep this list in sync with actual emit/on sites):
// - log: (entry: LogEntry) => Appends to log stream
// - message: (msg: MessageEntry) => New chat message
// - tool_call: (call: ToolCallEntry) => A tool started running
// - tool_call_result: (call: ToolCallEntry) => A tool finished (status success/error)
// - veto_prompt: (question, options, resolve, isAskPrompt?) => Triggers permission overlay
// - host_call: retired compatibility event; ProtocolHost resolves it unavailable without contacting the app.
// - spinner_state: (state: AgentState, message?: string) => Updates the footer status indicator
// - status: (text: string) => Status bar update
// - mode_change: (mode: string) => Governor mode change (footer)
// - model_tier: ({ tier, pinned }) => Active routing tier changed (footer)
// - set_tier: ('auto'|'lite'|'heavy') => Manual tier pin request (/tier command → FullScreen)
// - cost_update: (chars: number) => End-of-turn streamed-char count (footer + session accumulator)
// - todo_update: (todos) => TodoWrite tool updated the task list (appStore → /todos panel)
// - completion_check: (snapshot) => a task's completion checks or their last result changed (F3)
// - turn_limit: ({ kind, minutes }) => a run stopped at its time limit (F5)
// - turn_failure: ({ kind }) => a turn ended because an operation such as a provider request could not recover
// - run_checkpoint_changed: (id: string) => the Desktop run checkpoint was saved
// - wake_request: (WakeRequest) / wake_cancel: ({ id }) => a task asks to be resumed by an event, or drops that (F4)
// - folder_status: ({ items: FolderStatusItem[] }) => a task reports files against its folder's outcome (FL1 part 2)
// - organize_plan: ({ id, title, root, moves }) => a task proposes a plan of moves for the person to rearrange (FL2)
// - steer_queued / steered: ({ text }) => steering words were held for the running turn's next step, then taken (F7)
// - config_changed / graph_changed / cwd_changed / mcp_changed => live UI refresh signals
// - rerun_onboarding: () => Re-open the first-run onboarding flow
// - thinking: (text: string) => Model's internal reasoning stream (status display only)
// - thinking_clear: () => Reset the thinking display between turns
// - shutdown: () => Graceful shutdown
// - loop_detected: (signal: LoopSignal) => Agent loop detected a repetition pattern (Footer flash)
// - goals_changed: () => Active goals changed (Footer goal counter refresh)
// - outcome_update: (snapshot|null) => Active outcome contract + completion-gate progress
