import { ContentPart } from './multimodal';
import type { StallPhase } from './llm.errors';

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  /** Engine metadata. The provider receives only the wire fields. */
  origin?: 'human' | 'steering' | 'engine';
  humanText?: string;
  /** Set by live worker projection only, never parsed from worker output. */
  workerReport?: 'reported' | 'unconfirmed';
  observationFailed?: boolean;
  listedDirectories?: string[];
  commandResult?: {
    exitCode?: number; running?: boolean; failedToStart?: boolean;
    verificationProblem?: 'failed' | 'empty' | 'missing' | 'changed'; unexercisedFiles?: number; stale?: boolean;
  };
  // String for text turns (the overwhelming common case); an OpenAI content-part array only for a
  // user turn that carries image attachments (see core/multimodal.ts). All text-path transforms
  // guard on `typeof content === 'string'`, so the array form is inert outside the vision flow.
  content?: string | ContentPart[];
  tool_call_id?: string;
  name?: string;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string }; extra_content?: unknown }[];
  /**
   * Some native-thinking providers require the complete prior assistant message on the next tool
   * round. Kimi K3 is one: dropping this field after a tool call makes the continuation invalid.
   * It is never rendered as reply content.
   */
  reasoning_content?: string;
}

export interface ChatOptions {
  /** Opaque identity shared by retries and tool rounds of one turn. Never sent to the provider. */
  toolTurn?: object;
  /** Opaque session identity for endpoint-local prefix reuse, separate from retry state. */
  prefixScope?: object;
  /** Time already spent waiting for headers on this uncommitted exchange. */
  headerWaitMs?: number;
  system?: string;
  tools?: any[]; // We'll pass the JSON Schema tool definitions here
  temperature?: number;
  maxTokens?: number;
  /** Bounded evidence extraction only. Ordinary turns and final synthesis keep their reasoning settings. */
  reviewNotes?: boolean;
  /** A complete, approved project description is already in the request. */
  directOverview?: boolean;
  /** An explicit single-file change, or review of its complete saved revision. */
  fileEditStage?: 'edit' | 'review';
  /** Reserve space for tool arguments and the final answer on automatic desktop runs. */
  projectReasoning?: 'work' | 'review' | 'retry';
  /** A short conversational reply with no tools, code generation or evidence review. */
  briefConversation?: boolean;
  reasoningEffort?: string; // 'low' | 'medium' | 'high' — when set, sent as reasoning_effort
  signal?: AbortSignal;
  /** Local projection labels for performance diagnostics. Excluded from the wire and replay hash. */
  projectionSteps?: readonly string[];
  requestObserver?: (event: RequestObservation) => void;
  contextLimit?: { window: number; margin: number };
  lite?: boolean; // route this call to the configured LITE model (cheap aux work), if one is set
  /** Require one specific native function call for this round. Used only while an operation is
   * still unresolved; final answer rounds return to automatic tool selection. */
  toolChoice?: { type: 'function'; function: { name: string } };
}

export type RequestObservation = {
  phase: 'admitted' | 'dispatched' | 'answered' | 'denied' | 'incomplete';
  id: string;
  bytes?: number;
  inputEstimate?: number;
  estimatedUsd?: number;
  status?: number;
};

export type ChatEvent =
  | { type: 'token'; text: string }
  | { type: 'thinking'; text: string; replay?: boolean } // Internal reasoning; replay only when the provider contract requires it
  // Note: args comes in as a string. `truncated` marks a call the model was still writing when it
  // hit the output-token ceiling — its arguments are cut mid-JSON, so a parse failure here is OUR
  // limit being reached, not the model emitting garbage, and the two need different advice.
  | { type: 'tool_call'; id: string; name: string; args: string; truncated?: boolean; extra?: unknown }
  // Live, still-streaming tool call — args is the partial (possibly invalid) JSON accumulated so
  // far. Emitted only when the model supports partial-JSON tool streaming (caps.partialJsonTools);
  // display-only, the authoritative call still arrives as a final `tool_call`. Consumers that don't
  // render live activity can ignore it.
  | { type: 'tool_call_partial'; id: string; name: string; args: string }
  | { type: 'usage'; prompt: number; completion: number; requestId?: string;
      cachedInputTokens?: number; uncachedInputTokens?: number; cacheCreationTokens?: number }
  // The stream stopped because the model hit the output-token ceiling (finish_reason: 'length'), not
  // because it finished — the answer is cut off. Only emitted when no tool call was produced.
  | { type: 'truncated'; reasoningBudgeted?: boolean }
  // `kind` tells the agent loop *how* to recover: 'context' → compact and retry;
  // 'transient' → bounded re-ask (new key / re-sampled output). Absent when fatal.
  | { type: 'error'; message: string; status?: number; recoverable: boolean; kind?: 'context' | 'transient'; excessTokens?: number; capacityWait?: boolean; breakerWait?: boolean; poolRetries?: number; poolExhausted?: boolean; retryAfterSecs?: number; stallPhase?: StallPhase; headerLimitMs?: number; waitedMs?: number;
      streamInterrupted?: 'before_payload' | 'during_generation' }
  | { type: 'done'; replayDiscard?: boolean };

export interface LLMProvider {
  chat(messages: Message[], options: ChatOptions): AsyncGenerator<ChatEvent>;
}
