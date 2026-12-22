import { AgentLoop } from '../core/agent.loop';
import { ToolRegistry } from '../tools/tool.registry';
import { LLMProvider, ChatEvent, Message } from '../core/llm.provider';
import { engineEvents, ToolCallEntry } from '../engine/events';

/**
 * End-to-end: when the model writes a tool call as plain text instead of using the
 * function-calling API, the loop must recover it, execute the real tool, and carry
 * on to produce the follow-up answer.
 */
describe('AgentLoop — recovers and executes a text-emitted tool call', () => {
  it('parses the leaked JSON, runs the tool, and continues the loop', async () => {
    let executedWith: any = null;
    const registry = new ToolRegistry();
    registry.register({
      name: 'WriteFileTool',
      description: 'writes a file',
      schema: {},
      isDestructive: false,
      isConcurrencySafe: true,
      execute: async (args: any) => { executedWith = args; return 'OK: file written'; },
    } as any);

    // Turn 1: emit a tool call as text. Turn 2 (after the tool result): real answer.
    let call = 0;
    const mockLlm: LLMProvider = {
      async *chat(): AsyncGenerator<ChatEvent> {
        call++;
        if (call === 1) {
          yield { type: 'token', text: 'The final answer is {"name": "WriteFileTool", "parameters": {"path": "/tmp/x", "content": "working"}}.' };
        } else {
          yield { type: 'token', text: 'Done — the file is written.' };
        }
        yield { type: 'done' };
      },
    };

    const loop = new AgentLoop(mockLlm, registry, null as any);
    let out = '';
    for await (const t of loop.execute([{ role: 'user', content: 'create the file' }], 'sys', { maxIterations: 5 })) {
      out += t;
    }

    // The recovered call actually executed with the parsed arguments.
    expect(executedWith).toEqual({ path: '/tmp/x', content: 'working' });
    // The loop continued past the tool result to the real answer.
    expect(out).toContain('Done');

    // History is well-formed and clean: an assistant tool_calls message, a tool
    // result, then the final assistant answer — and no raw tool JSON persisted.
    const assistantWithToolCalls = loop.messages.find(m => m.role === 'assistant' && m.tool_calls?.length);
    expect(assistantWithToolCalls?.tool_calls?.[0].function.name).toBe('WriteFileTool');
    expect(loop.messages.some(m => m.role === 'tool')).toBe(true);
    const finalAssistant = [...loop.messages].reverse().find(m => m.role === 'assistant');
    expect(finalAssistant?.content).toContain('Done');
    expect(loop.messages.some(m => m.role === 'assistant' && typeof m.content === 'string' && m.content.includes('"name"'))).toBe(false);
  });
});

/**
 * Tool-result ordering: when a turn mixes concurrency-safe (parallel) and unsafe (sequential)
 * tools, the pushed `tool` result messages must appear in the SAME order the model emitted the
 * tool_calls — not "all parallel first, then all sequential". Order-sensitive OpenAI-compatible
 * backends reject a mismatch, and every tool_call must be answered exactly once.
 */
describe('AgentLoop — tool results are pushed in tool_call order', () => {
  it('pairs each result to its call in emission order across parallel/sequential tools', async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: 'WriteFileTool', description: 'writes', schema: {},
      isDestructive: true, isConcurrencySafe: false, // sequential
      execute: async () => 'WROTE',
    } as any);
    registry.register({
      name: 'ReadFileTool', description: 'reads', schema: {},
      isDestructive: false, isConcurrencySafe: true, // parallel
      execute: async () => 'READ',
    } as any);

    let call = 0;
    const mockLlm: LLMProvider = {
      async *chat(): AsyncGenerator<ChatEvent> {
        call++;
        if (call === 1) {
          // Emission order: sequential tool FIRST, parallel tool SECOND.
          yield { type: 'tool_call', id: 'w1', name: 'WriteFileTool', args: '{"path":"/tmp/a","content":"x"}' };
          yield { type: 'tool_call', id: 'r1', name: 'ReadFileTool', args: '{"path":"/tmp/b"}' };
          yield { type: 'done' };
        } else {
          yield { type: 'token', text: 'Done.' };
          yield { type: 'done' };
        }
      },
    };

    const loop = new AgentLoop(mockLlm, registry, null as any);
    // eslint-disable-next-line no-empty
    for await (const _ of loop.execute([{ role: 'user', content: 'go' }], 'sys', { maxIterations: 3 })) {}

    const toolMsgs = loop.messages.filter(m => m.role === 'tool');
    // Both calls answered, in emission order (write result before read result).
    expect(toolMsgs.map(m => m.tool_call_id)).toEqual(['w1', 'r1']);
    // Each id answered exactly once — no gaps, no duplicates.
    const asst = loop.messages.find(m => m.role === 'assistant' && m.tool_calls?.length);
    const callIds = asst!.tool_calls!.map(tc => tc.id).sort();
    const resultIds = toolMsgs.map(m => m.tool_call_id).sort();
    expect(resultIds).toEqual(callIds);
  });
});

/**
 * C3 live tool-arg streaming: a `tool_call_partial` event must surface as a live "running" tool
 * entry on the UI bus (so the call shows as it forms) WITHOUT being executed — only the final
 * authoritative `tool_call` runs the tool.
 */
describe('AgentLoop — live tool-arg streaming (tool_call_partial)', () => {
  it('emits a running tool_call for the partial without executing it', async () => {
    let execCount = 0;
    const registry = new ToolRegistry();
    registry.register({
      name: 'WriteFileTool', description: 'writes', schema: {},
      isDestructive: false, isConcurrencySafe: true,
      execute: async () => { execCount++; return 'OK'; },
    } as any);

    let call = 0;
    const mockLlm: LLMProvider = {
      async *chat(): AsyncGenerator<ChatEvent> {
        call++;
        if (call === 1) {
          yield { type: 'tool_call_partial', id: 'tc1', name: 'WriteFileTool', args: '{"path":"/tmp/' };
          yield { type: 'tool_call_partial', id: 'tc1', name: 'WriteFileTool', args: '{"path":"/tmp/x","content":"hi"}' };
          yield { type: 'tool_call', id: 'tc1', name: 'WriteFileTool', args: '{"path":"/tmp/x","content":"hi"}' };
          yield { type: 'done' };
        } else {
          yield { type: 'token', text: 'Done.' };
          yield { type: 'done' };
        }
      },
    };

    const seen: ToolCallEntry[] = [];
    const onCall = (c: ToolCallEntry) => seen.push(c);
    engineEvents.on('tool_call', onCall);
    try {
      const loop = new AgentLoop(mockLlm, registry, null as any);
      // eslint-disable-next-line no-empty
      for await (const _ of loop.execute([{ role: 'user', content: 'go' }], 'sys', { maxIterations: 2 })) {}
    } finally {
      engineEvents.off('tool_call', onCall);
    }

    // The partials surfaced as running entries (live activity) with the growing args...
    const running = seen.filter(c => c.id === 'tc1' && c.status === 'running');
    expect(running.length).toBeGreaterThanOrEqual(2);
    expect(running.some(c => c.input === '{"path":"/tmp/')).toBe(true);
    // ...and the tool executed exactly once (driven by the final tool_call, not the partials).
    expect(execCount).toBe(1);
  });
});

/**
 * A turn that produces nothing visible — no streamed text, no tool call, not pure filler
 * (e.g. a coding model that emitted only `reasoning_content` then ended empty, or a model
 * that went silent right after a tool result) must not leave the user staring at a stopped
 * spinner. The loop nudges once for a direct answer; bounded so it can't spin.
 */
describe('AgentLoop — recovers from a silent empty turn', () => {
  it('does not count tool commentary as a final answer after the retry stays empty', async () => {
    const tools = new ToolRegistry();
    tools.register({ name: 'InspectTool', description: 'inspect', schema: {}, isDestructive: false,
      isConcurrencySafe: true, execute: async () => 'inspected' });
    let calls = 0;
    const provider: LLMProvider = {
      async *chat() {
        if (++calls === 1) {
          yield { type: 'token', text: 'Checking the file.' };
          yield { type: 'tool_call', name: 'InspectTool', id: 'inspect', args: '{}' };
        }
        yield { type: 'done' };
      },
    };
    const failure = jest.fn();
    engineEvents.on('turn_failure', failure);
    let output = '';
    try {
      const loop = new AgentLoop(provider, tools);
      for await (const token of loop.execute([{ role: 'user', content: 'inspect' }], 'sys', { maxIterations: 4 })) output += token;
    } finally {
      engineEvents.off('turn_failure', failure);
    }
    expect(calls).toBe(3);
    expect(output).toContain('Checking the file.');
    expect(output).toContain('No response was produced');
    expect(failure).toHaveBeenCalledWith({ kind: 'empty_response' });
  });

  it('nudges once when a turn is completely empty, then completes', async () => {
    let call = 0;
    const systems: string[] = [];
    const mockLlm: LLMProvider = {
      async *chat(messages, options): AsyncGenerator<ChatEvent> {
        expect(messages.map(m => m.content)).toEqual(['do it']);
        systems.push(options?.system ?? '');
        call++;
        if (call === 1) {
          // Only reasoning, no visible content, no tool call — collapses to empty.
          yield { type: 'thinking', text: 'hmm let me think' };
          yield { type: 'done' };
        } else {
          yield { type: 'token', text: 'Here is the actual answer.' };
          yield { type: 'done' };
        }
      },
    };

    const loop = new AgentLoop(mockLlm, new ToolRegistry(), null as any);
    let out = '';
    for await (const t of loop.execute([{ role: 'user', content: 'do it' }], 'sys', { maxIterations: 5 })) {
      out += t;
    }

    expect(call).toBe(2); // nudged exactly once
    expect(out).toContain('Here is the actual answer.');
    expect(systems[0]).not.toContain('empty response');
    expect(systems[1]).toContain('empty response');
    expect(loop.messages.map(m => m.content)).toEqual(['do it', 'Here is the actual answer.']);
  });

  it.each([
    ['I will now call the search tool.', ''],
    ['', 'I will now call the search tool.'],
    ['Thead', ''],
    ['   ', '   '],
  ])('shares a single recovery attempt for %j then %j', async (first, second) => {
    let calls = 0;
    const loop = new AgentLoop({ async *chat() {
      const text = [first, second][calls++];
      if (text) yield { type: 'token', text };
      yield { type: 'done' };
    } }, new ToolRegistry());
    let output = '';
    for await (const token of loop.execute([{ role: 'user', content: 'inspect' }], 'sys', { maxIterations: 6 })) output += token;
    expect(calls).toBe(2);
    expect(output).toContain('No response was produced');
    expect(loop.messages.map(m => m.content)).toEqual(['inspect']);
  });

  it('reports an empty stop directly if there is no round left for recovery', async () => {
    let calls = 0;
    const loop = new AgentLoop({ async *chat() {
      calls++;
      yield { type: 'done' };
    } }, new ToolRegistry());
    let output = '';
    for await (const token of loop.execute([{ role: 'user', content: 'inspect' }], 'sys', { maxIterations: 1 })) output += token;
    expect(calls).toBe(1);
    expect(output).toContain('No response was produced');
    expect(loop.messages).toHaveLength(1);
  });

  it('expires recovery guidance after the next dispatch, even when it produces a tool call', async () => {
    const tools = new ToolRegistry();
    tools.register({ name: 'InspectTool', description: 'inspect', schema: {}, isDestructive: false,
      isConcurrencySafe: true, execute: async () => 'inspected' });
    const prompts: string[] = [];
    const loop = new AgentLoop({ async *chat(_messages, options) {
      prompts.push(options?.system ?? '');
      if (prompts.length === 2) yield { type: 'tool_call', name: 'InspectTool', id: 'inspect', args: '{}' };
      if (prompts.length === 3) yield { type: 'token', text: 'Inspection complete.' };
      yield { type: 'done' };
    } }, tools);
    for await (const token of loop.execute([{ role: 'user', content: 'inspect' }], 'sys', { maxIterations: 4 })) void token;
    expect(prompts.map(p => p.includes('empty response'))).toEqual([false, true, false]);
    expect(loop.messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
  });

  it('surfaces a visible note rather than dead silence if it stays empty', async () => {
    const mockLlm: LLMProvider = {
      async *chat(): AsyncGenerator<ChatEvent> {
        // Always empty — exhausts the single empty-turn retry.
        yield { type: 'done' };
      },
    };

    const loop = new AgentLoop(mockLlm, new ToolRegistry(), null as any);
    let out = '';
    for await (const t of loop.execute([{ role: 'user', content: 'do it' }], 'sys', { maxIterations: 5 })) {
      out += t;
    }

    // Never silent — the user gets a note explaining no response came back.
    expect(out).toContain('No response was produced');
  });
});

describe('AgentLoop — required operation tool activation', () => {
  it('retries a silent/refusal turn with the required tool instead of asking for plain text', async () => {
    const registry = new ToolRegistry();
    let executed = 0;
    registry.register({
      name: 'ComputerTool', description: 'desktop', schema: {},
      isDestructive: false, isConcurrencySafe: false,
      execute: async () => {
        executed++;
        return JSON.stringify({ ok: false, action: 'open', driver: 'bimax-computer-use', summary: 'permission denied' });
      },
    } as any);

    let call = 0;
    const seenSchemas: string[][] = [];
    const mockLlm: LLMProvider = {
      async *chat(messages: Message[], options?: any): AsyncGenerator<ChatEvent> {
        call++;
        seenSchemas.push((options?.tools || []).map((tool: any) => tool.name));
        if (call === 1) {
          yield { type: 'thinking', text: 'I cannot access personal apps' };
        } else if (call === 2) {
          expect(messages.some(message => message.role === 'user'
            && String(message.content).includes('[OPERATION ACTIVATION GATE]'))).toBe(true);
          yield { type: 'tool_call', id: 'open', name: 'ComputerTool', args: '{"action":"open","app":"Any App"}' };
        } else {
          yield { type: 'token', text: 'The operation is blocked by permission denial.' };
        }
        yield { type: 'done' };
      },
    };

    const loop = new AgentLoop(mockLlm, registry, null as any);
    let out = '';
    for await (const token of loop.execute(
      [{ role: 'user', content: 'operate the desktop' }],
      'system',
      {
        maxIterations: 4,
        contextMode: 'smart',
        requireTool: 'ComputerTool',
        toolNames: ['ComputerTool'],
        skipRepoMap: true,
      },
    )) out += token;

    expect(executed).toBe(1);
    expect(out).toBe('The operation is blocked by permission denial.');
    expect(out).not.toMatch(/cannot access personal apps/i);
    expect(seenSchemas.every(names => names.length === 1 && names[0] === 'ComputerTool')).toBe(true);
    expect(loop.messages.some(message => typeof message.content === 'string'
      && message.content.includes('empty response'))).toBe(false);
  });

  it('allows a preparatory checklist tool before the required operation tool', async () => {
    const registry = new ToolRegistry();
    const executed: string[] = [];
    for (const name of ['TodoWriteTool', 'ComputerTool']) {
      registry.register({
        name, description: name, schema: {}, isDestructive: false, isConcurrencySafe: false,
        execute: async () => {
          executed.push(name);
          return name === 'ComputerTool'
            ? JSON.stringify({ ok: false, driver: 'bimax-computer-use', summary: 'blocked' })
            : 'checklist created';
        },
      } as any);
    }

    let call = 0;
    const mockLlm: LLMProvider = {
      async *chat(): AsyncGenerator<ChatEvent> {
        call++;
        if (call === 1) yield { type: 'tool_call', id: 'todo', name: 'TodoWriteTool', args: '{}' };
        else if (call === 2) yield { type: 'tool_call', id: 'computer', name: 'ComputerTool', args: '{"action":"observe"}' };
        else yield { type: 'token', text: 'Blocked by the observed runtime state.' };
        yield { type: 'done' };
      },
    };

    const loop = new AgentLoop(mockLlm, registry, null as any);
    let out = '';
    for await (const token of loop.execute(
      [{ role: 'user', content: 'operate the desktop' }], 'system',
      { maxIterations: 4, requireTool: 'ComputerTool', toolNames: ['TodoWriteTool', 'ComputerTool'] },
    )) out += token;

    expect(executed).toEqual(['TodoWriteTool', 'ComputerTool']);
    expect(out).toBe('Blocked by the observed runtime state.');
  });
});

/**
 * Cooperative cancellation: when the front-end interrupts a turn, the loop must stop at the next
 * safe boundary — it must not start the next tool batch and must not begin another iteration.
 */
describe('AgentLoop — honors an AbortSignal', () => {
  it('does not execute tools once the signal is aborted mid-stream', async () => {
    let execCount = 0;
    const registry = new ToolRegistry();
    registry.register({
      name: 'WriteFileTool', description: 'writes', schema: {},
      isDestructive: false, isConcurrencySafe: true,
      execute: async () => { execCount++; return 'OK'; },
    } as any);

    const ctrl = new AbortController();
    const mockLlm: LLMProvider = {
      async *chat(): AsyncGenerator<ChatEvent> {
        // The user interrupts while the model is still streaming its tool-call turn.
        yield { type: 'token', text: 'starting…' };
        ctrl.abort();
        yield { type: 'tool_call', id: 'tc1', name: 'WriteFileTool', args: '{"path":"/tmp/x","content":"hi"}' };
        yield { type: 'done' };
      },
    };

    const loop = new AgentLoop(mockLlm, registry, null as any);
    let out = '';
    for await (const t of loop.execute([{ role: 'user', content: 'go' }], 'sys', { maxIterations: 5, signal: ctrl.signal })) {
      out += t;
    }

    // The turn stopped before the tool ran, and the loop didn't spin into another iteration.
    expect(execCount).toBe(0);
    expect(out).toContain('starting…');
  });

  it('ends a pending provider read on stop even if the transport ignores cancellation', async () => {
    const ctrl = new AbortController();
    let calls = 0;
    const loop = new AgentLoop({
      async *chat(): AsyncGenerator<ChatEvent> {
        calls++;
        setImmediate(() => ctrl.abort(new Error('user stopped')));
        yield await new Promise<ChatEvent>(() => {});
      },
    }, new ToolRegistry());
    const run = loop.execute([{ role: 'user', content: 'go' }], 'sys', { signal: ctrl.signal });
    await expect(run.next()).resolves.toMatchObject({ done: true });
    expect(calls).toBe(1);
  }, 2000);

  it('does not start a new iteration when aborted between turns', async () => {
    let calls = 0;
    const ctrl = new AbortController();
    const mockLlm: LLMProvider = {
      async *chat(): AsyncGenerator<ChatEvent> {
        calls++;
        ctrl.abort(); // abort right after the first turn's stream opens
        yield { type: 'token', text: 'partial' };
        yield { type: 'done' };
      },
    };

    const loop = new AgentLoop(mockLlm, new ToolRegistry(), null as any);
    // eslint-disable-next-line no-empty
    for await (const _ of loop.execute([{ role: 'user', content: 'go' }], 'sys', { maxIterations: 5, signal: ctrl.signal })) {}

    expect(calls).toBe(1); // never looped back for a second model call
  });
});

/**
 * A transient provider/model error (stalled stream, 5xx, one malformed tool-call
 * emission) must not kill the task: the loop discards the partial turn and re-asks,
 * up to a bound. Past the bound it surfaces the error instead of spinning.
 */
describe('AgentLoop — retries transient errors then gives up', () => {
  it('settles one Desktop stall and closes the unfinished request in model history', async () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_DESKTOP_ONE_MODEL: '1' });
    const prompt = 'Give me the HTML for an igloo.';
    const turns: Array<Array<{ role: string; content?: unknown }>> = [];
    const mockLlm: LLMProvider = {
      async *chat(messages): AsyncGenerator<ChatEvent> {
        turns.push(messages.slice());
        if (turns.length === 1) {
          yield { type: 'thinking', text: 'Planning the HTML.' };
          yield { type: 'error', message: 'The provider stream stalled', recoverable: true, kind: 'transient', stallPhase: 'mid-stream', retryAfterSecs: 0 };
        } else {
          yield { type: 'token', text: 'Hello again.' };
          yield { type: 'done' };
        }
      },
    };
    const loop = new AgentLoop(mockLlm, new ToolRegistry());
    const failed = jest.fn();
    engineEvents.on('turn_failure', failed);
    try {
      let first = '';
      for await (const chunk of loop.execute([{ role: 'user', content: prompt }], 'sys', { maxIterations: 5 })) first += chunk;
      expect(turns).toHaveLength(1);
      expect(failed).toHaveBeenCalledTimes(1);
      expect(first).toContain('The provider stream stalled');
      const next = [...loop.messages, { role: 'user' as const, content: 'hi' }];
      let second = '';
      for await (const chunk of loop.execute(next, 'sys', { maxIterations: 5 })) second += chunk;
      expect(turns[1].slice(-3)).toEqual([
        { role: 'user', content: prompt },
        { role: 'assistant', content: 'The provider stopped responding before I could finish this request.' },
        { role: 'user', content: 'hi' },
      ]);
      expect(second).toBe('Hello again.');
    } finally {
      engineEvents.off('turn_failure', failed);
      env.restore();
    }
  });

  it('re-asks after a transient error and completes on the next attempt', async () => {
    let call = 0;
    const mockLlm: LLMProvider = {
      async *chat(): AsyncGenerator<ChatEvent> {
        call++;
        if (call === 1) {
          yield { type: 'error', message: '400 Unterminated string', recoverable: true, kind: 'transient' };
        } else {
          yield { type: 'token', text: 'Recovered and answered.' };
          yield { type: 'done' };
        }
      },
    };

    const loop = new AgentLoop(mockLlm, new ToolRegistry(), null as any);
    const statuses: string[] = [];
    const onStatus = (s: string) => statuses.push(String(s));
    engineEvents.on('status', onStatus);
    let out = '';
    try {
      for await (const t of loop.execute([{ role: 'user', content: 'hi' }], 'sys', { maxIterations: 5 })) {
        out += t;
      }
    } finally {
      engineEvents.off('status', onStatus);
    }

    expect(call).toBe(2); // retried exactly once
    // Recovery is narrated on the status channel, NEVER into the answer stream — the reply must
    // read as one uninterrupted voice.
    expect(out).not.toContain('retrying');
    expect(statuses.some(s => /retrying in \d+s \(1\/2\)/.test(s))).toBe(true);
    expect(out).toContain('Recovered and answered.');
  });

  it('aborts after exhausting the transient retry budget', async () => {
    let call = 0;
    const mockLlm: LLMProvider = {
      async *chat(): AsyncGenerator<ChatEvent> {
        call++;
        yield { type: 'error', message: 'Stream read timeout', recoverable: true, kind: 'transient' };
      },
    };

    const loop = new AgentLoop(mockLlm, new ToolRegistry(), null as any);
    let out = '';
    const failed = jest.fn();
    engineEvents.on('turn_failure', failed);
    try {
      for await (const t of loop.execute([{ role: 'user', content: 'hi' }], 'sys', { maxIterations: 10 })) out += t;
    } finally {
      engineEvents.off('turn_failure', failed);
    }

    // Initial attempt + 2 retries, then the fatal surface — never an infinite spin.
    expect(call).toBe(3);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledWith({ kind: 'provider' });
    expect(out).toContain('The provider returned an error');
  });

  it('does not spend work rounds on rate limits or repeat the previous tool', async () => {
    const registry = new ToolRegistry();
    const execute = jest.fn(async () => 'ok');
    registry.register({ name: 'noop', description: 'no-op', schema: {},
      isDestructive: false, isConcurrencySafe: true, execute } as any);
    let calls = 0;
    const loop = new AgentLoop({ async *chat(): AsyncGenerator<ChatEvent> {
      const index = ++calls;
      if (index === 2) yield { type: 'tool_call', id: 'once', name: 'noop', args: '{}' };
      else if (index === 4) yield { type: 'token', text: 'Work completed.' };
      else yield { type: 'error', message: 'rate limited', status: 429, kind: 'transient', recoverable: true, retryAfterSecs: 0 };
    } }, registry);
    let answer = '';
    for await (const token of loop.execute([{ role: 'user', content: 'go' }], 'sys', { maxIterations: 2 })) answer += token;
    expect(answer).toContain('Work completed.');
    expect(calls).toBe(4);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('resets the transient budget after a clean turn — survives blips across a long run', async () => {
    // A noop tool keeps the loop iterating (a content-only turn would end execute()).
    const registry = new ToolRegistry();
    registry.register({
      name: 'noop', description: 'no-op', schema: {},
      isDestructive: false, isConcurrencySafe: true, execute: async () => 'ok',
    } as any);

    // transient → tool → transient → tool → transient → answer. With a LIFETIME budget of 2 the third
    // blip would exhaust it and surface "API Error". With a CONSECUTIVE budget (reset on each clean
    // turn) every blip is retry 1/2 and the run completes — the behavior a day-long loop needs.
    const script: ChatEvent[][] = [
      [{ type: 'error', message: 'blip 1', recoverable: true, kind: 'transient' }],
      [{ type: 'tool_call', id: 't1', name: 'noop', args: '{}' }],
      [{ type: 'error', message: 'blip 2', recoverable: true, kind: 'transient' }],
      [{ type: 'tool_call', id: 't2', name: 'noop', args: '{}' }],
      [{ type: 'error', message: 'blip 3', recoverable: true, kind: 'transient' }],
      [{ type: 'token', text: 'Done after surviving 3 blips.' }, { type: 'done' }],
    ];
    let call = 0;
    const mockLlm: LLMProvider = {
      async *chat(): AsyncGenerator<ChatEvent> {
        const events = script[Math.min(call, script.length - 1)];
        call++;
        for (const e of events) yield e;
      },
    };

    const loop = new AgentLoop(mockLlm, registry, null as any);
    let out = '';
    for await (const t of loop.execute([{ role: 'user', content: 'go' }], 'sys', { maxIterations: 20 })) {
      out += t;
    }

    expect(out).toContain('Done after surviving 3 blips.');
    expect(out).not.toContain('provider returned an error');
  }, 15000); // 3 transient backoffs (~1s each) of real wait
});


it('interrupts a 30-second provider backoff without another model request', async () => {
  const controller = new AbortController();
  let calls = 0;
  const llm: LLMProvider = { async *chat(): AsyncGenerator<ChatEvent> {
    calls++;
    yield { type: 'error', message: 'rate limit', kind: 'transient', recoverable: true, retryAfterSecs: 30 };
  } };
  const onStatus = (status: string) => {
    if (status.includes('retrying in')) setImmediate(() => controller.abort());
  };
  engineEvents.on('status', onStatus);
  try {
    const loop = new AgentLoop(llm, new ToolRegistry(), null as any);
    for await (const _ of loop.execute([{ role: 'user', content: 'test' }], 'sys', {
      signal: controller.signal, maxIterations: 3,
    })) { /* drain */ }
    expect(controller.signal.aborted).toBe(true);
    expect(calls).toBe(1);
  } finally { engineEvents.off('status', onStatus); }
}, 1500);

it('retries a pre-header stall on desktop with the same request and no tool replay', async () => {
  const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_DESKTOP_ONE_MODEL: '1' });
  const requests: unknown[] = [];
  const loop = new AgentLoop({
    async *chat(messages): AsyncGenerator<ChatEvent> {
      requests.push(messages.slice());
      if (requests.length === 1) {
        yield { type: 'error', message: 'no headers', recoverable: true, kind: 'transient', stallPhase: 'response headers', retryAfterSecs: 0 };
        return;
      }
      yield { type: 'token', text: 'Recovered.' };
      yield { type: 'done' };
    },
  }, new ToolRegistry());
  try {
    let reply = '';
    for await (const token of loop.execute([{ role: 'user', content: 'hello' }], 'sys', { maxIterations: 5 })) reply += token;
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(reply).toContain('Recovered.');
  } finally { env.restore(); }
});

it('preserves a long 429 deadline instead of shortening it when rotating keys', async () => {
  const stop = new AbortController();
  const waits: string[] = [];
  const listen = (status: string) => {
    if (status.includes('retrying in')) { waits.push(status); stop.abort(); }
  };
  engineEvents.on('status', listen);
  try {
    const loop = new AgentLoop({ async *chat(): AsyncGenerator<ChatEvent> {
      yield { type: 'error', message: 'limited', status: 429, recoverable: true, kind: 'transient', retryAfterSecs: 60 };
    } }, new ToolRegistry());
    for await (const _ of loop.execute([{ role: 'user', content: 'go' }], 'sys', { signal: stop.signal })) { /* drain */ }
    expect(waits).toEqual([expect.stringContaining('retrying in 60s')]);
  } finally { engineEvents.off('status', listen); }
}, 2000);

it('stops rather than dispatching early when Retry-After exceeds the wait budget', async () => {
  let requests = 0;
  const loop = new AgentLoop({ async *chat(): AsyncGenerator<ChatEvent> {
    requests++;
    yield { type: 'error', message: 'limited', status: 429, recoverable: true, kind: 'transient', retryAfterSecs: 600 };
  } }, new ToolRegistry());
  let out = '';
  for await (const token of loop.execute([{ role: 'user', content: 'go' }], 'sys')) out += token;
  expect(requests).toBe(1);
  expect(out).toContain('600 seconds');
}, 2000);

it('reserves one tool-free result after sustained full-pool throttling without replaying work', async () => {
  const { RunState } = await import('../core/agent.run.state');
  const timers = require('node:timers/promises');
  const sleep = jest.spyOn(timers,'setTimeout').mockResolvedValue(undefined as never);
  const seen = jest.spyOn(RunState.prototype,'hasInspectedSources','get').mockReturnValue(true);
  const registry = new ToolRegistry();
  const execute = jest.fn(async ()=>'observed');
  registry.register({name:'Inspect',description:'Read',schema:{},isDestructive:false,isConcurrencySafe:true,execute});
  let calls = 0;
  const loop = new AgentLoop({async *chat(_messages, options): AsyncGenerator<ChatEvent> {
    if (++calls===1) yield {type:'tool_call',name:'Inspect',id:'once',args:'{}'};
    else if (calls<=4) yield {type:'error',status:429,kind:'transient',message:'limited',poolExhausted:true,recoverable:true,retryAfterSecs:60};
    else {
      expect(options?.tools).toEqual([]);
      yield {type:'token',text:'The observations are available.'};
    }
    yield {type:'done'};
  }},registry);
  try {
    let answer = '';
    for await(const token of loop.execute([{role:'user',content:'Review the example'}],'sys',{maxIterations:2})) answer+=token;
    expect(answer).toBe('The observations are available.');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls.map(([ms])=>ms)).toEqual([60000,60000,60000]);
  } finally { seen.mockRestore(); sleep.mockRestore(); }
});

it('limits consecutive no-header stalls without retrying on every available key', async () => {
  const env = jest.replaceProperty(process, 'env', { ...process.env, BIMAX_DESKTOP_ONE_MODEL: '1' });
  try {
    const waits: number[] = [];
    const loop = new AgentLoop({
      async *chat(_messages,options): AsyncGenerator<ChatEvent> {
        waits.push(options?.headerWaitMs ?? -1);
        yield { type:'error', message:'headers unavailable', recoverable:true, kind:'transient',
          stallPhase:'response headers', waitedMs:40000, headerLimitMs:120000, retryAfterSecs:0 };
      },
    }, new ToolRegistry());
    let reply = '';
    for await (const token of loop.execute([{role:'user',content:'hello'}],'sys',{maxIterations:8})) reply += token;
    expect(waits).toEqual([0,40000]);
    expect(reply).toContain('80s across 2 attempts');
  } finally { env.restore(); }
});

describe('socket loss during generation', () => {
  const disconnect = { type: 'error', status: 0, message: 'terminated', recoverable: true, kind: 'transient',
    retryAfterSecs: 0, streamInterrupted: 'during_generation' } as const;

  it('retries only the unfinished exchange, keeping the earlier tool receipt and dropping its broken draft', async () => {
    const registry = new ToolRegistry();
    const execute = jest.fn(async () => 'current value');
    registry.register({ name: 'Inspect', description: 'Look', schema: {}, isDestructive: false, isConcurrencySafe: true, execute });
    const turns: Message[][] = [];
    const loop = new AgentLoop({ async *chat(messages) {
      turns.push(messages.slice());
      if (turns.length === 1) yield { type: 'tool_call', id: 'read1', name: 'Inspect', args: '{}' };
      else if (turns.length === 2) {
        yield { type: 'token', text: 'Frag' };
        yield disconnect;
        return;
      } else yield { type: 'token', text: 'The final answer.' };
      yield { type: 'done' };
    } }, registry);
    let out = '';
    for await (const token of loop.execute([{ role: 'user', content: 'Check the setting' }], 'sys', { maxIterations: 2 })) out += token;
    expect(execute).toHaveBeenCalledTimes(1);
    expect(turns).toHaveLength(3);
    expect(turns[2]).toEqual(turns[1]);
    expect(out).toBe('The final answer.');
  });

  it.each([true, false])('bounds repeats with a retractable draft = %s', async retractable => {
    const discard = jest.fn();
    let requests = 0;
    const loop = new AgentLoop({ async *chat() {
      requests++;
      yield { type: 'token', text: 'Already streamed words' };
      yield disconnect;
    } }, new ToolRegistry());
    const run = loop.execute([{ role: 'user', content: 'Check' }], 'sys',
      { maxIterations: 5, onTextBoundary: retractable ? discard : undefined });
    let out = '';
    for await (const token of run) out += token;
    expect(out).toContain('terminated');
    expect(requests).toBe(retractable ? 2 : 1);
    expect(discard).toHaveBeenCalledTimes(retractable ? 1 : 0);
  });
});
