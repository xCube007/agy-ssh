export type AuthType = 'password' | 'privateKey';

export type PermissionMode = 'permissive' | 'standard' | 'readonly';

export type AuditSource = 'ai' | 'console';

export type PanelTab = 'servers' | 'console' | 'activity';

export type PolicyDecision = 'allow' | 'force_ask' | 'deny';

export const SIDECAR_ID = 'agy-ssh/ssh-manager';
export const SIDECAR_VIEW_LINK = `sidecar://${SIDECAR_ID}/`;
export const APP_RESOURCE_URI = 'ui://agy-ssh/app.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const DEFAULT_SSH_PORT = 22;
export const MAX_AUDIT_ENTRIES = 500;
export const MAX_OUTPUT_BYTES = 256 * 1024;
export const MAX_READ_FILE_BYTES = 1024 * 1024;

export interface ServerConfig {
  id: string;
  alias: string;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  privateKeyPath?: string;
  hasPassword: boolean;
  hasPassphrase: boolean;
  defaultCwd?: string;
  description?: string;
  tags: string[];
  permissionMode: PermissionMode;
  aiEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ServerSecret {
  password?: string;
  passphrase?: string;
}

export interface ServerSaveInput {
  id?: string;
  alias: string;
  host: string;
  port?: number;
  username: string;
  authType: AuthType;
  privateKeyPath?: string;
  password?: string;
  passphrase?: string;
  clearPassword?: boolean;
  clearPassphrase?: boolean;
  defaultCwd?: string;
  description?: string;
  tags?: string[];
  permissionMode?: PermissionMode;
  aiEnabled?: boolean;
}

export interface ServerTestInput {
  serverId?: string;
  alias?: string;
  host?: string;
  port?: number;
  username?: string;
  authType?: AuthType;
  privateKeyPath?: string;
  password?: string;
  passphrase?: string;
  timeoutMs?: number;
}

export interface ServerTestSystemInfo {
  uname?: string;
  whoami?: string;
  home?: string;
}

export interface ServerTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  systemInfo?: ServerTestSystemInfo;
  error?: string;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal?: string;
  cwd: string;
  durationMs: number;
  truncated: boolean;
  aborted: boolean;
}

export interface ConsoleSessionState {
  serverId: string;
  cwd: string;
  running: boolean;
  lastCommandAt?: string;
}

export interface ConsoleExecResult extends CommandResult {
  serverId: string;
  serverAlias: string;
  command: string;
  previousCwd: string;
  timestamp: string;
  auditId?: string;
}

export interface SftpFileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory' | 'symlink' | 'other';
  size: number;
  permissions: string;
  modifiedAt: string;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  serverId: string;
  serverAlias: string;
  source: AuditSource;
  action: string;
  summary: string;
  cwd?: string;
  exitCode?: number | null;
  ok: boolean;
  durationMs: number;
  error?: string;
}

export interface OpenPanelPrefill {
  alias?: string;
  host?: string;
  port?: number;
  username?: string;
  description?: string;
  tags?: string[];
}

export interface OpenPanelPayload {
  tab?: PanelTab;
  serverAlias?: string;
  prefill?: OpenPanelPrefill;
}

export interface PanelIntent extends OpenPanelPayload {
  createdAt: string;
}

export interface AppStatePayload {
  servers: ServerConfig[];
  cwds: Record<string, string>;
  audit: AuditEntry[];
  intent?: PanelIntent | null;
}

export interface OpenPanelToolResult extends AppStatePayload, OpenPanelPayload {}

export interface AppSaveServerResult {
  server: ServerConfig;
  state: AppStatePayload;
}

export interface AppDeleteServerInput {
  serverId: string;
}

export interface AppDeleteServerResult {
  deletedId: string;
  state: AppStatePayload;
}

export interface AppConsoleExecInput {
  serverId: string;
  command: string;
  timeoutMs?: number;
}

export interface AppConsoleCancelInput {
  serverId: string;
}

export interface AppConsoleCancelResult {
  serverId: string;
  cancelled: boolean;
}

export interface AppConsoleResetCwdInput {
  serverId: string;
}

export interface AppConsoleResetCwdResult {
  serverId: string;
  cwd: string;
}

export interface AppGetAuditLogInput {
  serverId?: string;
  source?: AuditSource;
  limit?: number;
}

export interface AppGetAuditLogResult {
  audit: AuditEntry[];
}

export interface AppClearAuditLogInput {
  serverId?: string;
}

export interface AppClearAuditLogResult {
  cleared: boolean;
  audit: AuditEntry[];
}

export interface PtyOpenInput {
  serverId: string;
  cols?: number;
  rows?: number;
  forceNew?: boolean;
}

export interface PtyOpenResult {
  sessionId: string;
  serverId: string;
  cols: number;
  rows: number;
  reattached: boolean;
  bufferedData: string;
  cursor: number;
}

export interface PtyReadInput {
  sessionId: string;
  cursor: number;
  waitMs?: number;
}

export interface PtyReadResult {
  sessionId: string;
  data: string;
  cursor: number;
  closed: boolean;
  exitCode?: number | null;
  signal?: string | null;
}

export interface PtyWriteInput {
  sessionId: string;
  data: string;
}

export interface PtyWriteResult {
  sessionId: string;
  ok: boolean;
  closed: boolean;
}

export interface PtyResizeInput {
  sessionId: string;
  cols: number;
  rows: number;
}

export interface PtyResizeResult {
  sessionId: string;
  cols: number;
  rows: number;
  ok: boolean;
}

export interface PtyCloseInput {
  sessionId: string;
}

export interface PtyCloseResult {
  sessionId: string;
  closed: boolean;
}

export interface PolicyEvaluationInput {
  server: Pick<ServerConfig, 'alias' | 'permissionMode' | 'aiEnabled'>;
  tool: string;
  command?: string;
  remotePath?: string;
}

export interface PolicyEvaluationResult {
  decision: PolicyDecision;
  reason: string;
}
