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
  type PanelIntent,
  type PtyCloseResult,
  type PtyOpenResult,
  type PtyReadResult,
  type PtyResizeResult,
  type PtyWriteResult,
  type ServerTestResult,
} from '../shared/types.js';
import type { SshManager } from './ssh-manager.js';
import type { DataStore } from './store.js';

export const getStateSchema = z.object({
  consumeIntent: z.boolean().optional(),
});

export const saveServerSchema = z.object({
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
});

export const deleteServerSchema = z.object({
  serverId: z.string().min(1),
});

export const testServerSchema = z.object({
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
});

export const consoleExecSchema = z.object({
  serverId: z.string().min(1),
  command: z.string().min(1),
  timeoutMs: z.number().int().min(1000).max(300000).optional(),
});

export const consoleCancelSchema = z.object({
  serverId: z.string().min(1),
});

export const consoleResetCwdSchema = z.object({
  serverId: z.string().min(1),
});

export const getAuditLogSchema = z.object({
  serverId: z.string().optional(),
  source: z.enum(['ai', 'console']).optional(),
  limit: z.number().int().min(1).max(MAX_AUDIT_ENTRIES).optional(),
});

export const clearAuditLogSchema = z.object({
  serverId: z.string().optional(),
});

export const ptyOpenSchema = z.object({
  serverId: z.string().min(1),
  cols: z.number().int().min(1).max(1000).optional(),
  rows: z.number().int().min(1).max(1000).optional(),
  forceNew: z.boolean().optional(),
});

export const ptyReadSchema = z.object({
  sessionId: z.string().min(1),
  cursor: z.number().int().min(0),
  waitMs: z.number().min(0).max(60000).optional(),
});

export const ptyWriteSchema = z.object({
  sessionId: z.string().min(1),
  data: z.string(),
});

export const ptyResizeSchema = z.object({
  sessionId: z.string().min(1),
  cols: z.number().int().min(1).max(1000),
  rows: z.number().int().min(1).max(1000),
});

export const ptyCloseSchema = z.object({
  sessionId: z.string().min(1),
});

export function buildAppState(store: DataStore, sshManager: SshManager): AppStatePayload {
  return {
    servers: store.listServers(),
    cwds: sshManager.getAllConsoleCwds(),
    audit: store.getAuditLog(),
  };
}

export function getAppStateAction(
  store: DataStore,
  sshManager: SshManager,
  consumeIntent = false,
): AppStatePayload {
  const state = buildAppState(store, sshManager);
  if (!consumeIntent) {
    return state;
  }
  const intent = store.consumePanelIntent();
  return intent ? { ...state, intent } : state;
}

export function consumePanelIntentAction(store: DataStore): { intent: PanelIntent | null } {
  return { intent: store.consumePanelIntent() };
}

export function saveServerAction(
  store: DataStore,
  sshManager: SshManager,
  args: z.infer<typeof saveServerSchema>,
): AppSaveServerResult {
  const saved = store.saveServer(args);
  sshManager.invalidateServer(saved.id);
  const state = buildAppState(store, sshManager);
  return { server: saved, state };
}

export function deleteServerAction(
  store: DataStore,
  sshManager: SshManager,
  args: z.infer<typeof deleteServerSchema>,
): { alias?: string; result: AppDeleteServerResult } {
  const existing = store.getServerById(args.serverId);
  const deleted = store.deleteServer(args.serverId);
  if (!deleted) {
    throw new Error(`Server not found (id=${args.serverId}).`);
  }
  sshManager.invalidateServer(args.serverId);
  const state = buildAppState(store, sshManager);
  return {
    alias: existing?.alias,
    result: { deletedId: args.serverId, state },
  };
}

export function testServerAction(
  sshManager: SshManager,
  args: z.infer<typeof testServerSchema>,
): Promise<ServerTestResult> {
  return sshManager.testConnection(args);
}

export async function consoleExecAction(
  store: DataStore,
  sshManager: SshManager,
  args: z.infer<typeof consoleExecSchema>,
): Promise<{ serverAlias: string; result: ConsoleExecResult }> {
  const target = store.getServerById(args.serverId);
  if (!target) {
    throw new Error(`Server not found (id=${args.serverId}).`);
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

    return {
      serverAlias: target.alias,
      result: {
        ...execResult,
        auditId: auditEntry.id,
      },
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
    throw new Error(`Console command failed: ${message}`);
  }
}

export function consoleCancelAction(
  sshManager: SshManager,
  args: z.infer<typeof consoleCancelSchema>,
): AppConsoleCancelResult {
  return {
    serverId: args.serverId,
    cancelled: sshManager.cancelConsoleCommand(args.serverId),
  };
}

export function consoleResetCwdAction(
  sshManager: SshManager,
  args: z.infer<typeof consoleResetCwdSchema>,
): AppConsoleResetCwdResult {
  return {
    serverId: args.serverId,
    cwd: sshManager.resetConsoleCwd(args.serverId),
  };
}

export function getAuditLogAction(
  store: DataStore,
  args: z.infer<typeof getAuditLogSchema>,
): AppGetAuditLogResult {
  const audit = store.getAuditLog({
    serverId: args.serverId,
    source: args.source,
    limit: args.limit,
  });
  return { audit };
}

export function clearAuditLogAction(
  store: DataStore,
  args: z.infer<typeof clearAuditLogSchema>,
): AppClearAuditLogResult {
  return {
    cleared: true,
    audit: store.clearAuditLog(args.serverId),
  };
}

export async function ptyOpenAction(
  store: DataStore,
  sshManager: SshManager,
  args: z.infer<typeof ptyOpenSchema>,
): Promise<{ serverAlias: string; result: PtyOpenResult }> {
  const target = store.getServerById(args.serverId);
  if (!target) {
    throw new Error(`Server not found (id=${args.serverId}).`);
  }

  const startedAt = Date.now();
  try {
    const result = await sshManager.openPty(args.serverId, {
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

    return { serverAlias: target.alias, result };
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
    throw new Error(`Failed to open interactive PTY shell: ${message}`);
  }
}

export function ptyReadAction(
  sshManager: SshManager,
  args: z.infer<typeof ptyReadSchema>,
): Promise<PtyReadResult> {
  return sshManager.readPty(args.sessionId, args.cursor, args.waitMs);
}

export function ptyWriteAction(
  sshManager: SshManager,
  args: z.infer<typeof ptyWriteSchema>,
): PtyWriteResult {
  return sshManager.writePty(args.sessionId, args.data);
}

export function ptyResizeAction(
  sshManager: SshManager,
  args: z.infer<typeof ptyResizeSchema>,
): PtyResizeResult {
  return sshManager.resizePty(args.sessionId, args.cols, args.rows);
}

export function ptyCloseAction(
  sshManager: SshManager,
  args: z.infer<typeof ptyCloseSchema>,
): PtyCloseResult {
  return sshManager.closePty(args.sessionId);
}
