/* global Buffer, Request, TextDecoder, URL, module, process, require */
// Opt-in, benchmark worker only. No proxy, credential lookup, or production logger.
// A trace contains project source. Keep its directory private and outside the checkout.
'use strict';

function modelTrace(directory, providerOrigin, secrets = []) {
  const fs = require('node:fs');
  const path = require('node:path');
  const origin = new URL(providerOrigin).origin;
  fs.mkdirSync(directory, { mode: 0o700 });
  const base = globalThis.fetch;
  // Track the network stages observed by Node, even on a pre-header timeout.
  // Bind to the fetch's async scope. Never save sockets, headers or raw events.
  const { AsyncLocalStorage } = require('node:async_hooks');
  const phases = new AsyncLocalStorage();
  const channels = require('node:diagnostics_channel');
  const listeners = [];
  for (const [event, key] of Object.entries({
    'client:connected': 'connectedMs', 'client:sendHeaders': 'sendingMs',
    'request:bodySent': 'sentMs', 'request:headers': 'receivedMs',
  })) {
    const channel = channels.channel('undici:' + event);
    const listener = () => {
      const call = phases.getStore();
      if (call) call.timing[key] ??= Date.now() - call.start;
    };
    channel.subscribe(listener);
    listeners.push(() => channel.unsubscribe(listener));
  }
  let sequence = 0;
  const pending = new Set();
  const hidden = /^(?:thinking|thoughts?|reasoning(?:_content|_details|_text)?|encrypted_content|signature|logprobs)$/i;
  const credential = /^(authorization|api[-_]?key|password|access_token|cookie|set-cookie|private[_-]?key)$/i;

  function sanitize(text) {
    for (const key of secrets) if (key) text = text.replaceAll(key, '[redacted]');
    return text.replace(/<(?:think|thinking|reasoning)>[\s\S]*?(?:<\/(?:think|thinking|reasoning)>|$)/gi, '[omitted]')
      .replace(/\b(?:nvapi-|sk-|gh[pousr]_|github_pat_)[\w-]{16,}/g, '[redacted]')
      .replace(/\bBearer\s+[a-z0-9._~+/-]{10,}=*/gi, 'Bearer [redacted]')
      .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/g, '[redacted]');
  }
  function clean(key, value) {
    if (hidden.test(key)) {
      // Keep the public effort setting without also retaining private output.
      return key === 'reasoning' && typeof value?.effort === 'string'
        ? { effort: value.effort } : undefined;
    }
    if (credential.test(key)) return '[redacted]';
    return typeof value === 'string' ? sanitize(value) : value;
  }
  function save(id, part, value) {
    const name = String(id).padStart(3, '0') + '.' + part + '.json';
    fs.writeFileSync(path.join(directory, name), JSON.stringify(value, clean, 2) + '\n',
      { mode: 0o600, flag: 'wx' });
  }
  function streamRecord(frames) {
    const choices = new Map();
    const timing = [];
    let usage;
    let model;
    let invalid = 0;
    let done = false;
    for (const { ms, data } of frames) {
      if (data === '[DONE]') { done = true; continue; }
      let event;
      try { event = JSON.parse(data); } catch { invalid++; continue; }
      model ??= event.model;
      if (event.usage) usage = event.usage;
      if (event.error) timing.push({ ms, error: event.error });
      for (const choice of event.choices || []) {
        const index = choice.index ?? 0;
        const out = choices.get(index) || { index, content: '', tool_calls: [] };
        choices.set(index, out);
        const delta = choice.delta || choice.message || {};
        const tick = { ms, index };
        if (typeof delta.content === 'string' && delta.content) {
          out.content += delta.content;
          tick.textEnd = out.content.length;
        }
        if (delta.role) out.role = delta.role;
        for (const tool of delta.tool_calls || []) {
          const pos = tool.index ?? 0;
          const call = out.tool_calls[pos] ??= { function: { name: '', arguments: '' } };
          if (tool.id) call.id = tool.id;
          if (tool.type) call.type = tool.type;
          call.function.name += tool.function?.name || '';
          call.function.arguments += tool.function?.arguments || '';
          (tick.tools ??= []).push({ pos, nameEnd: call.function.name.length, argsEnd: call.function.arguments.length });
        }
        if (choice.finish_reason) out.finish_reason = tick.finish = choice.finish_reason;
        if (Object.keys(tick).length > 2) timing.push(tick);
      }
    }
    // Redact after reassembly so a credential split between chunks cannot leak.
    // Byte data and hidden channels are never copied into the saved timeline.
    for (const item of choices.values()) {
      if (sanitize(item.content) !== item.content ||
          item.tool_calls.some(c => c && sanitize(c.function.arguments) !== c.function.arguments)) {
        item.offsetsBeforeRedaction = true;
      }
    }
    return { model, choices: [...choices.values()], usage, timing, invalid, done };
  }
  async function capture(response, start, id, headersMs, transport) {
    const stream = /text\/event-stream/i.test(response.headers.get('content-type') || '');
    const frames = [];
    const decoder = new TextDecoder();
    let buffer = '';
    let interrupted = false;
    function consume(last) {
      if (!stream) return;
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = last ? '' : blocks.pop();
      for (const block of blocks) {
        const data = block.split(/\r?\n/).filter(x => x.startsWith('data:'))
          .map(x => x.slice(5).trimStart()).join('\n');
        if (data) frames.push({ ms: Date.now() - start, data });
      }
    }
    try {
      if (response.body) for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        consume(false);
      }
    } catch { interrupted = true; }
    buffer += decoder.decode();
    consume(true);
    const result = { status: response.status, headersMs, transport, elapsedMs: Date.now() - start, interrupted };
    if (stream) result.stream = streamRecord(frames);
    else {
      try { result.body = JSON.parse(buffer); } catch { result.unparsedBytes = Buffer.byteLength(buffer); }
    }
    save(id, 'response', result);
  }
  globalThis.fetch = async function traced(input, init) {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== origin || !url.pathname.endsWith('/chat/completions')) return base(input, init);
    const start = Date.now();
    const id = ++sequence;
    const data = init?.body ?? (input instanceof Request ? await input.clone().text() : '');
    let body;
    try { body = JSON.parse(data); } catch { throw new Error('Trace requires a JSON completion request'); }
    save(id, 'request', { start, bytes: Buffer.byteLength(data), body });
    if (body.tools?.some(tool => /spawnsubagent/i.test(tool.function?.name))) {
      throw new Error('Solo benchmark exposed delegation');
    }
    let response;
    const transport = {};
    try { response = await phases.run({start, timing:transport}, () => base(input, init)); }
    catch (err) {
      save(id, 'response', { transport, elapsedMs: Date.now() - start, error: err.name, code: err.cause?.code });
      throw err;
    }
    const task = capture(response.clone(), start, id, Date.now() - start, transport);
    pending.add(task);
    task.then(() => pending.delete(task), () => { process.exitCode = 1; });
    return response;
  };
  return async () => {
    globalThis.fetch = base;
    for (const unsubscribe of listeners) unsubscribe();
    await Promise.all(pending);
  };
}
module.exports = { modelTrace };
