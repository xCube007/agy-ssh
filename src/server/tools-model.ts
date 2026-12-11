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
        ? `当前已配置的服务器别名：${known.join(', ')}。`
        : '当前尚未配置任何 SSH 服务器，可调用 open_ssh_panel 打开面板添加。';
    return {
      error: errorResult(`未找到名为 "${serverIdentifier}" 的 SSH 服务器。${hint}`),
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
  const aiStatus = s.aiEnabled ? 'AI:开启' : 'AI:禁用';
  return `- ${s.alias} (${s.username}@${s.host}:${s.port}) | 认证:${s.authType} | 权限:${s.permissionMode} | ${aiStatus}${tags}${desc}`;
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
        '打开 SSH Manager 可视化管理面板（支持添加/编辑服务器、安全输入密码/私钥口令、交互式终端和审计日志）。所有参数均为可选，传入 {} 可直接打开默认视图。',
      inputSchema: {
        tab: z
          .enum(['servers', 'console', 'activity'])
          .optional()
          .describe('默认打开的标签页：servers / console / activity'),
        serverAlias: z
          .string()
          .optional()
          .describe('默认选中的服务器别名（用于直接切到该服务器的终端或列表）'),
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
          .describe('预填新服务器表单的非敏感字段（绝不要包含密码或私钥口令）'),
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
        `已打开 SSH Manager 面板（当前已配置 ${state.servers.length} 台服务器）。`,
      ];
      if (args.prefill) {
        lines.push('已在新增服务器表单中预填非敏感连接信息，请在面板中补充密码或私钥后保存。');
      } else if (args.serverAlias) {
        lines.push(`已定位到服务器 "${args.serverAlias}"。`);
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
        '列出所有已配置的 SSH 服务器（别名、地址、端口、用户、标签、权限模式和 AI 开关状态；不包含任何凭据）。',
      inputSchema: {
        tag: z.string().optional().describe('可选：按标签筛选服务器'),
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
          ? '当前没有已配置的 SSH 服务器。可调用 open_ssh_panel 打开管理面板添加服务器。'
          : `已配置 ${servers.length} 台 SSH 服务器：\n${servers.map(formatServerSummaryLine).join('\n')}`;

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
      description: '测试指定 SSH 服务器的连通性与基础系统信息。',
      inputSchema: {
        server: z.string().min(1).describe('服务器别名或 ID'),
        timeoutMs: z.number().int().min(1000).max(60000).optional().describe('连接超时时间（毫秒）'),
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

      const lines = [result.message];
      if (result.systemInfo) {
        if (result.systemInfo.uname) lines.push(`系统: ${result.systemInfo.uname}`);
        if (result.systemInfo.whoami) lines.push(`用户: ${result.systemInfo.whoami}`);
        if (result.systemInfo.home) lines.push(`目录: ${result.systemInfo.home}`);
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
        '在指定远程 SSH 服务器上执行 Shell 命令（受服务器 AI 开关与只读/标准/宽松权限策略保护）。',
      inputSchema: {
        server: z.string().min(1).describe('服务器别名或 ID'),
        command: z.string().min(1).describe('要在远程执行的命令'),
        cwd: z.string().optional().describe('可选：本次命令的工作目录'),
        timeoutMs: z
          .number()
          .int()
          .min(1000)
          .max(300000)
          .optional()
          .describe('可选：命令超时时间（毫秒，默认 30000，最大 300000）'),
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
          error: result.aborted ? result.stderr || '命令超时或被中止' : undefined,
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
        return errorResult(`在服务器 "${target.alias}" 执行命令失败：${message}`);
      }
    },
  );

  // 5. ssh_list_dir
  server.registerTool(
    'ssh_list_dir',
    {
      title: 'List Remote Directory (SFTP)',
      description: '通过 SFTP 列出远程服务器指定目录下的文件和子目录。',
      inputSchema: {
        server: z.string().min(1).describe('服务器别名或 ID'),
        remotePath: z.string().optional().describe('远程目录路径（默认 ~）'),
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
          `[${target.alias}] ${result.path}（共 ${result.entries.length} 项）：`,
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
        return errorResult(`列出远程目录失败 (${target.alias}:${remotePath})：${message}`);
      }
    },
  );

  // 6. ssh_read_file
  server.registerTool(
    'ssh_read_file',
    {
      title: 'Read Remote File (SFTP)',
      description: '通过 SFTP 读取远程服务器上的文本文件内容（单次最大 1MB）。',
      inputSchema: {
        server: z.string().min(1).describe('服务器别名或 ID'),
        remotePath: z.string().min(1).describe('远程文件路径'),
        maxBytes: z
          .number()
          .int()
          .min(1)
          .max(MAX_READ_FILE_BYTES)
          .optional()
          .describe('可选：最大读取字节数（默认且上限 1048576）'),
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

        const header = `[${target.alias}] ${result.path} (${result.size} bytes${result.truncated ? ', 已截断' : ''})`;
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
        return errorResult(`读取远程文件失败 (${target.alias}:${args.remotePath})：${message}`);
      }
    },
  );

  // 7. ssh_write_file
  server.registerTool(
    'ssh_write_file',
    {
      title: 'Write Remote File (SFTP)',
      description:
        '通过 SFTP 写入远程服务器上的文本文件（只读服务器会被硬拒绝，标准模式下敏感目录会触发确认）。',
      inputSchema: {
        server: z.string().min(1).describe('服务器别名或 ID'),
        remotePath: z.string().min(1).describe('远程目标文件路径'),
        content: z.string().describe('要写入的文本内容'),
        createBackup: z
          .boolean()
          .optional()
          .describe('可选：若目标文件已存在，是否在覆盖前创建 .bak.<timestamp> 备份'),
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

        const backupNote = result.backupPath ? `（已创建备份：${result.backupPath}）` : '';
        return {
          content: [
            {
              type: 'text',
              text: `已写入 ${target.alias}:${result.path}（${result.bytesWritten} bytes）${backupNote}`,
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
        return errorResult(`写入远程文件失败 (${target.alias}:${args.remotePath})：${message}`);
      }
    },
  );

  // 8. ssh_upload_file
  server.registerTool(
    'ssh_upload_file',
    {
      title: 'Upload File to Remote (SFTP)',
      description:
        '通过 SFTP 将本地文件上传至远程服务器（只读服务器会被硬拒绝，标准模式下敏感目录会触发确认）。',
      inputSchema: {
        server: z.string().min(1).describe('服务器别名或 ID'),
        localPath: z.string().min(1).describe('本地文件路径'),
        remotePath: z.string().min(1).describe('远程目标文件路径'),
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
              text: `上传完成：${result.localPath} -> ${target.alias}:${result.remotePath}（${result.bytesTransferred} bytes, ${result.durationMs}ms）`,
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
        return errorResult(`上传文件失败 (${args.localPath} -> ${target.alias}:${args.remotePath})：${message}`);
      }
    },
  );

  // 9. ssh_download_file
  server.registerTool(
    'ssh_download_file',
    {
      title: 'Download File from Remote (SFTP)',
      description: '通过 SFTP 从远程服务器下载文件到本地路径。',
      inputSchema: {
        server: z.string().min(1).describe('服务器别名或 ID'),
        remotePath: z.string().min(1).describe('远程源文件路径'),
        localPath: z.string().min(1).describe('本地目标文件路径'),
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
              text: `下载完成：${target.alias}:${result.remotePath} -> ${result.localPath}（${result.bytesTransferred} bytes, ${result.durationMs}ms）`,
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
        return errorResult(`下载文件失败 (${target.alias}:${args.remotePath} -> ${args.localPath})：${message}`);
      }
    },
  );
}
