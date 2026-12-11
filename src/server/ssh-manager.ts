import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2';
import {
  DEFAULT_SSH_PORT,
  MAX_OUTPUT_BYTES,
  MAX_READ_FILE_BYTES,
  type AuthType,
  type CommandResult,
  type ConsoleExecResult,
  type ConsoleSessionState,
  type PtyCloseResult,
  type PtyOpenResult,
  type PtyReadResult,
  type PtyResizeResult,
  type PtyWriteResult,
  type ServerConfig,
  type ServerSecret,
  type ServerTestInput,
  type ServerTestResult,
  type ServerTestSystemInfo,
  type SftpFileEntry,
} from '../shared/types.js';
import type { DataStore } from './store.js';

const DEFAULT_IDLE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_KEEPALIVE_INTERVAL_MS = 15_000;
const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
const MAX_EXEC_TIMEOUT_MS = 300_000;
const MIN_EXEC_TIMEOUT_MS = 1_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

const PTY_DEFAULT_COLS = 80;
const PTY_DEFAULT_ROWS = 24;
const PTY_MIN_COLS = 2;
const PTY_MAX_COLS = 500;
const PTY_MIN_ROWS = 2;
const PTY_MAX_ROWS = 200;
const PTY_MAX_BUFFER_BYTES = 64 * 1024;
const PTY_DEFAULT_WAIT_MS = 8_000;
const PTY_MAX_WAIT_MS = 15_000;
const PTY_COALESCE_MS = 8;
const PTY_CLOSED_RETENTION_MS = 5 * 60 * 1000;

interface PtyChunk {
  startOffset: number;
  endOffset: number;
  text: string;
  byteLength: number;
}

interface PtySession {
  sessionId: string;
  serverId: string;
  stream: ClientChannel;
  cols: number;
  rows: number;
  decoder: StringDecoder;
  chunks: PtyChunk[];
  bufferedBytes: number;
  cursor: number;
  closed: boolean;
  exitCode: number | null;
  signal: string | null;
  waiters: Set<() => void>;
  createdAt: number;
  lastActivityAt: number;
  closedAt?: number;
}

interface PooledConnection {
  serverId: string;
  configSignature: string;
  client: Client;
  ready: boolean;
  lastUsedAt: number;
  idleTimer?: NodeJS.Timeout;
}

interface ConsoleSession {
  cwd: string;
  activeAbort?: AbortController;
  lastCommandAt?: string;
}

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
  maxOutputBytes?: number;
}

export interface SshManagerOptions {
  idleTtlMs?: number;
  keepaliveIntervalMs?: number;
}

export function expandHomePath(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === '~') {
    return os.homedir();
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function formatCdExpression(cwd: string): string {
  const trimmed = cwd.trim();
  if (!trimmed || trimmed === '~') {
    return '~';
  }
  if (trimmed.startsWith('~/')) {
    return `~/${shellQuote(trimmed.slice(2))}`;
  }
  return `-- ${shellQuote(trimmed)}`;
}

function clampTimeoutMs(timeoutMs?: number, fallback = DEFAULT_EXEC_TIMEOUT_MS): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
    return fallback;
  }
  return Math.min(MAX_EXEC_TIMEOUT_MS, Math.max(MIN_EXEC_TIMEOUT_MS, Math.round(timeoutMs)));
}

function buildConfigSignature(server: ServerConfig): string {
  return JSON.stringify([
    server.host,
    server.port,
    server.username,
    server.authType,
    server.privateKeyPath ?? '',
    server.updatedAt,
  ]);
}

function buildConnectConfig(
  params: {
    host: string;
    port: number;
    username: string;
    authType: AuthType;
    privateKeyPath?: string;
    secret: ServerSecret;
  },
  keepaliveIntervalMs: number,
  readyTimeoutMs: number,
): ConnectConfig {
  const config: ConnectConfig = {
    host: params.host,
    port: params.port,
    username: params.username,
    readyTimeout: readyTimeoutMs,
    keepaliveInterval: keepaliveIntervalMs,
    keepaliveCountMax: 3,
  };

  if (params.authType === 'password') {
    if (!params.secret.password) {
      throw new Error('缺少 SSH 密码，请在 SSH Manager 面板中配置密码后再连接。');
    }
    config.password = params.secret.password;
  } else if (params.authType === 'privateKey') {
    if (!params.privateKeyPath) {
      throw new Error('缺少私钥文件路径 (privateKeyPath)。');
    }
    const resolvedKeyPath = expandHomePath(params.privateKeyPath);
    if (!fs.existsSync(resolvedKeyPath)) {
      throw new Error(`找不到私钥文件：${resolvedKeyPath}`);
    }
    try {
      config.privateKey = fs.readFileSync(resolvedKeyPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`读取私钥文件失败 (${resolvedKeyPath})：${msg}`);
    }
    if (params.secret.passphrase) {
      config.passphrase = params.secret.passphrase;
    }
  } else {
    throw new Error(`不支持的认证类型：${String(params.authType)}`);
  }

  return config;
}

function connectClient(config: ConnectConfig): Promise<Client> {
  return new Promise<Client>((resolve, reject) => {
    const client = new Client();
    let settled = false;

    const onReady = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(client);
    };

    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        client.end();
        client.destroy();
      } catch {
        // ignore
      }
      reject(err);
    };

    const onClose = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('SSH 连接在握手完成前已关闭。'));
    };

    const cleanup = () => {
      client.off('ready', onReady);
      client.off('error', onError);
      client.off('close', onClose);
    };

    client.on('ready', onReady);
    client.on('error', onError);
    client.on('close', onClose);

    try {
      client.connect(config);
    } catch (err) {
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function executeChannelCommand(
  client: Client,
  remoteCommand: string,
  options: {
    cwdLabel: string;
    timeoutMs: number;
    abortSignal?: AbortSignal;
    maxOutputBytes: number;
  },
): Promise<CommandResult> {
  const startedAt = Date.now();

  return new Promise<CommandResult>((resolve, reject) => {
    if (options.abortSignal?.aborted) {
      resolve({
        stdout: '',
        stderr: '命令已被取消。',
        exitCode: null,
        cwd: options.cwdLabel,
        durationMs: 0,
        truncated: false,
        aborted: true,
      });
      return;
    }

    client.exec(remoteCommand, (err, stream: ClientChannel) => {
      if (err) {
        reject(err);
        return;
      }

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncated = false;
      let aborted = false;
      let abortReason = '';
      let exitCode: number | null = null;
      let exitSignal: string | undefined;
      let finished = false;
      let forceFinishTimer: NodeJS.Timeout | undefined;

      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timeoutTimer);
        if (forceFinishTimer) clearTimeout(forceFinishTimer);
        options.abortSignal?.removeEventListener('abort', onAbort);

        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        let stderr = Buffer.concat(stderrChunks).toString('utf8');
        if (aborted && abortReason) {
          stderr = stderr ? `${stderr}\n${abortReason}` : abortReason;
        }

        resolve({
          stdout,
          stderr,
          exitCode,
          signal: exitSignal,
          cwd: options.cwdLabel,
          durationMs: Date.now() - startedAt,
          truncated,
          aborted,
        });
      };

      const terminateChannel = (reason: string) => {
        if (finished || aborted) return;
        aborted = true;
        abortReason = reason;
        try {
          stream.signal('TERM');
        } catch {
          // ignore if remote does not support signals
        }
        try {
          stream.close();
          stream.destroy();
        } catch {
          // ignore
        }
        forceFinishTimer = setTimeout(() => {
          finish();
        }, 250);
        forceFinishTimer.unref();
      };

      const onAbort = () => {
        terminateChannel('命令已手动中止。');
      };

      const timeoutTimer = setTimeout(() => {
        terminateChannel(`命令执行超时（超过 ${Math.round(options.timeoutMs / 1000)} 秒）。`);
      }, options.timeoutMs);
      timeoutTimer.unref();

      options.abortSignal?.addEventListener('abort', onAbort, { once: true });

      stream.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (stdoutBytes < options.maxOutputBytes) {
          const remaining = options.maxOutputBytes - stdoutBytes;
          if (buf.length <= remaining) {
            stdoutChunks.push(buf);
            stdoutBytes += buf.length;
          } else {
            stdoutChunks.push(buf.subarray(0, remaining));
            stdoutBytes = options.maxOutputBytes;
            truncated = true;
          }
        } else {
          truncated = true;
        }
      });

      stream.stderr.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (stderrBytes < options.maxOutputBytes) {
          const remaining = options.maxOutputBytes - stderrBytes;
          if (buf.length <= remaining) {
            stderrChunks.push(buf);
            stderrBytes += buf.length;
          } else {
            stderrChunks.push(buf.subarray(0, remaining));
            stderrBytes = options.maxOutputBytes;
            truncated = true;
          }
        } else {
          truncated = true;
        }
      });

      stream.on('exit', (code: number | null, signal?: string) => {
        exitCode = typeof code === 'number' ? code : null;
        if (signal) {
          exitSignal = signal;
        }
      });

      stream.on('close', (code?: number | null, signal?: string) => {
        if (exitCode === null && typeof code === 'number') {
          exitCode = code;
        }
        if (!exitSignal && signal) {
          exitSignal = signal;
        }
        finish();
      });

      stream.on('error', (streamErr: Error) => {
        if (!aborted) {
          const msg = streamErr.message || String(streamErr);
          stderrChunks.push(Buffer.from(msg, 'utf8'));
        }
        finish();
      });
    });
  });
}

function getSftp(client: Client): Promise<SFTPWrapper> {
  return new Promise<SFTPWrapper>((resolve, reject) => {
    client.sftp((err, sftp) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(sftp);
    });
  });
}

function resolveRemotePath(sftp: SFTPWrapper, remotePath: string): Promise<string> {
  const trimmed = remotePath.trim();
  if (!trimmed || trimmed === '~' || trimmed.startsWith('~/')) {
    return new Promise<string>((resolve) => {
      sftp.realpath('.', (err, absHome) => {
        if (err || !absHome) {
          resolve(trimmed === '~' || !trimmed ? '.' : trimmed);
          return;
        }
        if (!trimmed || trimmed === '~') {
          resolve(absHome);
          return;
        }
        const suffix = trimmed.slice(2);
        resolve(path.posix.join(absHome, suffix));
      });
    });
  }
  return Promise.resolve(trimmed);
}

function classifySftpEntryType(mode: number | undefined, longname: string): SftpFileEntry['type'] {
  if (typeof mode === 'number' && mode > 0) {
    const fileTypeBits = mode & 0o170000;
    if (fileTypeBits === 0o040000) return 'directory';
    if (fileTypeBits === 0o100000) return 'file';
    if (fileTypeBits === 0o120000) return 'symlink';
  }
  const firstChar = longname.trim().charAt(0);
  if (firstChar === 'd') return 'directory';
  if (firstChar === '-') return 'file';
  if (firstChar === 'l') return 'symlink';
  return 'other';
}

function formatPermissions(mode: number | undefined, longname: string): string {
  const fromLongname = longname.trim().split(/\s+/)[0];
  if (fromLongname && fromLongname.length >= 10 && /^[dlcbps-][rwxstST-]{9}/.test(fromLongname)) {
    return fromLongname;
  }
  if (typeof mode === 'number') {
    return (mode & 0o7777).toString(8).padStart(4, '0');
  }
  return '----------';
}

export class SshManager {
  private readonly store: DataStore;
  private readonly idleTtlMs: number;
  private readonly keepaliveIntervalMs: number;
  private readonly pool = new Map<string, PooledConnection>();
  private readonly pendingConnects = new Map<string, Promise<Client>>();
  private readonly consoleSessions = new Map<string, ConsoleSession>();
  private readonly ptySessions = new Map<string, PtySession>();
  private readonly ptyByServerId = new Map<string, string>();

  constructor(store: DataStore, options: SshManagerOptions = {}) {
    this.store = store;
    this.idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
    this.keepaliveIntervalMs = options.keepaliveIntervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS;
  }

  private requireServer(serverId: string): ServerConfig {
    const server = this.store.getServerById(serverId);
    if (!server) {
      throw new Error(`找不到服务器 (id=${serverId})。`);
    }
    return server;
  }

  private hasOpenPty(serverId: string): boolean {
    const sessionId = this.ptyByServerId.get(serverId);
    if (!sessionId) return false;
    const session = this.ptySessions.get(sessionId);
    return Boolean(session && !session.closed);
  }

  private touchPooledConnection(entry: PooledConnection): void {
    entry.lastUsedAt = Date.now();
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
    }
    entry.idleTimer = setTimeout(() => {
      if (this.hasOpenPty(entry.serverId)) {
        this.touchPooledConnection(entry);
        return;
      }
      this.closePooledEntry(entry.serverId, entry);
    }, this.idleTtlMs);
    entry.idleTimer.unref();
  }

  private closePooledEntry(serverId: string, expectedEntry?: PooledConnection): void {
    const current = this.pool.get(serverId);
    if (!current) return;
    if (expectedEntry && current !== expectedEntry) return;

    this.pool.delete(serverId);
    if (current.idleTimer) {
      clearTimeout(current.idleTimer);
      current.idleTimer = undefined;
    }
    current.ready = false;
    try {
      current.client.end();
      current.client.destroy();
    } catch {
      // ignore
    }
  }

  invalidateServer(serverId: string): void {
    const ptySessionId = this.ptyByServerId.get(serverId);
    if (ptySessionId) {
      this.closePty(ptySessionId);
    }
    this.closePooledEntry(serverId);
    this.pendingConnects.delete(serverId);
    const session = this.consoleSessions.get(serverId);
    if (session?.activeAbort) {
      session.activeAbort.abort();
      session.activeAbort = undefined;
    }
    // If server was deleted, clean up session too
    if (!this.store.getServerById(serverId)) {
      this.consoleSessions.delete(serverId);
    }
  }

  private async getClient(serverId: string): Promise<Client> {
    const server = this.requireServer(serverId);
    const signature = buildConfigSignature(server);

    const existing = this.pool.get(serverId);
    if (existing && existing.ready && existing.configSignature === signature) {
      this.touchPooledConnection(existing);
      return existing.client;
    }
    if (existing) {
      this.closePooledEntry(serverId, existing);
    }

    const inflight = this.pendingConnects.get(serverId);
    if (inflight) {
      return inflight;
    }

    const connectPromise = (async () => {
      const secret = this.store.getServerSecret(serverId);
      const config = buildConnectConfig(
        {
          host: server.host,
          port: server.port,
          username: server.username,
          authType: server.authType,
          privateKeyPath: server.privateKeyPath,
          secret,
        },
        this.keepaliveIntervalMs,
        DEFAULT_CONNECT_TIMEOUT_MS,
      );

      const client = await connectClient(config);
      const pooled: PooledConnection = {
        serverId,
        configSignature: signature,
        client,
        ready: true,
        lastUsedAt: Date.now(),
      };

      const invalidateOnDrop = () => {
        this.closePooledEntry(serverId, pooled);
      };
      client.on('error', invalidateOnDrop);
      client.on('close', invalidateOnDrop);
      client.on('end', invalidateOnDrop);

      this.pool.set(serverId, pooled);
      this.touchPooledConnection(pooled);
      return client;
    })();

    this.pendingConnects.set(serverId, connectPromise);
    try {
      return await connectPromise;
    } finally {
      if (this.pendingConnects.get(serverId) === connectPromise) {
        this.pendingConnects.delete(serverId);
      }
    }
  }

  async exec(serverId: string, command: string, options: ExecOptions = {}): Promise<CommandResult> {
    const server = this.requireServer(serverId);
    const client = await this.getClient(serverId);
    const timeoutMs = clampTimeoutMs(options.timeoutMs, DEFAULT_EXEC_TIMEOUT_MS);
    const maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
    const effectiveCwd = options.cwd?.trim() || server.defaultCwd?.trim() || '~';

    let remoteCommand = command;
    if (options.cwd?.trim()) {
      remoteCommand = `cd ${formatCdExpression(options.cwd)} && ${command}`;
    } else if (server.defaultCwd?.trim() && server.defaultCwd.trim() !== '~') {
      remoteCommand = `cd ${formatCdExpression(server.defaultCwd)} && ${command}`;
    }

    try {
      return await executeChannelCommand(client, remoteCommand, {
        cwdLabel: effectiveCwd,
        timeoutMs,
        abortSignal: options.abortSignal,
        maxOutputBytes,
      });
    } catch (err) {
      // Invalidate pool entry on channel-level transport failure
      this.closePooledEntry(serverId);
      throw err;
    }
  }

  private getOrCreateConsoleSession(server: ServerConfig): ConsoleSession {
    let session = this.consoleSessions.get(server.id);
    if (!session) {
      session = {
        cwd: server.defaultCwd?.trim() || '~',
      };
      this.consoleSessions.set(server.id, session);
    }
    return session;
  }

  getConsoleCwd(serverId: string): string {
    const server = this.store.getServerById(serverId);
    const session = this.consoleSessions.get(serverId);
    if (session) return session.cwd;
    return server?.defaultCwd?.trim() || '~';
  }

  getAllConsoleCwds(): Record<string, string> {
    const cwds: Record<string, string> = {};
    for (const server of this.store.listServers()) {
      cwds[server.id] = this.getConsoleCwd(server.id);
    }
    return cwds;
  }

  getConsoleSessionState(serverId: string): ConsoleSessionState {
    const server = this.requireServer(serverId);
    const session = this.getOrCreateConsoleSession(server);
    return {
      serverId: server.id,
      cwd: session.cwd,
      running: Boolean(session.activeAbort),
      lastCommandAt: session.lastCommandAt,
    };
  }

  resetConsoleCwd(serverId: string): string {
    const server = this.requireServer(serverId);
    const defaultCwd = server.defaultCwd?.trim() || '~';
    const session = this.getOrCreateConsoleSession(server);
    session.cwd = defaultCwd;
    return session.cwd;
  }

  cancelConsoleCommand(serverId: string): boolean {
    const session = this.consoleSessions.get(serverId);
    if (!session?.activeAbort) {
      return false;
    }
    session.activeAbort.abort();
    return true;
  }

  async execInConsole(
    serverId: string,
    command: string,
    options: { timeoutMs?: number } = {},
  ): Promise<ConsoleExecResult> {
    const server = this.requireServer(serverId);
    const session = this.getOrCreateConsoleSession(server);

    if (session.activeAbort) {
      throw new Error(`服务器 "${server.alias}" 终端当前已有命令正在运行，请等待完成或先点击中止。`);
    }

    const previousCwd = session.cwd;
    const abortController = new AbortController();
    session.activeAbort = abortController;
    session.lastCommandAt = new Date().toISOString();

    const nonce = crypto.randomBytes(8).toString('hex');
    const startTag = `__AGY_CWD_${nonce}__`;
    const endTag = `__AGY_END_${nonce}__`;

    const cdLine =
      previousCwd === '~'
        ? 'cd ~ 2>/dev/null || true'
        : `cd ${formatCdExpression(previousCwd)} 2>/dev/null || true`;

    const wrappedCommand = [
      cdLine,
      command,
      '__agy_ec=$?',
      `printf '\\n${startTag}%s${endTag}' "$(pwd)"`,
      'exit $__agy_ec',
    ].join('\n');

    try {
      const client = await this.getClient(serverId);
      const timeoutMs = clampTimeoutMs(options.timeoutMs, DEFAULT_EXEC_TIMEOUT_MS);
      const rawResult = await executeChannelCommand(client, wrappedCommand, {
        cwdLabel: previousCwd,
        timeoutMs,
        abortSignal: abortController.signal,
        maxOutputBytes: MAX_OUTPUT_BYTES,
      });

      let cleanedStdout = rawResult.stdout;
      let nextCwd = previousCwd;

      const markerRegex = new RegExp(`(?:\\r?\\n)?${startTag}([\\s\\S]*?)${endTag}`);
      const match = markerRegex.exec(cleanedStdout);
      if (match) {
        const extractedCwd = match[1].trim();
        cleanedStdout = cleanedStdout.replace(markerRegex, '');
        if (extractedCwd) {
          nextCwd = extractedCwd;
          session.cwd = nextCwd;
        }
      }

      return {
        ...rawResult,
        stdout: cleanedStdout,
        cwd: nextCwd,
        serverId: server.id,
        serverAlias: server.alias,
        command,
        previousCwd,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      this.closePooledEntry(serverId);
      throw err;
    } finally {
      if (session.activeAbort === abortController) {
        session.activeAbort = undefined;
      }
    }
  }

  private async withSftp<T>(serverId: string, fn: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
    const client = await this.getClient(serverId);
    const sftp = await getSftp(client);
    try {
      return await fn(sftp);
    } finally {
      try {
        sftp.end();
      } catch {
        // ignore
      }
    }
  }

  async listDir(
    serverId: string,
    remotePath = '~',
  ): Promise<{ path: string; entries: SftpFileEntry[] }> {
    return this.withSftp(serverId, async (sftp) => {
      const resolvedPath = await resolveRemotePath(sftp, remotePath);
      const rawEntries = await new Promise<
        Array<{ filename: string; longname: string; attrs: { mode?: number; size?: number; mtime?: number } }>
      >((resolve, reject) => {
        sftp.readdir(resolvedPath, (err, list) => {
          if (err) {
            reject(err);
            return;
          }
          resolve(list);
        });
      });

      const entries: SftpFileEntry[] = rawEntries.map((item) => ({
        name: item.filename,
        path: path.posix.join(resolvedPath, item.filename),
        type: classifySftpEntryType(item.attrs?.mode, item.longname ?? ''),
        size: item.attrs?.size ?? 0,
        permissions: formatPermissions(item.attrs?.mode, item.longname ?? ''),
        modifiedAt: new Date(((item.attrs?.mtime ?? 0) as number) * 1000).toISOString(),
      }));

      entries.sort((a, b) => {
        if (a.type === 'directory' && b.type !== 'directory') return -1;
        if (a.type !== 'directory' && b.type === 'directory') return 1;
        return a.name.localeCompare(b.name);
      });

      return { path: resolvedPath, entries };
    });
  }

  async readFile(
    serverId: string,
    remotePath: string,
    maxBytes = MAX_READ_FILE_BYTES,
  ): Promise<{ path: string; content: string; size: number; truncated: boolean }> {
    const effectiveLimit = Math.min(
      MAX_READ_FILE_BYTES,
      Math.max(1, Math.floor(maxBytes || MAX_READ_FILE_BYTES)),
    );

    return this.withSftp(serverId, async (sftp) => {
      const resolvedPath = await resolveRemotePath(sftp, remotePath);
      return new Promise<{ path: string; content: string; size: number; truncated: boolean }>(
        (resolve, reject) => {
          const stream = sftp.createReadStream(resolvedPath);
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          let truncated = false;
          let settled = false;

          const finish = () => {
            if (settled) return;
            settled = true;
            const buffer = Buffer.concat(chunks);
            resolve({
              path: resolvedPath,
              content: buffer.toString('utf8'),
              size: buffer.length,
              truncated,
            });
          };

          stream.on('data', (chunk: Buffer | string) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            const remaining = effectiveLimit - totalBytes;
            if (buf.length <= remaining) {
              chunks.push(buf);
              totalBytes += buf.length;
            } else {
              if (remaining > 0) {
                chunks.push(buf.subarray(0, remaining));
                totalBytes += remaining;
              }
              truncated = true;
              stream.destroy();
              finish();
            }
          });

          stream.on('end', finish);
          stream.on('close', finish);
          stream.on('error', (err: Error) => {
            if (settled) return;
            settled = true;
            reject(err);
          });
        },
      );
    });
  }

  async writeFile(
    serverId: string,
    remotePath: string,
    content: string,
    createBackup = false,
  ): Promise<{ path: string; bytesWritten: number; backupPath?: string }> {
    return this.withSftp(serverId, async (sftp) => {
      const resolvedPath = await resolveRemotePath(sftp, remotePath);
      let backupPath: string | undefined;

      if (createBackup) {
        const exists = await new Promise<boolean>((resolve) => {
          sftp.stat(resolvedPath, (err) => resolve(!err));
        });
        if (exists) {
          backupPath = `${resolvedPath}.bak.${Date.now()}`;
          await new Promise<void>((resolve, reject) => {
            const readStream = sftp.createReadStream(resolvedPath);
            const writeStream = sftp.createWriteStream(backupPath!);
            let failed = false;
            const onErr = (err: Error) => {
              if (failed) return;
              failed = true;
              readStream.destroy();
              writeStream.destroy();
              reject(err);
            };
            readStream.on('error', onErr);
            writeStream.on('error', onErr);
            writeStream.on('close', () => {
              if (!failed) resolve();
            });
            readStream.pipe(writeStream);
          });
        }
      }

      const data = Buffer.from(content, 'utf8');
      await new Promise<void>((resolve, reject) => {
        const stream = sftp.createWriteStream(resolvedPath);
        let settled = false;
        stream.on('error', (err: Error) => {
          if (settled) return;
          settled = true;
          reject(err);
        });
        stream.on('close', () => {
          if (settled) return;
          settled = true;
          resolve();
        });
        stream.end(data);
      });

      return {
        path: resolvedPath,
        bytesWritten: data.length,
        backupPath,
      };
    });
  }

  async uploadFile(
    serverId: string,
    localPath: string,
    remotePath: string,
  ): Promise<{
    localPath: string;
    remotePath: string;
    bytesTransferred: number;
    durationMs: number;
  }> {
    const startedAt = Date.now();
    const resolvedLocal = path.resolve(expandHomePath(localPath));
    const stat = await fs.promises.stat(resolvedLocal);
    if (!stat.isFile()) {
      throw new Error(`本地路径不是文件：${resolvedLocal}`);
    }

    return this.withSftp(serverId, async (sftp) => {
      const resolvedRemote = await resolveRemotePath(sftp, remotePath);
      let bytesTransferred = 0;

      await new Promise<void>((resolve, reject) => {
        const readStream = fs.createReadStream(resolvedLocal);
        const writeStream = sftp.createWriteStream(resolvedRemote);
        let settled = false;

        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          readStream.destroy();
          writeStream.destroy();
          reject(err);
        };

        readStream.on('data', (chunk: Buffer | string) => {
          bytesTransferred += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
        });
        readStream.on('error', fail);
        writeStream.on('error', fail);
        writeStream.on('close', () => {
          if (settled) return;
          settled = true;
          resolve();
        });

        readStream.pipe(writeStream);
      });

      return {
        localPath: resolvedLocal,
        remotePath: resolvedRemote,
        bytesTransferred,
        durationMs: Date.now() - startedAt,
      };
    });
  }

  async downloadFile(
    serverId: string,
    remotePath: string,
    localPath: string,
  ): Promise<{
    remotePath: string;
    localPath: string;
    bytesTransferred: number;
    durationMs: number;
  }> {
    const startedAt = Date.now();
    const resolvedLocal = path.resolve(expandHomePath(localPath));
    await fs.promises.mkdir(path.dirname(resolvedLocal), { recursive: true });

    return this.withSftp(serverId, async (sftp) => {
      const resolvedRemote = await resolveRemotePath(sftp, remotePath);
      let bytesTransferred = 0;

      await new Promise<void>((resolve, reject) => {
        const readStream = sftp.createReadStream(resolvedRemote);
        const writeStream = fs.createWriteStream(resolvedLocal);
        let settled = false;

        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          readStream.destroy();
          writeStream.destroy();
          reject(err);
        };

        readStream.on('data', (chunk: Buffer | string) => {
          bytesTransferred += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
        });
        readStream.on('error', fail);
        writeStream.on('error', fail);
        writeStream.on('finish', () => {
          if (settled) return;
          settled = true;
          resolve();
        });

        readStream.pipe(writeStream);
      });

      return {
        remotePath: resolvedRemote,
        localPath: resolvedLocal,
        bytesTransferred,
        durationMs: Date.now() - startedAt,
      };
    });
  }

  async testConnection(input: ServerTestInput): Promise<ServerTestResult> {
    const startedAt = Date.now();
    let client: Client | undefined;

    try {
      const savedServer = input.serverId
        ? this.store.getServerById(input.serverId)
        : input.alias
          ? this.store.getServerByAlias(input.alias)
          : undefined;

      const host = input.host?.trim() || savedServer?.host;
      const port = input.port ?? savedServer?.port ?? DEFAULT_SSH_PORT;
      const username = input.username?.trim() || savedServer?.username;
      const authType: AuthType = input.authType ?? savedServer?.authType ?? 'password';
      const privateKeyPath = input.privateKeyPath?.trim() || savedServer?.privateKeyPath;

      if (!host) {
        throw new Error('缺少服务器地址 (host)。');
      }
      if (!username) {
        throw new Error('缺少用户名 (username)。');
      }

      const storedSecret = savedServer ? this.store.getServerSecret(savedServer.id) : {};
      const secret: ServerSecret = {
        password:
          typeof input.password === 'string' && input.password.length > 0
            ? input.password
            : storedSecret.password,
        passphrase:
          typeof input.passphrase === 'string' && input.passphrase.length > 0
            ? input.passphrase
            : storedSecret.passphrase,
      };

      const timeoutMs = clampTimeoutMs(input.timeoutMs, 10_000);
      const config = buildConnectConfig(
        {
          host,
          port,
          username,
          authType,
          privateKeyPath,
          secret,
        },
        0,
        timeoutMs,
      );

      client = await connectClient(config);
      const latencyMs = Date.now() - startedAt;

      let systemInfo: ServerTestSystemInfo | undefined;
      try {
        const probeCmd =
          'uname -srm 2>/dev/null || uname -a 2>/dev/null || true; printf "\\n__AGY_PROBE__\\n"; whoami 2>/dev/null || true; printf "\\n__AGY_PROBE__\\n"; pwd 2>/dev/null || true';
        const probe = await executeChannelCommand(client, probeCmd, {
          cwdLabel: '~',
          timeoutMs: Math.min(4_000, timeoutMs),
          maxOutputBytes: 8 * 1024,
        });
        if (!probe.aborted && probe.stdout.includes('__AGY_PROBE__')) {
          const [unamePart, whoamiPart, homePart] = probe.stdout.split('__AGY_PROBE__');
          const info: ServerTestSystemInfo = {
            uname: unamePart?.trim() || undefined,
            whoami: whoamiPart?.trim() || undefined,
            home: homePart?.trim() || undefined,
          };
          if (info.uname || info.whoami || info.home) {
            systemInfo = info;
          }
        }
      } catch {
        // Optional probe failure should not mark a valid SSH handshake as failed
      }

      return {
        ok: true,
        latencyMs,
        message: `连接成功 (${username}@${host}:${port}, ${latencyMs}ms)`,
        systemInfo,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        message: `连接失败：${errorMessage}`,
        error: errorMessage,
      };
    } finally {
      if (client) {
        try {
          client.end();
          client.destroy();
        } catch {
          // ignore
        }
      }
    }
  }

  private clampPtyDimension(value: number | undefined, fallback: number, min: number, max: number): number {
    if (value === undefined || !Number.isFinite(value)) {
      return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(value)));
  }

  private pruneClosedPtySessions(): void {
    const now = Date.now();
    for (const [id, session] of this.ptySessions.entries()) {
      if (session.closed && session.closedAt && now - session.closedAt > PTY_CLOSED_RETENTION_MS) {
        this.ptySessions.delete(id);
      }
    }
  }

  private wakePtyWaiters(session: PtySession): void {
    if (session.waiters.size === 0) return;
    const listeners = [...session.waiters];
    session.waiters.clear();
    for (const wake of listeners) {
      wake();
    }
  }

  private appendPtyText(session: PtySession, text: string): void {
    if (!text) return;
    const startOffset = session.cursor;
    const endOffset = startOffset + text.length;
    const byteLength = Buffer.byteLength(text, 'utf8');

    session.chunks.push({
      startOffset,
      endOffset,
      text,
      byteLength,
    });
    session.cursor = endOffset;
    session.bufferedBytes += byteLength;
    session.lastActivityAt = Date.now();

    const pooled = this.pool.get(session.serverId);
    if (pooled && pooled.ready) {
      this.touchPooledConnection(pooled);
    }

    while (session.bufferedBytes > PTY_MAX_BUFFER_BYTES && session.chunks.length > 1) {
      const removed = session.chunks.shift()!;
      session.bufferedBytes -= removed.byteLength;
    }

    if (session.chunks.length === 1 && session.bufferedBytes > PTY_MAX_BUFFER_BYTES) {
      const only = session.chunks[0];
      // Trim from the start of the oversized single chunk while preserving surrogate pairs
      let cut = Math.max(1, Math.floor(only.text.length / 2));
      while (cut < only.text.length) {
        const code = only.text.charCodeAt(cut);
        if (code >= 0xdc00 && code <= 0xdfff) {
          cut++;
        } else {
          break;
        }
      }
      let nextText = only.text.slice(cut);
      let nextBytes = Buffer.byteLength(nextText, 'utf8');
      while (nextBytes > PTY_MAX_BUFFER_BYTES && nextText.length > 1) {
        let extraCut = Math.max(1, Math.floor(nextText.length / 2));
        while (extraCut < nextText.length) {
          const code = nextText.charCodeAt(extraCut);
          if (code >= 0xdc00 && code <= 0xdfff) {
            extraCut++;
          } else {
            break;
          }
        }
        cut += extraCut;
        nextText = nextText.slice(extraCut);
        nextBytes = Buffer.byteLength(nextText, 'utf8');
      }
      only.startOffset += cut;
      only.text = nextText;
      only.byteLength = nextBytes;
      session.bufferedBytes = nextBytes;
    }

    this.wakePtyWaiters(session);
  }

  private readPtyBufferFromCursor(
    session: PtySession,
    cursor: number,
  ): { data: string; cursor: number } {
    const safeCursor = Number.isFinite(cursor) && cursor > 0 ? Math.floor(cursor) : 0;
    if (session.chunks.length === 0 || safeCursor >= session.cursor) {
      return { data: '', cursor: session.cursor };
    }

    const parts: string[] = [];
    for (const chunk of session.chunks) {
      if (chunk.endOffset <= safeCursor) continue;
      if (safeCursor <= chunk.startOffset) {
        parts.push(chunk.text);
      } else {
        parts.push(chunk.text.slice(safeCursor - chunk.startOffset));
      }
    }

    return {
      data: parts.join(''),
      cursor: session.cursor,
    };
  }

  private getPtyBufferedData(session: PtySession): string {
    if (session.chunks.length === 0) return '';
    return session.chunks.map((c) => c.text).join('');
  }

  private finalizePtySession(
    session: PtySession,
    exitCode?: number | null,
    signal?: string | null,
  ): void {
    if (exitCode !== undefined && session.exitCode === null) {
      session.exitCode = exitCode;
    }
    if (signal !== undefined && session.signal === null) {
      session.signal = signal;
    }
    if (session.closed) {
      this.wakePtyWaiters(session);
      return;
    }

    const trailing = session.decoder.end();
    if (trailing) {
      this.appendPtyText(session, trailing);
    }

    session.closed = true;
    session.closedAt = Date.now();
    if (this.ptyByServerId.get(session.serverId) === session.sessionId) {
      this.ptyByServerId.delete(session.serverId);
    }
    this.wakePtyWaiters(session);
  }

  async openPty(
    serverId: string,
    options: { cols?: number; rows?: number; forceNew?: boolean } = {},
  ): Promise<PtyOpenResult> {
    this.requireServer(serverId);
    this.pruneClosedPtySessions();

    const cols = this.clampPtyDimension(options.cols, PTY_DEFAULT_COLS, PTY_MIN_COLS, PTY_MAX_COLS);
    const rows = this.clampPtyDimension(options.rows, PTY_DEFAULT_ROWS, PTY_MIN_ROWS, PTY_MAX_ROWS);
    const forceNew = Boolean(options.forceNew);

    const existingId = this.ptyByServerId.get(serverId);
    if (existingId) {
      const existing = this.ptySessions.get(existingId);
      if (existing && !existing.closed) {
        if (!forceNew) {
          if (existing.cols !== cols || existing.rows !== rows) {
            this.resizePty(existing.sessionId, cols, rows);
          }
          existing.lastActivityAt = Date.now();
          return {
            sessionId: existing.sessionId,
            serverId,
            cols: existing.cols,
            rows: existing.rows,
            reattached: true,
            bufferedData: this.getPtyBufferedData(existing),
            cursor: existing.cursor,
          };
        }
        this.closePty(existingId);
      } else {
        this.ptyByServerId.delete(serverId);
      }
    }

    const client = await this.getClient(serverId);

    const stream = await new Promise<ClientChannel>((resolve, reject) => {
      client.shell({ term: 'xterm-256color', cols, rows }, (err, channel) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(channel);
      });
    });

    const sessionId = crypto.randomUUID();
    const session: PtySession = {
      sessionId,
      serverId,
      stream,
      cols,
      rows,
      decoder: new StringDecoder('utf8'),
      chunks: [],
      bufferedBytes: 0,
      cursor: 0,
      closed: false,
      exitCode: null,
      signal: null,
      waiters: new Set(),
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
    };

    const handleChunk = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      const text = session.decoder.write(buf);
      if (text) {
        this.appendPtyText(session, text);
      }
    };

    stream.on('data', handleChunk);
    stream.stderr.on('data', handleChunk);

    stream.on('exit', (code: number | null, signal?: string) => {
      if (typeof code === 'number') {
        session.exitCode = code;
      }
      if (signal) {
        session.signal = signal;
      }
    });

    stream.on('close', (code?: number | null, signal?: string) => {
      this.finalizePtySession(
        session,
        typeof code === 'number' ? code : session.exitCode,
        signal ?? session.signal,
      );
    });

    stream.on('end', () => {
      const trailing = session.decoder.end();
      if (trailing) {
        this.appendPtyText(session, trailing);
      }
    });

    stream.on('error', () => {
      this.finalizePtySession(session);
    });

    this.ptySessions.set(sessionId, session);
    this.ptyByServerId.set(serverId, sessionId);

    return {
      sessionId,
      serverId,
      cols,
      rows,
      reattached: false,
      bufferedData: this.getPtyBufferedData(session),
      cursor: session.cursor,
    };
  }

  async readPty(
    sessionId: string,
    cursor: number,
    waitMs = PTY_DEFAULT_WAIT_MS,
  ): Promise<PtyReadResult> {
    const session = this.ptySessions.get(sessionId);
    const safeCursor = Number.isFinite(cursor) && cursor > 0 ? Math.floor(cursor) : 0;

    if (!session) {
      return {
        sessionId,
        data: '',
        cursor: safeCursor,
        closed: true,
        exitCode: null,
        signal: null,
      };
    }

    const effectiveWaitMs = Math.min(
      PTY_MAX_WAIT_MS,
      Math.max(0, Number.isFinite(waitMs) ? Math.round(waitMs) : PTY_DEFAULT_WAIT_MS),
    );
    const deadline = Date.now() + effectiveWaitMs;

    const waitOnce = (ms: number): Promise<void> => {
      if (ms <= 0 || session.closed) return Promise.resolve();
      return new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          session.waiters.delete(finish);
          resolve();
        };
        const timer = setTimeout(finish, ms);
        timer.unref();
        session.waiters.add(finish);
      });
    };

    const waitForCoalesce = (ms: number): Promise<void> => {
      if (ms <= 0 || session.closed) return Promise.resolve();
      return new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          session.waiters.delete(onWake);
          resolve();
        };
        const onWake = () => {
          if (session.closed) {
            finish();
          }
        };
        const timer = setTimeout(finish, ms);
        timer.unref();
        session.waiters.add(onWake);
      });
    };

    if (safeCursor >= session.cursor && !session.closed && effectiveWaitMs > 0) {
      await waitOnce(effectiveWaitMs);
    }

    if (safeCursor < session.cursor && !session.closed && effectiveWaitMs > 0) {
      const remaining = Math.max(0, deadline - Date.now());
      const coalesceMs = Math.min(PTY_COALESCE_MS, remaining);
      if (coalesceMs > 0) {
        await waitForCoalesce(coalesceMs);
      }
    }

    const { data, cursor: nextCursor } = this.readPtyBufferFromCursor(session, safeCursor);
    return {
      sessionId,
      data,
      cursor: nextCursor,
      closed: session.closed,
      exitCode: session.exitCode,
      signal: session.signal,
    };
  }

  writePty(sessionId: string, data: string): PtyWriteResult {
    const session = this.ptySessions.get(sessionId);
    if (!session || session.closed) {
      return {
        sessionId,
        ok: false,
        closed: true,
      };
    }

    try {
      session.stream.write(data);
      session.lastActivityAt = Date.now();
      const pooled = this.pool.get(session.serverId);
      if (pooled && pooled.ready) {
        this.touchPooledConnection(pooled);
      }
      return {
        sessionId,
        ok: true,
        closed: false,
      };
    } catch {
      this.finalizePtySession(session);
      return {
        sessionId,
        ok: false,
        closed: true,
      };
    }
  }

  resizePty(sessionId: string, cols: number, rows: number): PtyResizeResult {
    const clampedCols = this.clampPtyDimension(cols, PTY_DEFAULT_COLS, PTY_MIN_COLS, PTY_MAX_COLS);
    const clampedRows = this.clampPtyDimension(rows, PTY_DEFAULT_ROWS, PTY_MIN_ROWS, PTY_MAX_ROWS);

    const session = this.ptySessions.get(sessionId);
    if (!session || session.closed) {
      return {
        sessionId,
        cols: clampedCols,
        rows: clampedRows,
        ok: false,
      };
    }

    try {
      session.stream.setWindow(clampedRows, clampedCols, 0, 0);
      session.cols = clampedCols;
      session.rows = clampedRows;
      session.lastActivityAt = Date.now();
      return {
        sessionId,
        cols: clampedCols,
        rows: clampedRows,
        ok: true,
      };
    } catch {
      return {
        sessionId,
        cols: session.cols,
        rows: session.rows,
        ok: false,
      };
    }
  }

  closePty(sessionId: string): PtyCloseResult {
    const session = this.ptySessions.get(sessionId);
    if (!session) {
      return {
        sessionId,
        closed: true,
      };
    }

    this.finalizePtySession(session);
    try {
      session.stream.end();
      session.stream.close();
      session.stream.destroy();
    } catch {
      // ignore close errors
    }

    return {
      sessionId,
      closed: true,
    };
  }

  disposeAll(): void {
    for (const sessionId of [...this.ptySessions.keys()]) {
      this.closePty(sessionId);
    }
    this.ptySessions.clear();
    this.ptyByServerId.clear();

    for (const session of this.consoleSessions.values()) {
      if (session.activeAbort) {
        session.activeAbort.abort();
        session.activeAbort = undefined;
      }
    }
    for (const serverId of [...this.pool.keys()]) {
      this.closePooledEntry(serverId);
    }
    this.pendingConnects.clear();
  }

  dispose(): void {
    this.disposeAll();
  }
}
