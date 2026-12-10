import path from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connectAndRegister, openClient } from '../mcp/client';
import type { IGovernor } from '../core/interfaces';
import { ToolRegistry } from '../tools/tool.registry';

const { Client } = require('@modelcontextprotocol/client');
const { StdioClientTransport } = require('@modelcontextprotocol/client/stdio');
const { Server: LegacyServer } = require('@modelcontextprotocol/sdk/server/index.js');
const { SSEServerTransport } = require('@modelcontextprotocol/sdk/server/sse.js');
const { ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const fixtures = path.join(__dirname, 'fixtures');

test('the official v2 server supports a pinned modern handshake and tool call', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [path.join(fixtures, 'mcp-v2-server.cjs')], stderr: 'pipe',
  });
  const client = new Client({ name: 'bimax-trial', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  try {
    await client.connect(transport, { timeout: 5000 });
    expect((await client.listTools()).tools.map((tool: { name: string }) => tool.name)).toEqual(['inventory_summary']);
    expect((await client.callTool({ name: 'inventory_summary', arguments: {} })).content)
      .toEqual([{ type: 'text', text: 'fixture inventory: 3' }]);
  } finally { await client.close(); }
});

test('Bimax can call a v2 server while retaining its approval gate', async () => {
  const registry = new ToolRegistry();
  const approve = jest.fn().mockRejectedValueOnce(new Error('Fixture approval declined')).mockResolvedValue(undefined);
  const governor = { approveTaskExecution: approve } as unknown as IGovernor;
  const toolName = 'mcp__v2-fixture__inventory_summary';
  const connection = await connectAndRegister({
    name: 'v2-fixture', command: process.execPath, args: [path.join(fixtures, 'mcp-v2-server.cjs')],
    approvedTools: [toolName],
  }, registry, governor);
  try {
    expect(connection?.toolNames).toEqual([toolName]);
    const tool = registry.getTool(toolName)!;
    await expect(tool.execute({}, {})).rejects.toThrow('Fixture approval declined');
    expect(await tool.execute({}, {})).toBe('fixture inventory: 3');
    expect(approve).toHaveBeenCalledTimes(2);
  } finally { await connection?.dispose?.(); }
  expect(registry.getTool(toolName)).toBeUndefined();
});

test('Bimax falls back from Streamable HTTP to a legacy SSE-only server', async () => {
  const upstream = new LegacyServer({ name: 'legacy-fixture', version: '1.0.0' }, { capabilities: { tools: {} } });
  upstream.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{ name: 'legacy_list', inputSchema: { type: 'object', properties: {} } }],
  }));
  let stream: InstanceType<typeof SSEServerTransport> | undefined;
  const seen: string[] = [];
  const http = createServer(async (request, response) => {
    seen.push(request.method!);
    if (request.method === 'GET' && request.url === '/sse') {
      stream = new SSEServerTransport('/messages', response);
      await upstream.connect(stream);
    } else if (request.method === 'POST' && request.url?.startsWith('/messages?') && stream) {
      await stream.handlePostMessage(request, response);
    } else response.writeHead(405).end();
  });
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  const port = (http.address() as AddressInfo).port;
  let client: Awaited<ReturnType<typeof openClient>>;
  try {
    client = await openClient({ name: 'old-http-fixture', url: `http://127.0.0.1:${port}/sse` });
    expect((await client.listTools()).tools.map((tool: { name: string }) => tool.name)).toEqual(['legacy_list']);
    expect(seen.slice(0, 3)).toEqual(['POST', 'GET', 'POST']);
  } finally {
    await client?.close();
    await upstream.close();
    http.closeAllConnections();
    await new Promise<void>(resolve => http.close(() => resolve()));
  }
});
