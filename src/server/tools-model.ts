import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { evaluateOperationPolicy } from '../shared/policy.js';
import {
  APP_RESOURCE_URI,
  MAX_READ_FILE_BYTES,
  type AppStatePayload,
  type OpenPanelToolResult,
  type ServerConfig,
} from '../shared/types.js';
import type { SshManager } from './ssh-manager.js';
import type { DataStore } from './store.js';

const OPEN_PANEL_META: Record<string, unknown> = {
  ui: { resourceUri: APP_RESOURCE_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'SSH Manager' },
      { type: 'global', title: 'SSH Manager' },
    ],
  },
};

function asStructured(value: object): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function errorResult(message: string, structured?: object): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
    ...(structured ? { structuredContent: asStructured(structured) } : {}),
  };
}

function buildAppState(store: DataStore, sshManager: SshManager): AppStatePayload {
  return {
    servers: store.listServers(),
    cwds: sshManager.getAllConsoleCwds(),
    audit: store.getAuditLog(),
  };
}

function resolveOrError(
  store: DataStore,
  serverIdentifier: string,
): { server: ServerConfig } | { error: CallToolResult } {
  const server = store.resolveServer(serverIdentifier);
  if (!server) {
    const known = store.listServers().map((s) => s.alias);
    const hint =
      known.length > 0
        ? `Configured server aliases: ${known.join(', ')}.`
        : 'No SSH servers are configured yet. Call open_ssh_panel to add one.';
    return {
      error: errorResult(`SSH server "${serverIdentifier}" was not found. ${hint}`),
    };
  }
  return { server };
}

function enforceModelPolicy(
  store: DataStore,
  server: ServerConfig,
  tool: string,
  options: { command?: string; remotePath?: string; summary: string },
): CallToolResult | null {
  const policy = evaluateOperationPolicy({
    server,
    tool,
    command: options.command,
    remotePath: options.remotePath,
  });

  if (policy.decision === 'deny') {
    store.appendAudit({
      serverId: server.id,
      serverAlias: server.alias,
      source: 'ai',
      action: tool,
      summary: options.summary,
      ok: false,
      durationMs: 0,
      error: policy.reason,
    });
    return errorResult(policy.reason, {
      denied: true,
      decision: policy.decision,
      reason: policy.reason,
      serverAlias: server.alias,
      permissionMode: server.permissionMode,
      aiEnabled: server.aiEnabled,
    });
  }
  return null;
}

function formatServerSummaryLine(s: ServerConfig): string {
  const tags = s.tags.length > 0 ? ` [${s.tags.join(', ')}]` : '';
  const desc = s.description ? ` - ${s.description}` : '';
  const aiStatus = s.aiEnabled ? 'AI:enabled' : 'AI:disabled';
  return `- ${s.alias} (${s.username}@${s.host}:${s.port}) | auth:${s.authType} | mode:${s.permissionMode} | ${aiStatus}${tags}${desc}`;
}

export function registerModelTools(
  server: McpServer,
  store: DataStore,
  sshManager: SshManager,
): void {
  // 1. open_ssh_panel (MCP App entrypoint: aux_pane + global)
  server.registerTool(
    'open_ssh_panel',
    {
      title: 'SSH Manager',
      description:
        'Open the SSH Manager visual panel to add/edit servers, securely enter passwords or key passphrases, use the interactive PTY terminal, and review activity logs. All arguments are optional; pass {} to open the default view.',
      inputSchema: {
        tab: z
          .enum(['servers', 'console', 'activity'])
          .optional()
          .describe('Initial tab to display: servers, console, or activity.'),
        serverAlias: z
          .string()
          .optional()
          .describe('Optional server alias to pre-select in the terminal or server list.'),
        prefill: z
          .object({
            alias: z.string().optional(),
            host: z.string().optional(),
            port: z.number().int().min(1).max(65535).optional(),
            username: z.string().optional(),
            description: z.string().optional(),
            tags: z.array(z.string()).optional(),
          })
          .optional()
          .describe(
            'Optional non-sensitive fields to prefill in the Add Server form (never include passwords or passphrases).',
          ),
      },
      _meta: OPEN_PANEL_META,
    },
    async (args) => {
      const state = buildAppState(store, sshManager);
      const payload: OpenPanelToolResult = {
        ...state,
        ...(args.tab ? { tab: args.tab } : {}),
        ...(args.serverAlias ? { serverAlias: args.serverAlias } : {}),
        ...(args.prefill ? { prefill: args.prefill } : {}),
      };

      const lines = [
        `Opened SSH Manager panel (${state.servers.length} server(s) configured).`,
      ];
      if (args.prefill) {
        lines.push(
          'Prefilled non-sensitive server details in the Add Server form. Please enter the password or private key securely in the panel and save.',
        );
      } else if (args.serverAlias) {
        lines.push(`Focused server "${args.serverAlias}".`);
      }

      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        structuredContent: asStructured(payload),
      };
    },
  );

  // 2. ssh_list_servers
  server.registerTool(
    'ssh_list_servers',
    {
      title: 'List SSH Servers',
      description:
        'List all configured SSH servers (alias, host, port, username, auth type, tags, permission mode, and AI enabled status; never exposes credentials).',
      inputSchema: {
        tag: z.string().optional().describe('Optional tag filter (case-insensitive).'),
      },
    },
    async (args) => {
      let servers = store.listServers();
      if (args.tag?.trim()) {
        const wanted = args.tag.trim().toLowerCase();
        servers = servers.filter((s) => s.tags.some((t) => t.toLowerCase() === wanted));
      }

      const text =
        servers.length === 0
          ? 'No SSH servers are configured yet. Call open_ssh_panel to open the SSH Manager panel and add a server.'
          : `Configured SSH servers (${servers.length}):\n${servers.map(formatServerSummaryLine).join('\n')}`;

      return {
        content: [{ type: 'text', text }],
        structuredContent: asStructured({ servers }),
      };
    },
  );

  // 3. ssh_test_connection
  server.registerTool(
    'ssh_test_connection',
    {
      title: 'Test SSH Connection',
      description: 'Test SSH connectivity and collect basic system info for a configured server.',
      inputSchema: {
        server: z.string().min(1).describe('Server alias or ID.'),
        timeoutMs: z
          .number()
          .int()
          .min(1000)
          .max(60000)
          .optional()
          .describe('Optional connection timeout in milliseconds.'),
      },
    },
    async (args) => {
      const resolved = resolveOrError(store, args.server);
      if ('error' in resolved) return resolved.error;
      const target = resolved.server;

      const denied = enforceModelPolicy(store, target, 'ssh_test_connection', {
        summary: `test connection (${target.username}@${target.host}:${target.port})`,
      });
      if (denied) return denied;

      const result = await sshManager.testConnection({
        serverId: target.id,
        timeoutMs: args.timeoutMs,
      });

      store.appendAudit({
        serverId: target.id,
        serverAlias: target.alias,
        source: 'ai',
        action: 'ssh_test_connection',
        summary: `test ${target.username}@${target.host}:${target.port}`,
        ok: result.ok,
        durationMs: result.latencyMs,
        error: result.error,
      });

      const lines = [
        result.ok
          ? `Connected to "${target.alias}" (${target.username}@${target.host}:${target.port}) in ${result.latencyMs}ms.`
          : `Failed to connect to "${target.alias}": ${result.error ?? result.message}`,
      ];
      if (result.systemInfo) {
        if (result.systemInfo.uname) lines.push(`OS: ${result.systemInfo.uname}`);
        if (result.systemInfo.whoami) lines.push(`User: ${result.systemInfo.whoami}`);
        if (result.systemInfo.home) lines.push(`Home: ${result.systemInfo.home}`);
      }

      return {
        isError: !result.ok,
        content: [{ type: 'text', text: lines.join('\n') }],
        structuredContent: asStructured({ serverAlias: target.alias, ...result }),
      };
    },
  );

  // 4. ssh_exec
  server.registerTool(
    'ssh_exec',
    {
      title: 'Execute SSH Command',
      description:
        'Execute a shell command on a remote SSH server (enforces server AI-enabled switch and permissive/standard/readonly safety policies).',
      inputSchema: {
        server: z.string().min(1).describe('Server alias or ID.'),
        command: z.string().min(1).describe('Shell command to execute remotely.'),
        cwd: z.string().optional().describe('Optional working directory for this command.'),
        timeoutMs: z
          .number()
          .int()
          .min(1000)
          .max(300000)
          .optional()
          .describe('Optional command timeout in milliseconds (default 30000, max 300000).'),
      },
    },
    async (args) => {
      const resolved = resolveOrError(store, args.server);
      if ('error' in resolved) return resolved.error;
      const target = resolved.server;

      const denied = enforceModelPolicy(store, target, 'ssh_exec', {
        command: args.command,
        summary: args.command,
      });
      if (denied) return denied;

      const startedAt = Date.now();
      try {
        const result = await sshManager.exec(target.id, args.command, {
          cwd: args.cwd,
          timeoutMs: args.timeoutMs,
        });

        const ok = !result.aborted && result.exitCode === 0;
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_exec',
          summary: args.command,
          cwd: result.cwd,
          exitCode: result.exitCode,
          ok,
          durationMs: result.durationMs,
          error: result.aborted ? result.stderr || 'Command timed out or was aborted' : undefined,
        });

        const parts = [
          `[${target.alias}] exitCode=${result.exitCode ?? 'null'} | cwd=${result.cwd} | duration=${result.durationMs}ms${result.truncated ? ' | truncated=true' : ''}${result.aborted ? ' | aborted=true' : ''}`,
        ];
        if (result.stdout) {
          parts.push(`--- stdout ---\n${result.stdout}`);
        }
        if (result.stderr) {
          parts.push(`--- stderr ---\n${result.stderr}`);
        }

        return {
          isError: result.aborted,
          content: [{ type: 'text', text: parts.join('\n') }],
          structuredContent: asStructured({
            serverId: target.id,
            serverAlias: target.alias,
            command: args.command,
            ...result,
          }),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_exec',
          summary: args.command,
          cwd: args.cwd,
          ok: false,
          durationMs: Date.now() - startedAt,
          error: message,
        });
        return errorResult(`Command execution failed on "${target.alias}": ${message}`);
      }
    },
  );

  // 5. ssh_list_dir
  server.registerTool(
    'ssh_list_dir',
    {
      title: 'List Remote Directory (SFTP)',
      description: 'List files and subdirectories at a remote path over SFTP.',
      inputSchema: {
        server: z.string().min(1).describe('Server alias or ID.'),
        remotePath: z.string().optional().describe('Remote directory path (default: ~).'),
      },
    },
    async (args) => {
      const resolved = resolveOrError(store, args.server);
      if ('error' in resolved) return resolved.error;
      const target = resolved.server;
      const remotePath = args.remotePath?.trim() || '~';

      const denied = enforceModelPolicy(store, target, 'ssh_list_dir', {
        remotePath,
        summary: `ls ${remotePath}`,
      });
      if (denied) return denied;

      const startedAt = Date.now();
      try {
        const result = await sshManager.listDir(target.id, remotePath);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_list_dir',
          summary: `ls ${result.path} (${result.entries.length} entries)`,
          cwd: result.path,
          ok: true,
          durationMs: Date.now() - startedAt,
        });

        const lines = [
          `[${target.alias}] ${result.path} (${result.entries.length} entries):`,
          ...result.entries.map(
            (e) =>
              `${e.permissions} ${String(e.size).padStart(10, ' ')} ${e.modifiedAt.slice(0, 19)} ${e.type === 'directory' ? `${e.name}/` : e.name}`,
          ),
        ];

        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          structuredContent: asStructured({
            serverId: target.id,
            serverAlias: target.alias,
            ...result,
          }),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_list_dir',
          summary: `ls ${remotePath}`,
          ok: false,
          durationMs: Date.now() - startedAt,
          error: message,
        });
        return errorResult(`Failed to list remote directory (${target.alias}:${remotePath}): ${message}`);
      }
    },
  );

  // 6. ssh_read_file
  server.registerTool(
    'ssh_read_file',
    {
      title: 'Read Remote File (SFTP)',
      description: 'Read a remote UTF-8 text file over SFTP (up to 1 MB per call).',
      inputSchema: {
        server: z.string().min(1).describe('Server alias or ID.'),
        remotePath: z.string().min(1).describe('Remote file path to read.'),
        maxBytes: z
          .number()
          .int()
          .min(1)
          .max(MAX_READ_FILE_BYTES)
          .optional()
          .describe('Optional maximum bytes to read (default and cap: 1048576).'),
      },
    },
    async (args) => {
      const resolved = resolveOrError(store, args.server);
      if ('error' in resolved) return resolved.error;
      const target = resolved.server;

      const denied = enforceModelPolicy(store, target, 'ssh_read_file', {
        remotePath: args.remotePath,
        summary: `read ${args.remotePath}`,
      });
      if (denied) return denied;

      const startedAt = Date.now();
      try {
        const result = await sshManager.readFile(target.id, args.remotePath, args.maxBytes);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_read_file',
          summary: `read ${result.path} (${result.size} bytes${result.truncated ? ', truncated' : ''})`,
          ok: true,
          durationMs: Date.now() - startedAt,
        });

        const header = `[${target.alias}] ${result.path} (${result.size} bytes${result.truncated ? ', truncated' : ''})`;
        return {
          content: [{ type: 'text', text: `${header}\n\n${result.content}` }],
          structuredContent: asStructured({
            serverId: target.id,
            serverAlias: target.alias,
            ...result,
          }),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_read_file',
          summary: `read ${args.remotePath}`,
          ok: false,
          durationMs: Date.now() - startedAt,
          error: message,
        });
        return errorResult(`Failed to read remote file (${target.alias}:${args.remotePath}): ${message}`);
      }
    },
  );

  // 7. ssh_write_file
  server.registerTool(
    'ssh_write_file',
    {
      title: 'Write Remote File (SFTP)',
      description:
        'Write UTF-8 text content to a remote file over SFTP (hard-denied on readonly servers; prompts for confirmation on sensitive system paths in standard mode).',
      inputSchema: {
        server: z.string().min(1).describe('Server alias or ID.'),
        remotePath: z.string().min(1).describe('Remote destination file path.'),
        content: z.string().describe('UTF-8 text content to write.'),
        createBackup: z
          .boolean()
          .optional()
          .describe('Optional: create a .bak.<timestamp> backup before overwriting an existing file.'),
      },
    },
    async (args) => {
      const resolved = resolveOrError(store, args.server);
      if ('error' in resolved) return resolved.error;
      const target = resolved.server;

      const denied = enforceModelPolicy(store, target, 'ssh_write_file', {
        remotePath: args.remotePath,
        summary: `write ${args.remotePath}`,
      });
      if (denied) return denied;

      const startedAt = Date.now();
      try {
        const result = await sshManager.writeFile(
          target.id,
          args.remotePath,
          args.content,
          Boolean(args.createBackup),
        );

        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_write_file',
          summary: `write ${result.path} (${result.bytesWritten} bytes)`,
          ok: true,
          durationMs: Date.now() - startedAt,
        });

        const backupNote = result.backupPath ? ` (backup created: ${result.backupPath})` : '';
        return {
          content: [
            {
              type: 'text',
              text: `Wrote ${target.alias}:${result.path} (${result.bytesWritten} bytes)${backupNote}.`,
            },
          ],
          structuredContent: asStructured({
            serverId: target.id,
            serverAlias: target.alias,
            ...result,
          }),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_write_file',
          summary: `write ${args.remotePath}`,
          ok: false,
          durationMs: Date.now() - startedAt,
          error: message,
        });
        return errorResult(`Failed to write remote file (${target.alias}:${args.remotePath}): ${message}`);
      }
    },
  );

  // 8. ssh_upload_file
  server.registerTool(
    'ssh_upload_file',
    {
      title: 'Upload File to Remote (SFTP)',
      description:
        'Upload a local file to a remote server over SFTP (hard-denied on readonly servers; prompts for confirmation on sensitive system paths in standard mode).',
      inputSchema: {
        server: z.string().min(1).describe('Server alias or ID.'),
        localPath: z.string().min(1).describe('Local source file path.'),
        remotePath: z.string().min(1).describe('Remote destination file path.'),
      },
    },
    async (args) => {
      const resolved = resolveOrError(store, args.server);
      if ('error' in resolved) return resolved.error;
      const target = resolved.server;

      const denied = enforceModelPolicy(store, target, 'ssh_upload_file', {
        remotePath: args.remotePath,
        summary: `upload ${args.localPath} -> ${args.remotePath}`,
      });
      if (denied) return denied;

      const startedAt = Date.now();
      try {
        const result = await sshManager.uploadFile(target.id, args.localPath, args.remotePath);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_upload_file',
          summary: `upload ${result.localPath} -> ${result.remotePath} (${result.bytesTransferred} bytes)`,
          ok: true,
          durationMs: result.durationMs,
        });

        return {
          content: [
            {
              type: 'text',
              text: `Uploaded ${result.localPath} -> ${target.alias}:${result.remotePath} (${result.bytesTransferred} bytes, ${result.durationMs}ms).`,
            },
          ],
          structuredContent: asStructured({
            serverId: target.id,
            serverAlias: target.alias,
            ...result,
          }),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_upload_file',
          summary: `upload ${args.localPath} -> ${args.remotePath}`,
          ok: false,
          durationMs: Date.now() - startedAt,
          error: message,
        });
        return errorResult(
          `Failed to upload file (${args.localPath} -> ${target.alias}:${args.remotePath}): ${message}`,
        );
      }
    },
  );

  // 9. ssh_download_file
  server.registerTool(
    'ssh_download_file',
    {
      title: 'Download File from Remote (SFTP)',
      description: 'Download a file from a remote server to a local path over SFTP.',
      inputSchema: {
        server: z.string().min(1).describe('Server alias or ID.'),
        remotePath: z.string().min(1).describe('Remote source file path.'),
        localPath: z.string().min(1).describe('Local destination file path.'),
      },
    },
    async (args) => {
      const resolved = resolveOrError(store, args.server);
      if ('error' in resolved) return resolved.error;
      const target = resolved.server;

      const denied = enforceModelPolicy(store, target, 'ssh_download_file', {
        remotePath: args.remotePath,
        summary: `download ${args.remotePath} -> ${args.localPath}`,
      });
      if (denied) return denied;

      const startedAt = Date.now();
      try {
        const result = await sshManager.downloadFile(target.id, args.remotePath, args.localPath);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_download_file',
          summary: `download ${result.remotePath} -> ${result.localPath} (${result.bytesTransferred} bytes)`,
          ok: true,
          durationMs: result.durationMs,
        });

        return {
          content: [
            {
              type: 'text',
              text: `Downloaded ${target.alias}:${result.remotePath} -> ${result.localPath} (${result.bytesTransferred} bytes, ${result.durationMs}ms).`,
            },
          ],
          structuredContent: asStructured({
            serverId: target.id,
            serverAlias: target.alias,
            ...result,
          }),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'ai',
          action: 'ssh_download_file',
          summary: `download ${args.remotePath} -> ${args.localPath}`,
          ok: false,
          durationMs: Date.now() - startedAt,
          error: message,
        });
        return errorResult(
          `Failed to download file (${target.alias}:${args.remotePath} -> ${args.localPath}): ${message}`,
        );
      }
    },
  );
}
