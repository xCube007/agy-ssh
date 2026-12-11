import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SSH_PORT,
  MAX_AUDIT_ENTRIES,
  type AuditEntry,
  type AuditSource,
  type AuthType,
  type OpenPanelPayload,
  type PanelIntent,
  type PermissionMode,
  type ServerConfig,
  type ServerSaveInput,
  type ServerSecret,
} from '../shared/types.js';
import { SecretCrypto, type SecretCryptoOptions } from './crypto.js';

interface ServersFileSchema {
  version: 1;
  servers: ServerConfig[];
}

interface SecretsFileSchema {
  version: 1;
  secrets: Record<string, string>;
}

interface AuditFileSchema {
  version: 1;
  entries: AuditEntry[];
}

const SERVERS_FILENAME = 'servers.json';
const SECRETS_FILENAME = 'secrets.enc.json';
const AUDIT_FILENAME = 'audit.json';
const PANEL_INTENT_FILENAME = 'panel-intent.json';
const PANEL_INTENT_TTL_MS = 2 * 60 * 1000;

function writeJsonAtomicSync(filePath: string, data: unknown, mode = 0o600): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode });
  try {
    fs.chmodSync(tmpPath, mode);
  } catch {
    // chmod is best-effort on Windows
  }
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    // On Windows, transient antivirus/index locks can occasionally cause EPERM/EBUSY on rename
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
      try {
        fs.copyFileSync(tmpPath, filePath);
        fs.rmSync(tmpPath, { force: true });
        return;
      } catch {
        // fall through to cleanup and rethrow original error
      }
    }
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

function readJsonSafeSync<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) {
    return fallback;
  }
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) {
    return fallback;
  }
  return JSON.parse(raw) as T;
}

function sanitizeServerConfig(server: ServerConfig): ServerConfig {
  const cleaned: ServerConfig = {
    id: server.id,
    alias: server.alias,
    host: server.host,
    port: server.port,
    username: server.username,
    authType: server.authType,
    hasPassword: Boolean(server.hasPassword),
    hasPassphrase: Boolean(server.hasPassphrase),
    tags: Array.isArray(server.tags) ? [...server.tags] : [],
    permissionMode: server.permissionMode,
    aiEnabled: Boolean(server.aiEnabled),
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  };
  if (server.privateKeyPath) {
    cleaned.privateKeyPath = server.privateKeyPath;
  }
  if (server.defaultCwd) {
    cleaned.defaultCwd = server.defaultCwd;
  }
  if (server.description) {
    cleaned.description = server.description;
  }
  return cleaned;
}

function normalizeTags(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

function validateAuthType(authType: unknown): AuthType {
  if (authType === 'password' || authType === 'privateKey') {
    return authType;
  }
  throw new Error(`Invalid authType "${String(authType)}". Expected "password" or "privateKey".`);
}

function validatePermissionMode(mode?: unknown): PermissionMode {
  if (mode === undefined) return 'standard';
  if (mode === 'permissive' || mode === 'standard' || mode === 'readonly') {
    return mode;
  }
  throw new Error(
    `Invalid permissionMode "${String(mode)}". Expected "permissive", "standard", or "readonly".`,
  );
}

export interface DataStoreOptions {
  crypto?: SecretCrypto;
  cryptoOptions?: Omit<SecretCryptoOptions, 'dataDir'>;
}

export class DataStore {
  readonly dataDir: string;
  private readonly serversPath: string;
  private readonly secretsPath: string;
  private readonly auditPath: string;
  private readonly panelIntentPath: string;
  private readonly crypto: SecretCrypto;

  constructor(dataDir: string, options: DataStoreOptions = {}) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.serversPath = path.join(this.dataDir, SERVERS_FILENAME);
    this.secretsPath = path.join(this.dataDir, SECRETS_FILENAME);
    this.auditPath = path.join(this.dataDir, AUDIT_FILENAME);
    this.panelIntentPath = path.join(this.dataDir, PANEL_INTENT_FILENAME);
    this.crypto =
      options.crypto ??
      new SecretCrypto({
        dataDir: this.dataDir,
        ...options.cryptoOptions,
      });
  }

  private readServersFile(): ServersFileSchema {
    const parsed = readJsonSafeSync<Partial<ServersFileSchema>>(this.serversPath, {
      version: 1,
      servers: [],
    });
    const servers = Array.isArray(parsed.servers)
      ? parsed.servers.map((s) => sanitizeServerConfig(s))
      : [];
    return { version: 1, servers };
  }

  private writeServersFile(servers: ServerConfig[]): void {
    const payload: ServersFileSchema = {
      version: 1,
      servers: servers.map((s) => sanitizeServerConfig(s)),
    };
    writeJsonAtomicSync(this.serversPath, payload, 0o644);
  }

  private readSecretsFile(): SecretsFileSchema {
    const parsed = readJsonSafeSync<Partial<SecretsFileSchema>>(this.secretsPath, {
      version: 1,
      secrets: {},
    });
    const secrets =
      parsed.secrets && typeof parsed.secrets === 'object' ? { ...parsed.secrets } : {};
    return { version: 1, secrets };
  }

  private writeSecretsFile(secrets: Record<string, string>): void {
    const payload: SecretsFileSchema = {
      version: 1,
      secrets,
    };
    writeJsonAtomicSync(this.secretsPath, payload, 0o600);
  }

  private readAuditFile(): AuditFileSchema {
    const parsed = readJsonSafeSync<Partial<AuditFileSchema>>(this.auditPath, {
      version: 1,
      entries: [],
    });
    const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    return { version: 1, entries };
  }

  private writeAuditFile(entries: AuditEntry[]): void {
    const payload: AuditFileSchema = {
      version: 1,
      entries: entries.slice(0, MAX_AUDIT_ENTRIES),
    };
    writeJsonAtomicSync(this.auditPath, payload, 0o644);
  }

  listServers(): ServerConfig[] {
    return this.readServersFile().servers;
  }

  getServerById(id: string): ServerConfig | undefined {
    const trimmed = id.trim();
    if (!trimmed) return undefined;
    return this.listServers().find((s) => s.id === trimmed);
  }

  getServerByAlias(alias: string): ServerConfig | undefined {
    const target = alias.trim().toLowerCase();
    if (!target) return undefined;
    return this.listServers().find((s) => s.alias.toLowerCase() === target);
  }

  resolveServer(idOrAlias: string): ServerConfig | undefined {
    const trimmed = idOrAlias.trim();
    if (!trimmed) return undefined;
    const servers = this.listServers();
    const byId = servers.find((s) => s.id === trimmed);
    if (byId) return byId;
    const lower = trimmed.toLowerCase();
    return servers.find((s) => s.alias.toLowerCase() === lower);
  }

  getServerSecret(serverId: string): ServerSecret {
    const secretsFile = this.readSecretsFile();
    const encrypted = secretsFile.secrets[serverId];
    if (!encrypted) {
      return {};
    }
    const decoded = this.crypto.decryptJson<ServerSecret>(encrypted);
    const result: ServerSecret = {};
    if (typeof decoded.password === 'string' && decoded.password.length > 0) {
      result.password = decoded.password;
    }
    if (typeof decoded.passphrase === 'string' && decoded.passphrase.length > 0) {
      result.passphrase = decoded.passphrase;
    }
    return result;
  }

  saveServer(input: ServerSaveInput): ServerConfig {
    const alias = input.alias?.trim();
    const host = input.host?.trim();
    const username = input.username?.trim();
    const authType = validateAuthType(input.authType);
    const permissionMode = validatePermissionMode(input.permissionMode);

    if (!alias) {
      throw new Error('服务器别名 (alias) 不能为空。');
    }
    if (!host) {
      throw new Error('服务器地址 (host) 不能为空。');
    }
    if (!username) {
      throw new Error('用户名 (username) 不能为空。');
    }

    const port = input.port === undefined ? DEFAULT_SSH_PORT : Number(input.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`端口 (port) 无效：${String(input.port)}，应为 1-65535 之间的整数。`);
    }

    const privateKeyPath = input.privateKeyPath?.trim() || undefined;
    if (authType === 'privateKey' && !privateKeyPath) {
      throw new Error('私钥认证模式下必须提供私钥文件路径 (privateKeyPath)。');
    }

    const serversFile = this.readServersFile();
    const existingIndex = input.id
      ? serversFile.servers.findIndex((s) => s.id === input.id)
      : -1;
    const existing = existingIndex >= 0 ? serversFile.servers[existingIndex] : undefined;

    // Enforce case-insensitive alias uniqueness across servers
    const aliasLower = alias.toLowerCase();
    const duplicate = serversFile.servers.find(
      (s) => s.alias.toLowerCase() === aliasLower && s.id !== existing?.id,
    );
    if (duplicate) {
      throw new Error(`服务器别名 "${alias}" 已存在（与 "${duplicate.alias}" 冲突），请使用其他别名。`);
    }

    const now = new Date().toISOString();
    const id = existing?.id ?? input.id?.trim() ?? crypto.randomUUID();

    // Load existing secret when updating so omitted password/passphrase are preserved
    const secretsFile = this.readSecretsFile();
    let currentSecret: ServerSecret = {};
    if (secretsFile.secrets[id]) {
      try {
        currentSecret = this.crypto.decryptJson<ServerSecret>(secretsFile.secrets[id]);
      } catch {
        currentSecret = {};
      }
    }

    const nextSecret: ServerSecret = {};

    if (input.clearPassword) {
      // explicitly cleared
    } else if (typeof input.password === 'string' && input.password.length > 0) {
      nextSecret.password = input.password;
    } else if (currentSecret.password) {
      nextSecret.password = currentSecret.password;
    }

    if (input.clearPassphrase) {
      // explicitly cleared
    } else if (typeof input.passphrase === 'string' && input.passphrase.length > 0) {
      nextSecret.passphrase = input.passphrase;
    } else if (currentSecret.passphrase) {
      nextSecret.passphrase = currentSecret.passphrase;
    }

    if (nextSecret.password || nextSecret.passphrase) {
      secretsFile.secrets[id] = this.crypto.encryptJson(nextSecret);
    } else {
      delete secretsFile.secrets[id];
    }

    const nextConfig: ServerConfig = sanitizeServerConfig({
      id,
      alias,
      host,
      port,
      username,
      authType,
      privateKeyPath,
      hasPassword: Boolean(nextSecret.password),
      hasPassphrase: Boolean(nextSecret.passphrase),
      defaultCwd: input.defaultCwd?.trim() || undefined,
      description: input.description?.trim() || undefined,
      tags: normalizeTags(input.tags ?? existing?.tags),
      permissionMode,
      aiEnabled: input.aiEnabled ?? existing?.aiEnabled ?? true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });

    // Write encrypted secrets first, then non-secret server metadata
    this.writeSecretsFile(secretsFile.secrets);

    const nextServers = [...serversFile.servers];
    if (existingIndex >= 0) {
      nextServers[existingIndex] = nextConfig;
    } else {
      nextServers.push(nextConfig);
    }
    this.writeServersFile(nextServers);

    return nextConfig;
  }

  deleteServer(serverId: string): boolean {
    const trimmed = serverId.trim();
    if (!trimmed) return false;

    const serversFile = this.readServersFile();
    const nextServers = serversFile.servers.filter((s) => s.id !== trimmed);
    const existed = nextServers.length !== serversFile.servers.length;
    if (!existed) {
      return false;
    }

    const secretsFile = this.readSecretsFile();
    if (trimmed in secretsFile.secrets) {
      delete secretsFile.secrets[trimmed];
      this.writeSecretsFile(secretsFile.secrets);
    }
    this.writeServersFile(nextServers);
    return true;
  }

  appendAudit(
    entry: Omit<AuditEntry, 'id' | 'timestamp'> & { id?: string; timestamp?: string },
  ): AuditEntry {
    const fullEntry: AuditEntry = {
      id: entry.id ?? crypto.randomUUID(),
      timestamp: entry.timestamp ?? new Date().toISOString(),
      serverId: entry.serverId,
      serverAlias: entry.serverAlias,
      source: entry.source,
      action: entry.action,
      summary: entry.summary,
      cwd: entry.cwd,
      exitCode: entry.exitCode,
      ok: entry.ok,
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      error: entry.error,
    };

    const auditFile = this.readAuditFile();
    const nextEntries = [fullEntry, ...auditFile.entries].slice(0, MAX_AUDIT_ENTRIES);
    this.writeAuditFile(nextEntries);
    return fullEntry;
  }

  getAuditLog(filter: { serverId?: string; source?: AuditSource; limit?: number } = {}): AuditEntry[] {
    let entries = this.readAuditFile().entries;
    if (filter.serverId) {
      entries = entries.filter((e) => e.serverId === filter.serverId);
    }
    if (filter.source) {
      entries = entries.filter((e) => e.source === filter.source);
    }
    if (filter.limit !== undefined && filter.limit > 0) {
      entries = entries.slice(0, Math.min(filter.limit, MAX_AUDIT_ENTRIES));
    }
    return entries;
  }

  clearAuditLog(serverId?: string): AuditEntry[] {
    if (!serverId) {
      this.writeAuditFile([]);
      return [];
    }
    const auditFile = this.readAuditFile();
    const remaining = auditFile.entries.filter((e) => e.serverId !== serverId);
    this.writeAuditFile(remaining);
    return remaining;
  }

  savePanelIntent(payload: OpenPanelPayload): PanelIntent {
    const intent: PanelIntent = {
      ...(payload.tab ? { tab: payload.tab } : {}),
      ...(payload.serverAlias ? { serverAlias: payload.serverAlias } : {}),
      ...(payload.prefill ? { prefill: payload.prefill } : {}),
      createdAt: new Date().toISOString(),
    };
    writeJsonAtomicSync(this.panelIntentPath, intent, 0o644);
    return intent;
  }

  consumePanelIntent(maxAgeMs = PANEL_INTENT_TTL_MS): PanelIntent | null {
    if (!fs.existsSync(this.panelIntentPath)) {
      return null;
    }
    let parsed: PanelIntent | null = null;
    try {
      parsed = readJsonSafeSync<PanelIntent | null>(this.panelIntentPath, null);
    } catch {
      parsed = null;
    }
    try {
      fs.rmSync(this.panelIntentPath, { force: true });
    } catch {
      // Ignore cleanup error if already removed concurrently
    }
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const ts = Date.parse(parsed.createdAt);
    if (!Number.isFinite(ts) || Date.now() - ts > maxAgeMs) {
      return null;
    }
    return parsed;
  }
}
