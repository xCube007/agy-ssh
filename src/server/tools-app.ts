import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  clearAuditLogAction,
  clearAuditLogSchema,
  consoleCancelAction,
  consoleCancelSchema,
  consoleExecAction,
  consoleExecSchema,
  consoleResetCwdAction,
  consoleResetCwdSchema,
  deleteServerAction,
  deleteServerSchema,
  getAppStateAction,
  getAuditLogAction,
  getAuditLogSchema,
  ptyCloseAction,
  ptyCloseSchema,
  ptyOpenAction,
  ptyOpenSchema,
  ptyReadAction,
  ptyReadSchema,
  ptyResizeAction,
  ptyResizeSchema,
  ptyWriteAction,
  ptyWriteSchema,
  saveServerAction,
  saveServerSchema,
  testServerAction,
  testServerSchema,
} from './app-actions.js';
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

export function registerAppTools(
  server: McpServer,
  store: DataStore,
  sshManager: SshManager,
): void {
  server.registerTool(
    'app_get_state',
    {
      title: 'Get SSH Manager UI State',
      description: 'App-only: fetch servers, console cwds, and recent audit log.',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    async () => {
      const state = getAppStateAction(store, sshManager, false);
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

  server.registerTool(
    'app_save_server',
    {
      title: 'Save SSH Server Config',
      description: 'App-only: create or update an SSH server and encrypted credentials.',
      inputSchema: saveServerSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const result = saveServerAction(store, sshManager, args);
        return {
          content: [
            {
              type: 'text',
              text: `Saved server "${result.server.alias}" (${result.server.host}:${result.server.port}).`,
            },
          ],
          structuredContent: asStructured(result),
        };
      } catch (err) {
        return appError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'app_delete_server',
    {
      title: 'Delete SSH Server',
      description: 'App-only: delete an SSH server, remove encrypted secrets, and close pooled connection.',
      inputSchema: deleteServerSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const { alias, result } = deleteServerAction(store, sshManager, args);
        return {
          content: [{ type: 'text', text: `Deleted server "${alias ?? args.serverId}".` }],
          structuredContent: asStructured(result),
        };
      } catch (err) {
        return appError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'app_test_server',
    {
      title: 'Test SSH Server Connection',
      description: 'App-only: test a saved SSH server or unsaved form connection parameters.',
      inputSchema: testServerSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result = await testServerAction(sshManager, args);
      return {
        content: [{ type: 'text', text: result.message }],
        structuredContent: asStructured(result),
      };
    },
  );

  server.registerTool(
    'app_console_exec',
    {
      title: 'Execute Command in Console Session',
      description: 'App-only: execute a command in the persistent CWD console session for a server.',
      inputSchema: consoleExecSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const { serverAlias, result } = await consoleExecAction(store, sshManager, args);
        return {
          content: [
            {
              type: 'text',
              text: `[${serverAlias}] ${args.command} -> exit=${result.exitCode ?? 'null'} (${result.durationMs}ms, cwd=${result.cwd})`,
            },
          ],
          structuredContent: asStructured(result),
        };
      } catch (err) {
        return appError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'app_console_cancel',
    {
      title: 'Cancel Running Console Command',
      description: 'App-only: abort the active console command on a server.',
      inputSchema: consoleCancelSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result = consoleCancelAction(sshManager, args);
      return {
        content: [
          {
            type: 'text',
            text: result.cancelled
              ? 'Sent abort signal to active console command.'
              : 'No active command is running.',
          },
        ],
        structuredContent: asStructured(result),
      };
    },
  );

  server.registerTool(
    'app_console_reset_cwd',
    {
      title: 'Reset Console Working Directory',
      description: 'App-only: reset a server console session cwd back to defaultCwd or ~.',
      inputSchema: consoleResetCwdSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const result = consoleResetCwdAction(sshManager, args);
        return {
          content: [{ type: 'text', text: `Reset console working directory to ${result.cwd}.` }],
          structuredContent: asStructured(result),
        };
      } catch (err) {
        return appError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'app_get_audit_log',
    {
      title: 'Get SSH Audit Log',
      description: 'App-only: query recent AI and console operation audit entries.',
      inputSchema: getAuditLogSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result = getAuditLogAction(store, args);
      return {
        content: [{ type: 'text', text: `Returned ${result.audit.length} audit entry(ies).` }],
        structuredContent: asStructured(result),
      };
    },
  );

  server.registerTool(
    'app_clear_audit_log',
    {
      title: 'Clear SSH Audit Log',
      description: 'App-only: clear audit log entries globally or for a single server.',
      inputSchema: clearAuditLogSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result = clearAuditLogAction(store, args);
      return {
        content: [{ type: 'text', text: 'Cleared audit log entries.' }],
        structuredContent: asStructured(result),
      };
    },
  );

  server.registerTool(
    'app_pty_open',
    {
      title: 'Open Interactive SSH PTY Shell',
      description:
        'App-only: open or reattach to an interactive SSH2 PTY shell (xterm-256color) for a server.',
      inputSchema: ptyOpenSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const { serverAlias, result } = await ptyOpenAction(store, sshManager, args);
        return {
          content: [
            {
              type: 'text',
              text: result.reattached
                ? `Reattached to interactive PTY session on "${serverAlias}" (${result.cols}x${result.rows}).`
                : `Opened interactive PTY session on "${serverAlias}" (${result.cols}x${result.rows}).`,
            },
          ],
          structuredContent: asStructured(result),
        };
      } catch (err) {
        return appError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'app_pty_read',
    {
      title: 'Read Output from SSH PTY Shell',
      description: 'App-only: long-poll read UTF-8 output chunks from an active SSH2 PTY session.',
      inputSchema: ptyReadSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result = await ptyReadAction(sshManager, args);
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

  server.registerTool(
    'app_pty_write',
    {
      title: 'Write Input to SSH PTY Shell',
      description: 'App-only: write raw keystrokes, control characters, or pasted text to a PTY session.',
      inputSchema: ptyWriteSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result = ptyWriteAction(sshManager, args);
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

  server.registerTool(
    'app_pty_resize',
    {
      title: 'Resize SSH PTY Shell',
      description: 'App-only: update PTY window dimensions (cols/rows) via SSH window-change.',
      inputSchema: ptyResizeSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result = ptyResizeAction(sshManager, args);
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

  server.registerTool(
    'app_pty_close',
    {
      title: 'Close SSH PTY Shell',
      description: 'App-only: close an active SSH2 PTY shell session and wake any pending readers.',
      inputSchema: ptyCloseSchema.shape,
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result = ptyCloseAction(sshManager, args);
      return {
        content: [{ type: 'text', text: 'Closed interactive PTY session.' }],
        structuredContent: asStructured(result),
      };
    },
  );
}
