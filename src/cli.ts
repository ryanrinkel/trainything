#!/usr/bin/env node
// Must come first: installs the node:sqlite ExperimentalWarning filter before
// any module that loads node:sqlite.
import './infra/quiet-warnings.js';

import { defineCommand, runMain } from 'citty';
import { version } from './infra/version.js';

const serve = defineCommand({
  meta: { name: 'serve', description: 'Run the TrainyThing server' },
  args: {
    port: { type: 'string', description: 'Port to listen on', default: '4747' },
    bind: { type: 'string', description: 'Address to bind', default: '127.0.0.1' },
    daemon: { type: 'boolean', description: 'Run detached in the background', default: false },
  },
  async run({ args }) {
    const port = Number.parseInt(args.port, 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      process.stderr.write(`invalid --port: ${args.port}\n`);
      process.exit(2);
    }
    if (args.daemon) {
      process.stderr.write('daemon mode comes in P1; running in the foreground\n');
    }
    const { startServer } = await import('./server/main.js');
    await startServer({ port, bind: args.bind });
  },
});

const main = defineCommand({
  meta: {
    name: 'trainything',
    version,
    description: 'Queue up generated artifacts, review them fast, hand the verdicts back to the agent.',
  },
  subCommands: {
    serve,
    // P1: create, add, status, results, close, list, open
    // P3: mcp (see src/mcp.ts)
  },
});

void runMain(main);
