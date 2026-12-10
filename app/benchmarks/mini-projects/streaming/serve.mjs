import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';

const model = 'bimax-stream-fixture';
const ending = 'B I M A X STREAM COMPLETE';
const answer = [
  ...Array.from({ length: 20 }, (_, index) => `## Shelf ${index + 1}

Keep a record of the book, borrower, due date, and current shelf. Reserve a book only after the current borrower returns it. The checkout record is separate from the catalog so the title and author stay available between loans. Make the return routine safe to repeat, and check the exact identifier before changing a status.

| Field | Example |
| --- | --- |
| Shelf | ${index + 1} |
| Status | Available |

\`\`\`js
const shelf = ${index + 1};
const available = (loan) => loan == null;
\`\`\``),
  ending,
].join('\n\n');

const chunks = answer.match(/[\s\S]{1,76}/g);
const server = createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/v1/models') {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ data: [{ id: model, object: 'model' }] }));
    return;
  }
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    response.writeHead(404).end();
    return;
  }
  let raw = '';
  let input;
  try {
    for await (const part of request) {
      raw += part;
      if (raw.length > 128_000) throw new Error('Request too large');
    }
    input = JSON.parse(raw);
  } catch {
    response.writeHead(400).end();
    return;
  }
  const title = /^You name conversations\./.test(String(input.messages?.find(item => item.role === 'system')?.content));
  const output = title ? 'Streaming fixture' : answer;
  const frame = (delta, finish_reason = null) => ({
    id: 'stream-fixture', object: 'chat.completion.chunk', model: input.model,
    choices: [{ index: 0, delta, finish_reason }],
  });
  if (!input.stream) {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ model, choices: [{ index: 0, message: { role: 'assistant', content: output }, finish_reason: 'stop' }] }));
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const send = value => response.write(`data: ${JSON.stringify(value)}\n\n`);
  for (const [index, content] of (title ? [output] : chunks).entries()) {
    if (response.destroyed) return;
    if (!title && (index === 13 || index === 69)) await wait(1200);
    if (response.destroyed) return;
    send(frame({ content }));
    await wait(index % 5 === 0 ? 95 : 22);
  }
  if (!response.destroyed) {
    send(frame({}, 'stop'));
    response.end('data: [DONE]\n\n');
  }
});

server.listen(Number(process.argv[2] || 0), '127.0.0.1', () => {
  console.log(JSON.stringify({ endpoint: `http://127.0.0.1:${server.address().port}/v1`, model, expectedCharacters: answer.length, ending }));
});
