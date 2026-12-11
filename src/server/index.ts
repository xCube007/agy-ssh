import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { APP_MIME_TYPE, APP_RESOURCE_URI } from '../shared/types.js';
import { SshManager } from './ssh-manager.js';
import { DataStore } from './store.js';
import { registerAppTools } from './tools-app.js';
import { registerModelTools } from './tools-model.js';

const SERVER_NAME = 'agy-ssh';
const SERVER_VERSION = '0.1.1';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function resolveDataDir(argv: string[] = process.argv.slice(2)): string {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--data-dir' || arg === '--data_dir') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        return path.resolve(next);
      }
    } else if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val) return path.resolve(val);
    } else if (arg.startsWith('--data_dir=')) {
      const val = arg.slice('--data_dir='.length).trim();
      if (val) return path.resolve(val);
    }
  }

  const fromEnv = process.env.PLUGIN_DATA?.trim() || process.env.AGY_SSH_DATA_DIR?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }

  return path.join(os.homedir(), '.agy-ssh');
}

export function resolveAppHtmlPath(overridePath?: string): string {
  if (overridePath?.trim()) {
    return path.resolve(overridePath.trim());
  }
  const fromEnv = process.env.AGY_SSH_APP_HTML?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  return path.resolve(__dirname, '../ui/app.html');
}

function loadAppHtml(overridePath?: string): string {
  const htmlPath = resolveAppHtmlPath(overridePath);
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>SSH Manager</title>
  <style>
    body { font-family: system-ui, sans-serif; padding: 24px; color: #333; }
    code { background: #f3f4f6; padding: 2px 6px; border-radius: 4px; }
  </style>
</head>
<body>
  <h2>SSH Manager UI Not Built Yet</h2>
  <p>Single-file UI bundle not found at: <code>${htmlPath.replace(/</g, '&lt;')}</code></p>
  <p>Run <code>npm run build:ui</code> in the plugin directory and reopen the panel.</p>
</body>
</html>`;
}

export interface CreateServerOptions {
  dataDir: string;
  appHtmlPath?: string;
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
        resources: {},
        tools: {},
      },
    },
  );

  mcpServer.registerResource(
    'ssh-manager-app',
    APP_RESOURCE_URI,
    {
      title: 'SSH Manager App',
      description: 'Interactive SSH server manager, command console, and audit log UI.',
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async (uri) => {
      const html = loadAppHtml(options.appHtmlPath);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: APP_MIME_TYPE,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      };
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
