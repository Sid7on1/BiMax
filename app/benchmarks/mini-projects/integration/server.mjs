import { createInterface } from 'node:readline';

const input = createInterface({ input: process.stdin });
const tool = {
  name: 'inventory_summary',
  description: 'Return the fixed sample inventory total and state.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

for await (const line of input) {
  let request;
  try { request = JSON.parse(line); } catch { continue; }
  if (request.id === undefined) continue;
  let result;
  switch (request.method) {
    case 'initialize':
      result = { protocolVersion: request.params?.protocolVersion ?? '2025-11-25',
        serverInfo: { name: 'catalog-fixture', version: '1.0.0' }, capabilities: { tools: {} } };
      break;
    case 'ping':
      result = {};
      break;
    case 'tools/list':
      result = { tools: [tool] };
      break;
    case 'tools/call':
      if (request.params?.name === tool.name) {
        result = { content: [{ type: 'text', text: JSON.stringify({ total: 3, status: 'available' }) }] };
      }
      break;
  }
  const reply = result ? { result } : { error: { code: -32601, message: 'Unknown fixture method' } };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...reply }) + '\n');
}
