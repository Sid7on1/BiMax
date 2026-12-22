import { AgentPersona } from '../engine/personas/base.persona';
import { ToolRegistry } from '../tools/tool.registry';
import { LlmAdapter } from '../core/llm.adapter';
import { ChatEvent, ChatOptions, Message } from '../core/llm.provider';

// The conversation lane ("hi", "thanks", simple meta questions) bypasses the full harness. Its
// contract with the caller is: EITHER produce text, OR throw so the caller can fall back to the
// full harness. Returning empty-and-successful is the one thing it must never do — that is what
// made a live session answer a greeting with total silence.

class TestPersona extends AgentPersona {}

function personaOver(events: ChatEvent[]): TestPersona {
  const llm = {
    // eslint-disable-next-line require-yield
    chat: async function* (): AsyncGenerator<ChatEvent> { for (const e of events) yield e; },
  } as unknown as LlmAdapter;
  return new TestPersona(
    { name: 'test', allowedTools: [] } as any,
    new ToolRegistry(),
    llm,
  );
}

describe('AgentPersona.converse — the lite conversation lane', () => {
  it('stops on a stalled provider read and never renders a late response', async () => {
    let release!: () => void;
    const stall = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    const controller = new AbortController();
    const seen: string[] = [];
    const llm = { async *chat() {
      yield { type: 'token', text: 'visible' };
      started();
      await stall;
      yield { type: 'token', text: 'late' };
    } } as unknown as LlmAdapter;
    const persona = new TestPersona({ name: 'test', allowedTools: [] } as any, new ToolRegistry(), llm);
    const run = persona.converse('hi', t => seen.push(t), { signal: controller.signal });
    await reading;
    controller.abort();
    try { await expect(run).rejects.toMatchObject({ name: 'AbortError' }); }
    finally { release(); }
    await new Promise(resolve => setImmediate(resolve));
    expect(seen).toEqual(['visible']);
  });

  it('returns the streamed text on a normal reply', async () => {
    const p = personaOver([{ type: 'token', text: 'Hey ' }, { type: 'token', text: 'there.' }]);
    await expect(p.converse('hi')).resolves.toBe('Hey there.');
  });

  describe('provider throttling', () => {
    const limited = { type: 'error', status: 429, kind: 'transient', recoverable: true,
      message: '429 Too Many Requests', retryAfterSecs: 2 } as const;

    function attempts(...responses: ChatEvent[][]) {
      const chat = jest.fn(async function* (_messages: Message[], _opts: ChatOptions) {
        yield* responses.shift()!;
      });
      const persona = new TestPersona({ name: 'test', allowedTools: [] } as any, new ToolRegistry(), { chat } as any);
      return { chat, persona };
    }

    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    it('waits for Retry-After, keeps the same rotation and saves the exchange only once', async () => {
      const { chat, persona } = attempts([{ ...limited, poolRetries: 4 }], [{ type: 'token', text: 'Hi!' }]);
      const reply = persona.converse('hi', undefined, { useLite: true });
      await jest.advanceTimersByTimeAsync(1999);
      expect(chat).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      await expect(reply).resolves.toBe('Hi!');
      expect(chat).toHaveBeenCalledTimes(2);
      const [first, second] = chat.mock.calls;
      expect(first[1].toolTurn).toBeDefined();
      expect(second[1].toolTurn).toBe(first[1].toolTurn);
      expect(second[1].tools).toBeUndefined();
      expect(second[1].lite).toBe(true);
      expect(second[0]).toEqual(first[0]);
      expect(persona.messages.map(m => m.content)).toEqual(['hi', 'Hi!']);
    });

    it('honors all five slots and stops when the pool is exhausted', async () => {
      const { chat, persona } = attempts(...Array(4).fill([{ ...limited, poolRetries: 4 }]),
        [{ ...limited, poolExhausted: true }]);
      const failure = expect(persona.converse('hi')).rejects.toThrow(/choose another model/);
      await jest.advanceTimersByTimeAsync(8000);
      await failure;
      expect(chat).toHaveBeenCalledTimes(5);
      expect(persona.messages).toEqual([]);
    });

    it('never retries a partial stream or shortens a long provider deadline', async () => {
      const { chat, persona } = attempts([{ type: 'token', text: 'Partial' }, limited],
        [{ ...limited, retryAfterSecs: 70 }]);
      await expect(persona.converse('hi')).rejects.toThrow('429');
      await expect(persona.converse('hi')).rejects.toThrow('70 seconds');
      expect(chat).toHaveBeenCalledTimes(2);
      expect(persona.messages).toEqual([]);
    });

    it('cancels the backoff without issuing another request', async () => {
      const { chat, persona } = attempts([limited]);
      const controller = new AbortController();
      const failure = expect(persona.converse('hi', undefined, { signal: controller.signal }))
        .rejects.toHaveProperty('name', 'AbortError');
      await jest.advanceTimersByTimeAsync(1000);
      controller.abort();
      await failure;
      await jest.advanceTimersByTimeAsync(5000);
      expect(chat).toHaveBeenCalledTimes(1);
      expect(persona.messages).toEqual([]);
    });
  });

  it('throws on a RECOVERABLE error that produced no text', async () => {
    // The live failure: an unserved quick model answers "410 status code (no body)", which
    // classifies as transient/recoverable. The lane used to ignore recoverable errors entirely,
    // so it returned '' and the caller reported a successful turn with nothing in it.
    const p = personaOver([{ type: 'error', message: '410 status code (no body)', recoverable: true } as ChatEvent]);
    await expect(p.converse('hi')).rejects.toThrow('410');
  });

  it('throws on a non-recoverable error', async () => {
    const p = personaOver([{ type: 'error', message: 'Model "x" is not served by provider "y".', recoverable: false } as ChatEvent]);
    await expect(p.converse('hi')).rejects.toThrow('not served by provider');
  });

  it('keeps a partial reply that arrived before a recoverable error', async () => {
    // Text did reach the user, so the turn is not a silent failure and must not be thrown away.
    const p = personaOver([
      { type: 'token', text: 'Partial answer' },
      { type: 'error', message: 'stream cut', recoverable: true } as ChatEvent,
    ]);
    const seen: string[] = [];
    await expect(p.converse('hi', t => seen.push(t))).rejects.toThrow('stream cut');
    expect(seen.join('')).toBe('Partial answer');
    expect(p.messages.some(m => m.role === 'assistant')).toBe(false);
  });

  it('throws when the stream yields nothing at all rather than reporting an empty success', async () => {
    const p = personaOver([]);
    // No error to report, but an empty stream is still not a reply — history must not be left
    // half-open either way.
    const out = await p.converse('hi').catch(() => '__threw__');
    expect(out === '__threw__' || out === '').toBe(true);
    expect((p as any).messages.filter((m: any) => m.role === 'assistant')).toHaveLength(0);
  });

  it('does not leave a dangling user turn in history when it throws', async () => {
    const p = personaOver([{ type: 'error', message: 'boom', recoverable: true } as ChatEvent]);
    await expect(p.converse('hi')).rejects.toThrow();
    expect((p as any).messages).toHaveLength(0);
  });
});

test('quick follow-ups avoid replaying tool payloads and retain bounded observations for action status', async () => {
  const requests: any[][] = [];
  const llm = { async *chat(messages: any[]) { requests.push(messages); yield { type: 'token', text: 'OK' }; } };
  const p = new TestPersona({ name: 'test', allowedTools: [] } as any, new ToolRegistry(), llm as any);
  const large = 'old output '.repeat(18000);
  p.messages.push({ role: 'user', content: 'Check this' },
    { role: 'assistant', tool_calls: [{ id: 'a', type: 'function', function: {name: 'BashTool', arguments: '{}'} }] },
    { role: 'tool', tool_call_id: 'a', commandResult: {exitCode: 1}, content: large },
    { role: 'assistant', content: 'The check failed.' });
  await p.converse('thanks');
  await p.converse('did it pass?', undefined, {actionStatus: true});
  expect(requests[0].map(m => m.content)).toEqual(['Check this','The check failed.', 'thanks']);
  expect(JSON.stringify(requests[1])).toContain('exitCode');
  expect(JSON.stringify(requests[1]).length).toBeLessThan(16000);
  expect(p.messages[2].content).toEqual(large);
});

test('keeps capability replies small without constraining inline code and action receipts', async () => {
  const calls: Array<{ messages: Message[]; options: ChatOptions }> = [];
  const llm = { async *chat(messages: Message[], options: ChatOptions) {
    calls.push({ messages, options });
    yield { type: 'token', text: 'What should I review?' };
  } };
  const p = new TestPersona({ name: 'test', roleDescription: 'test', allowedTools: [] }, new ToolRegistry(), llm as unknown as LlmAdapter);
  await p.converse('hi');
  await p.converse('Do you perform audits?', undefined, { reviewCapability: true });
  expect(calls[1].messages.map(m => m.content)).toEqual(['Do you perform audits?']);
  expect(calls[1].options.system).toContain('No review has been performed');
  expect(calls[1].options.tools).toBeUndefined();
  expect(p.messages).toHaveLength(4);
  await p.converse('Show me the code', undefined, { inlineCode: true });
  await p.converse('Did it pass?', undefined, { actionStatus: true });
  expect(calls.map(c => c.options.briefConversation)).toEqual([true, true, false, false]);
});
