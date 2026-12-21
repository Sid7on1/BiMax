// The SDK's exports maps are unavailable to classic TS module resolution.
// Bundle both CJS entry points together to preserve constructor identity.
/* eslint-disable @typescript-eslint/no-require-imports */
export const { Client, StreamableHTTPClientTransport, SSEClientTransport, UnauthorizedError } = require('@modelcontextprotocol/client');
export const { StdioClientTransport } = require('@modelcontextprotocol/client/stdio');
