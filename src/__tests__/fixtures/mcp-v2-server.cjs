const { McpServer } = require('@modelcontextprotocol/server');
const { serveStdio } = require('@modelcontextprotocol/server/stdio');

serveStdio(() => {
  const server = new McpServer({ name: 'bimax-v2-fixture', version: '1.0.0' });
  server.registerTool('inventory_summary', { description: 'Read the fixture inventory total.' }, async () => ({
    content: [{ type: 'text', text: 'fixture inventory: 3' }],
  }));
  return server;
});
