import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { resolveDataDir } from './paths.js';
import { SshManager } from './ssh-manager.js';
import { DataStore } from './store.js';
import { registerAppTools } from './tools-app.js';
import { registerModelTools } from './tools-model.js';

const SERVER_NAME = 'agy-ssh';
const SERVER_VERSION = '0.2.0';

const __filename = fileURLToPath(import.meta.url);

export { resolveDataDir };

export interface CreateServerOptions {
  dataDir: string;
}

export interface AgySshServerContext {
  mcpServer: McpServer;
  store: DataStore;
  sshManager: SshManager;
  dispose: () => Promise<void>;
}

export function createAgySshServer(options: CreateServerOptions): AgySshServerContext {
  const store = new DataStore(options.dataDir);
  const sshManager = new SshManager(store);

  const mcpServer = new McpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  registerModelTools(mcpServer, store, sshManager);
  registerAppTools(mcpServer, store, sshManager);

  const dispose = async () => {
    sshManager.disposeAll();
    try {
      await mcpServer.close();
    } catch {
      // ignore close error on shutdown
    }
  };

  return {
    mcpServer,
    store,
    sshManager,
    dispose,
  };
}

async function main(): Promise<void> {
  const dataDir = resolveDataDir();
  const ctx = createAgySshServer({ dataDir });
  const transport = new StdioServerTransport();

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    ctx.sshManager.disposeAll();
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });
  process.on('exit', () => {
    cleanup();
  });

  await ctx.mcpServer.connect(transport);
}

const isEntryPoint = (() => {
  try {
    if (!process.argv[1]) return false;
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  } catch {
    return false;
  }
})();

if (isEntryPoint) {
  main().catch((err) => {
    console.error('[agy-ssh] Fatal server error:', err);
    process.exit(1);
  });
}
