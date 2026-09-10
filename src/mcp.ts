#!/usr/bin/env node
/**
 * MCP server over stdio (design §8.4, plan P3). `dist/mcp.js` is what
 * `claude mcp add trainything -- npx -y trainything mcp` ends up running.
 *
 * quiet-warnings must be first: it installs the node:sqlite warning filter
 * before anything can load node:sqlite.
 */
import './infra/quiet-warnings.js';
import { runMcpServer } from './mcp/server.js';

runMcpServer().catch((err: unknown) => {
  process.stderr.write(`trainything mcp: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
