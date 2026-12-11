import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  MAX_AUDIT_ENTRIES,
  type AppClearAuditLogResult,
  type AppConsoleCancelResult,
  type AppConsoleResetCwdResult,
  type AppDeleteServerResult,
  type AppGetAuditLogResult,
  type AppSaveServerResult,
  type AppStatePayload,
  type ConsoleExecResult,
  type PtyCloseResult,
  type PtyOpenResult,
  type PtyReadResult,
  type PtyResizeResult,
  type PtyWriteResult,
  type ServerTestResult,
} from '../shared/types.js';
import type { SshManager } from './ssh-manager.js';
import type { DataStore } from './store.js';

const APP_ONLY_META: Record<string, unknown> = {
  ui: { visibility: ['app'] },
};

function asStructured(value: object): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function appError(message: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
  };
}

function buildAppState(store: DataStore, sshManager: SshManager): AppStatePayload {
  return {
    servers: store.listServers(),
    cwds: sshManager.getAllConsoleCwds(),
    audit: store.getAuditLog(),
  };
}

export function registerAppTools(
  server: McpServer,
  store: DataStore,
  sshManager: SshManager,
): void {
  // 1. app_get_state
  server.registerTool(
    'app_get_state',
    {
      title: 'Get SSH Manager UI State',
      description: 'App-only: fetch servers, console cwds, and recent audit log.',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    async () => {
      const state = buildAppState(store, sshManager);
      return {
        content: [
          {
            type: 'text',
            text: `Loaded ${state.servers.length} server(s) and ${state.audit.length} audit entry(ies).`,
          },
        ],
        structuredContent: asStructured(state),
      };
    },
  );

  // 2. app_save_server
  server.registerTool(
    'app_save_server',
    {
      title: 'Save SSH Server Config',
      description: 'App-only: create or update an SSH server and encrypted credentials.',
      inputSchema: {
        id: z.string().optional(),
        alias: z.string().min(1),
        host: z.string().min(1),
        port: z.number().int().min(1).max(65535).optional(),
        username: z.string().min(1),
        authType: z.enum(['password', 'privateKey']),
        privateKeyPath: z.string().optional(),
        password: z.string().optional(),
        passphrase: z.string().optional(),
        clearPassword: z.boolean().optional(),
        clearPassphrase: z.boolean().optional(),
        defaultCwd: z.string().optional(),
        description: z.string().optional(),
        tags: z.array(z.string()).optional(),
        permissionMode: z.enum(['permissive', 'standard', 'readonly']).optional(),
        aiEnabled: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const saved = store.saveServer(args);
        sshManager.invalidateServer(saved.id);
        const state = buildAppState(store, sshManager);
        const result: AppSaveServerResult = {
          server: saved,
          state,
        };
        return {
          content: [{ type: 'text', text: `Saved server "${saved.alias}" (${saved.host}:${saved.port}).` }],
          structuredContent: asStructured(result),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return appError(message);
      }
    },
  );

  // 3. app_delete_server
  server.registerTool(
    'app_delete_server',
    {
      title: 'Delete SSH Server',
      description: 'App-only: delete an SSH server, remove encrypted secrets, and close pooled connection.',
      inputSchema: {
        serverId: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const existing = store.getServerById(args.serverId);
      const deleted = store.deleteServer(args.serverId);
      if (!deleted) {
        return appError(`Server not found (id=${args.serverId}).`);
      }
      sshManager.invalidateServer(args.serverId);
      const state = buildAppState(store, sshManager);
      const result: AppDeleteServerResult = {
        deletedId: args.serverId,
        state,
      };
      return {
        content: [
          {
            type: 'text',
            text: `Deleted server "${existing?.alias ?? args.serverId}".`,
          },
        ],
        structuredContent: asStructured(result),
      };
    },
  );

  // 4. app_test_server
  server.registerTool(
    'app_test_server',
    {
      title: 'Test SSH Server Connection',
      description: 'App-only: test a saved SSH server or unsaved form connection parameters.',
      inputSchema: {
        serverId: z.string().optional(),
        alias: z.string().optional(),
        host: z.string().optional(),
        port: z.number().int().min(1).max(65535).optional(),
        username: z.string().optional(),
        authType: z.enum(['password', 'privateKey']).optional(),
        privateKeyPath: z.string().optional(),
        password: z.string().optional(),
        passphrase: z.string().optional(),
        timeoutMs: z.number().int().min(1000).max(60000).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result: ServerTestResult = await sshManager.testConnection(args);
      return {
        content: [{ type: 'text', text: result.message }],
        structuredContent: asStructured(result),
      };
    },
  );

  // 5. app_console_exec
  server.registerTool(
    'app_console_exec',
    {
      title: 'Execute Command in Console Session',
      description: 'App-only: execute a command in the persistent CWD console session for a server.',
      inputSchema: {
        serverId: z.string().min(1),
        command: z.string().min(1),
        timeoutMs: z.number().int().min(1000).max(300000).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const target = store.getServerById(args.serverId);
      if (!target) {
        return appError(`Server not found (id=${args.serverId}).`);
      }

      const startedAt = Date.now();
      try {
        const execResult = await sshManager.execInConsole(args.serverId, args.command, {
          timeoutMs: args.timeoutMs,
        });

        const auditEntry = store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'console',
          action: 'console_exec',
          summary: args.command,
          cwd: execResult.cwd,
          exitCode: execResult.exitCode,
          ok: !execResult.aborted && execResult.exitCode === 0,
          durationMs: execResult.durationMs,
          error: execResult.aborted ? execResult.stderr || 'Command timed out or was aborted' : undefined,
        });

        const payload: ConsoleExecResult = {
          ...execResult,
          auditId: auditEntry.id,
        };

        return {
          content: [
            {
              type: 'text',
              text: `[${target.alias}] ${args.command} -> exit=${payload.exitCode ?? 'null'} (${payload.durationMs}ms, cwd=${payload.cwd})`,
            },
          ],
          structuredContent: asStructured(payload),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'console',
          action: 'console_exec',
          summary: args.command,
          cwd: sshManager.getConsoleCwd(target.id),
          ok: false,
          durationMs: Date.now() - startedAt,
          error: message,
        });
        return appError(`Console command failed: ${message}`);
      }
    },
  );

  // 6. app_console_cancel
  server.registerTool(
    'app_console_cancel',
    {
      title: 'Cancel Running Console Command',
      description: 'App-only: abort the active console command on a server.',
      inputSchema: {
        serverId: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const cancelled = sshManager.cancelConsoleCommand(args.serverId);
      const result: AppConsoleCancelResult = {
        serverId: args.serverId,
        cancelled,
      };
      return {
        content: [
          {
            type: 'text',
            text: cancelled ? 'Sent abort signal to active console command.' : 'No active command is running.',
          },
        ],
        structuredContent: asStructured(result),
      };
    },
  );

  // 7. app_console_reset_cwd
  server.registerTool(
    'app_console_reset_cwd',
    {
      title: 'Reset Console Working Directory',
      description: 'App-only: reset a server console session cwd back to defaultCwd or ~.',
      inputSchema: {
        serverId: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const cwd = sshManager.resetConsoleCwd(args.serverId);
        const result: AppConsoleResetCwdResult = {
          serverId: args.serverId,
          cwd,
        };
        return {
          content: [{ type: 'text', text: `Reset console working directory to ${cwd}.` }],
          structuredContent: asStructured(result),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return appError(message);
      }
    },
  );

  // 8. app_get_audit_log
  server.registerTool(
    'app_get_audit_log',
    {
      title: 'Get SSH Audit Log',
      description: 'App-only: query recent AI and console operation audit entries.',
      inputSchema: {
        serverId: z.string().optional(),
        source: z.enum(['ai', 'console']).optional(),
        limit: z.number().int().min(1).max(MAX_AUDIT_ENTRIES).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const audit = store.getAuditLog({
        serverId: args.serverId,
        source: args.source,
        limit: args.limit,
      });
      const result: AppGetAuditLogResult = { audit };
      return {
        content: [{ type: 'text', text: `Returned ${audit.length} audit entry(ies).` }],
        structuredContent: asStructured(result),
      };
    },
  );

  // 9. app_clear_audit_log
  server.registerTool(
    'app_clear_audit_log',
    {
      title: 'Clear SSH Audit Log',
      description: 'App-only: clear audit log entries globally or for a single server.',
      inputSchema: {
        serverId: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const remaining = store.clearAuditLog(args.serverId);
      const result: AppClearAuditLogResult = {
        cleared: true,
        audit: remaining,
      };
      return {
        content: [{ type: 'text', text: 'Cleared audit log entries.' }],
        structuredContent: asStructured(result),
      };
    },
  );

  // 10. app_pty_open
  server.registerTool(
    'app_pty_open',
    {
      title: 'Open Interactive SSH PTY Shell',
      description:
        'App-only: open or reattach to an interactive SSH2 PTY shell (xterm-256color) for a server.',
      inputSchema: {
        serverId: z.string().min(1),
        cols: z.number().int().min(1).max(1000).optional(),
        rows: z.number().int().min(1).max(1000).optional(),
        forceNew: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const target = store.getServerById(args.serverId);
      if (!target) {
        return appError(`Server not found (id=${args.serverId}).`);
      }

      const startedAt = Date.now();
      try {
        const result: PtyOpenResult = await sshManager.openPty(args.serverId, {
          cols: args.cols,
          rows: args.rows,
          forceNew: args.forceNew,
        });

        if (!result.reattached) {
          store.appendAudit({
            serverId: target.id,
            serverAlias: target.alias,
            source: 'console',
            action: 'pty_open',
            summary: `open interactive PTY shell (${result.cols}x${result.rows})`,
            ok: true,
            durationMs: Date.now() - startedAt,
          });
        }

        return {
          content: [
            {
              type: 'text',
              text: result.reattached
                ? `Reattached to interactive PTY session on "${target.alias}" (${result.cols}x${result.rows}).`
                : `Opened interactive PTY session on "${target.alias}" (${result.cols}x${result.rows}).`,
            },
          ],
          structuredContent: asStructured(result),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        store.appendAudit({
          serverId: target.id,
          serverAlias: target.alias,
          source: 'console',
          action: 'pty_open',
          summary: `open interactive PTY shell (${target.username}@${target.host}:${target.port})`,
          ok: false,
          durationMs: Date.now() - startedAt,
          error: message,
        });
        return appError(`Failed to open interactive PTY shell: ${message}`);
      }
    },
  );

  // 11. app_pty_read
  server.registerTool(
    'app_pty_read',
    {
      title: 'Read Output from SSH PTY Shell',
      description: 'App-only: long-poll read UTF-8 output chunks from an active SSH2 PTY session.',
      inputSchema: {
        sessionId: z.string().min(1),
        cursor: z.number().int().min(0),
        waitMs: z.number().min(0).max(60000).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result: PtyReadResult = await sshManager.readPty(
        args.sessionId,
        args.cursor,
        args.waitMs,
      );
      return {
        content: [
          {
            type: 'text',
            text: result.closed
              ? `PTY closed (cursor=${result.cursor}, exitCode=${result.exitCode ?? 'null'}).`
              : `PTY read ${result.data.length} chars (cursor=${result.cursor}).`,
          },
        ],
        structuredContent: asStructured(result),
      };
    },
  );

  // 12. app_pty_write
  server.registerTool(
    'app_pty_write',
    {
      title: 'Write Input to SSH PTY Shell',
      description: 'App-only: write raw keystrokes, control characters, or pasted text to a PTY session.',
      inputSchema: {
        sessionId: z.string().min(1),
        data: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result: PtyWriteResult = sshManager.writePty(args.sessionId, args.data);
      return {
        content: [
          {
            type: 'text',
            text: result.ok ? `Wrote ${args.data.length} char(s) to PTY.` : 'PTY session is closed.',
          },
        ],
        structuredContent: asStructured(result),
      };
    },
  );

  // 13. app_pty_resize
  server.registerTool(
    'app_pty_resize',
    {
      title: 'Resize SSH PTY Shell',
      description: 'App-only: update PTY window dimensions (cols/rows) via SSH window-change.',
      inputSchema: {
        sessionId: z.string().min(1),
        cols: z.number().int().min(1).max(1000),
        rows: z.number().int().min(1).max(1000),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result: PtyResizeResult = sshManager.resizePty(args.sessionId, args.cols, args.rows);
      return {
        content: [
          {
            type: 'text',
            text: result.ok
              ? `Resized PTY to ${result.cols}x${result.rows}.`
              : 'Failed to resize PTY (session closed or not found).',
          },
        ],
        structuredContent: asStructured(result),
      };
    },
  );

  // 14. app_pty_close
  server.registerTool(
    'app_pty_close',
    {
      title: 'Close SSH PTY Shell',
      description: 'App-only: close an active SSH2 PTY shell session and wake any pending readers.',
      inputSchema: {
        sessionId: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result: PtyCloseResult = sshManager.closePty(args.sessionId);
      return {
        content: [{ type: 'text', text: 'Closed interactive PTY session.' }],
        structuredContent: asStructured(result),
      };
    },
  );
}
