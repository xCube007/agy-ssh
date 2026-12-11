import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import ssh2 from 'ssh2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgySshServer } from '../src/server/index.js';
import { SshManager } from '../src/server/ssh-manager.js';
import { DataStore } from '../src/server/store.js';

const { Server: Ssh2Server, utils: ssh2Utils } = ssh2;
const { STATUS_CODE, OPEN_MODE } = ssh2Utils.sftp;

interface VirtualEntry {
  type: 'file' | 'dir';
  content?: Buffer;
  mode: number;
  mtime: number;
}

class MockSshServer {
  readonly server: InstanceType<typeof Ssh2Server>;
  port = 0;
  readonly validUser = 'tester';
  readonly validPassword = 'test-password-123';
  readonly keyPassphrase = 'key-passphrase-456';
  readonly clientPrivateKeyPem: string;
  private readonly parsedClientPublicKey: ReturnType<typeof ssh2Utils.parseKey>;
  readonly executedCommands: string[] = [];
  readonly ptyRequests: Array<{ term: string; cols: number; rows: number }> = [];
  readonly windowChanges: Array<{ cols: number; rows: number }> = [];
  readonly vfs = new Map<string, VirtualEntry>();

  constructor() {
    const hostKeyPair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    const clientKeyPair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: {
        type: 'pkcs1',
        format: 'pem',
        cipher: 'aes-256-cbc',
        passphrase: this.keyPassphrase,
      },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    this.clientPrivateKeyPem = clientKeyPair.privateKey;
    this.parsedClientPublicKey = ssh2Utils.parseKey(
      clientKeyPair.privateKey,
      this.keyPassphrase,
    );
    if (this.parsedClientPublicKey instanceof Error || Array.isArray(this.parsedClientPublicKey)) {
      throw new Error('Failed to parse generated test client key');
    }

    this.resetVfs();

    this.server = new Ssh2Server({ hostKeys: [hostKeyPair.privateKey] }, (client) => {
      client.on('authentication', (ctx) => {
        if (ctx.username !== this.validUser) {
          ctx.reject();
          return;
        }
        if (ctx.method === 'password') {
          if (ctx.password === this.validPassword) {
            ctx.accept();
          } else {
            ctx.reject();
          }
          return;
        }
        if (ctx.method === 'publickey') {
          const pub = this.parsedClientPublicKey;
          if (pub instanceof Error || Array.isArray(pub)) {
            ctx.reject();
            return;
          }
          const expectedKeyBuf = pub.getPublicSSH();
          if (
            ctx.key.data.length !== expectedKeyBuf.length ||
            !crypto.timingSafeEqual(ctx.key.data, expectedKeyBuf)
          ) {
            ctx.reject();
            return;
          }
          if (ctx.signature && ctx.blob) {
            const ok = pub.verify(ctx.blob, ctx.signature, ctx.hashAlgo);
            if (ok === true) {
              ctx.accept();
            } else {
              ctx.reject();
            }
          } else {
            ctx.accept();
          }
          return;
        }
        ctx.reject(['password', 'publickey']);
      });

      client.on('ready', () => {
        client.on('session', (acceptSession) => {
          const session = acceptSession();

          session.on('exec', (acceptExec, _reject, info) => {
            const stream = acceptExec();
            this.handleExec(info.command, stream);
          });

          session.on('sftp', (acceptSftp) => {
            const sftp = acceptSftp();
            this.handleSftp(sftp);
          });

          session.on('pty', (acceptPty, _rejectPty, info) => {
            this.ptyRequests.push({
              term: info.term,
              cols: info.cols,
              rows: info.rows,
            });
            acceptPty();
          });

          session.on('window-change', (acceptWin, _rejectWin, info) => {
            this.windowChanges.push({
              cols: info.cols,
              rows: info.rows,
            });
            acceptWin?.();
          });

          session.on('shell', (acceptShell) => {
            const stream = acceptShell();
            this.handleShell(stream);
          });
        });
      });
    });
  }

  resetVfs(): void {
    const nowSec = Math.floor(Date.now() / 1000);
    this.vfs.clear();
    this.vfs.set('/', { type: 'dir', mode: 0o040755, mtime: nowSec });
    this.vfs.set('/home', { type: 'dir', mode: 0o040755, mtime: nowSec });
    this.vfs.set('/home/tester', { type: 'dir', mode: 0o040755, mtime: nowSec });
    this.vfs.set('/home/tester/sub', { type: 'dir', mode: 0o040755, mtime: nowSec });
    this.vfs.set('/home/tester/hello.txt', {
      type: 'file',
      content: Buffer.from('Hello from mock SSH server!\nLine 2\n', 'utf8'),
      mode: 0o100644,
      mtime: nowSec,
    });
    this.vfs.set('/var', { type: 'dir', mode: 0o040755, mtime: nowSec });
    this.vfs.set('/var/log', { type: 'dir', mode: 0o040755, mtime: nowSec });
    this.vfs.set('/var/log/app', { type: 'dir', mode: 0o040755, mtime: nowSec });
    this.vfs.set('/tmp', { type: 'dir', mode: 0o040777, mtime: nowSec });
  }

  private normalizePath(p: string): string {
    if (!p || p === '.' || p === '~') return '/home/tester';
    if (p.startsWith('~/')) return path.posix.normalize(`/home/tester/${p.slice(2)}`);
    if (!p.startsWith('/')) return path.posix.normalize(`/home/tester/${p}`);
    return path.posix.normalize(p);
  }

  private handleExec(rawCommand: string, stream: ssh2.ServerChannel): void {
    this.executedCommands.push(rawCommand);

    // Detect testConnection probe
    if (rawCommand.includes('__AGY_PROBE__')) {
      stream.write('Linux mock-host 6.8.0\n__AGY_PROBE__\ntester\n__AGY_PROBE__\n/home/tester\n');
      stream.exit(0);
      stream.end();
      return;
    }

    // Detect execInConsole wrapped POSIX script
    const markerMatch = /printf '\\n(__AGY_CWD_[a-f0-9]+__)%s(__AGY_END_[a-f0-9]+__)' "\$\(pwd\)"/.exec(
      rawCommand,
    );
    if (markerMatch) {
      const [, startTag, endTag] = markerMatch;
      const lines = rawCommand.split('\n');
      const cdLine = lines[0] ?? '';
      const userCmd = lines[1]?.trim() ?? '';

      let cwd = '/home/tester';
      const cdMatch = /^cd\s+(?:--\s+)?'([^']+)'/.exec(cdLine);
      if (cdMatch) {
        cwd = this.normalizePath(cdMatch[1]);
      }

      this.runSimpleCommand(userCmd, cwd, stream, (finalCwd, exitCode) => {
        stream.write(`\n${startTag}${finalCwd}${endTag}`);
        stream.exit(exitCode);
        stream.end();
      });
      return;
    }

    // Handle direct ssh_exec (possibly prefixed with `cd -- '<dir>' && <cmd>`)
    let cwd = '/home/tester';
    let cmd = rawCommand.trim();
    const directCd = /^cd\s+(?:--\s+)?'([^']+)'\s+&&\s+([\s\S]+)$/.exec(cmd);
    if (directCd) {
      cwd = this.normalizePath(directCd[1]);
      cmd = directCd[2].trim();
    }

    this.runSimpleCommand(cmd, cwd, stream, (_finalCwd, exitCode) => {
      stream.exit(exitCode);
      stream.end();
    });
  }

  private runSimpleCommand(
    cmd: string,
    initialCwd: string,
    stream: ssh2.ServerChannel,
    done: (finalCwd: string, exitCode: number) => void,
  ): void {
    let cwd = initialCwd;

    if (cmd.startsWith('sleep ')) {
      const ms = Number(cmd.slice('sleep '.length).trim()) || 5000;
      let finished = false;
      const timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        stream.write('slept\n');
        done(cwd, 0);
      }, ms);
      const abort = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        try {
          stream.exit(143);
          stream.end();
        } catch {
          // ignore
        }
      };
      stream.on('signal', abort);
      stream.on('close', () => clearTimeout(timer));
      return;
    }

    if (cmd === 'pwd') {
      stream.write(`${cwd}\n`);
      done(cwd, 0);
      return;
    }

    if (cmd.startsWith('cd ')) {
      const target = cmd.slice(3).trim().replace(/^['"]|['"]$/g, '');
      const next = target.startsWith('/')
        ? path.posix.normalize(target)
        : path.posix.normalize(path.posix.join(cwd, target));
      if (this.vfs.get(next)?.type === 'dir') {
        cwd = next;
        done(cwd, 0);
      } else {
        stream.stderr.write(`cd: no such directory: ${target}\n`);
        done(cwd, 1);
      }
      return;
    }

    if (cmd.startsWith('echo ')) {
      stream.write(`${cmd.slice(5)}\n`);
      done(cwd, 0);
      return;
    }

    if (cmd === 'fail-stderr') {
      stream.write('partial stdout\n');
      stream.stderr.write('something went wrong\n');
      done(cwd, 42);
      return;
    }

    if (cmd === 'big-output') {
      stream.write('A'.repeat(20_000));
      done(cwd, 0);
      return;
    }

    stream.write(`ran: ${cmd}\n`);
    done(cwd, 0);
  }

  private handleShell(stream: ssh2.ServerChannel): void {
    let lineBuf = '';
    stream.write('tester@mock:~$ ');

    stream.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      for (const ch of text) {
        if (ch === '\r' || ch === '\n') {
          const cmd = lineBuf.trim();
          lineBuf = '';
          if (cmd === 'utf8') {
            // Deliberately split a multi-byte UTF-8 character across two packets
            const bytes = Buffer.from('你好世界🚀\r\n', 'utf8');
            stream.write(bytes.subarray(0, 2));
            setTimeout(() => {
              if (!stream.destroyed) {
                stream.write(bytes.subarray(2));
                stream.write('tester@mock:~$ ');
              }
            }, 15);
          } else if (cmd === 'delayed') {
            setTimeout(() => {
              if (!stream.destroyed) {
                stream.write('async-reply\r\ntester@mock:~$ ');
              }
            }, 100);
          } else if (cmd === 'exit') {
            stream.write('bye\r\n');
            stream.exit(0);
            stream.end();
          } else {
            stream.write(`echo: ${cmd}\r\ntester@mock:~$ `);
          }
        } else {
          lineBuf += ch;
        }
      }
    });
  }

  private makeAttrs(entry: VirtualEntry) {
    return {
      mode: entry.mode,
      uid: 1000,
      gid: 1000,
      size: entry.type === 'file' ? (entry.content?.length ?? 0) : 4096,
      atime: entry.mtime,
      mtime: entry.mtime,
    };
  }

  private handleSftp(sftp: ssh2.SFTPWrapper): void {
    let nextHandleId = 1;
    const fileHandles = new Map<
      number,
      { filePath: string; buffer: Buffer; dirty: boolean }
    >();
    const dirHandles = new Map<number, { dirPath: string; done: boolean }>();

    const makeHandle = (id: number): Buffer => {
      const buf = Buffer.alloc(4);
      buf.writeUInt32BE(id, 0);
      return buf;
    };

    const parseHandle = (buf: Buffer): number => buf.readUInt32BE(0);

    sftp.on('REALPATH', (reqid, reqPath) => {
      const resolved = this.normalizePath(reqPath);
      const entry = this.vfs.get(resolved) ?? {
        type: 'dir' as const,
        mode: 0o040755,
        mtime: Math.floor(Date.now() / 1000),
      };
      sftp.name(reqid, [
        {
          filename: resolved,
          longname: `drwxr-xr-x 1 tester tester 4096 Jan 01 00:00 ${resolved}`,
          attrs: this.makeAttrs(entry),
        },
      ]);
    });

    const handleStat = (reqid: number, reqPath: string) => {
      const resolved = this.normalizePath(reqPath);
      const entry = this.vfs.get(resolved);
      if (!entry) {
        sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
        return;
      }
      sftp.attrs(reqid, this.makeAttrs(entry));
    };

    sftp.on('STAT', handleStat);
    sftp.on('LSTAT', handleStat);

    sftp.on('FSTAT', (reqid, handleBuf) => {
      const h = fileHandles.get(parseHandle(handleBuf));
      if (!h) {
        sftp.status(reqid, STATUS_CODE.FAILURE);
        return;
      }
      const entry = this.vfs.get(h.filePath);
      if (!entry) {
        sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
        return;
      }
      sftp.attrs(reqid, this.makeAttrs(entry));
    });

    sftp.on('OPENDIR', (reqid, reqPath) => {
      const resolved = this.normalizePath(reqPath);
      const entry = this.vfs.get(resolved);
      if (!entry || entry.type !== 'dir') {
        sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
        return;
      }
      const id = nextHandleId++;
      dirHandles.set(id, { dirPath: resolved, done: false });
      sftp.handle(reqid, makeHandle(id));
    });

    sftp.on('READDIR', (reqid, handleBuf) => {
      const h = dirHandles.get(parseHandle(handleBuf));
      if (!h) {
        sftp.status(reqid, STATUS_CODE.FAILURE);
        return;
      }
      if (h.done) {
        sftp.status(reqid, STATUS_CODE.EOF);
        return;
      }
      h.done = true;

      const prefix = h.dirPath === '/' ? '/' : `${h.dirPath}/`;
      const items: Array<{ filename: string; longname: string; attrs: ReturnType<MockSshServer['makeAttrs']> }> = [];
      for (const [fullPath, entry] of this.vfs.entries()) {
        if (fullPath === h.dirPath || !fullPath.startsWith(prefix)) continue;
        const rest = fullPath.slice(prefix.length);
        if (!rest || rest.includes('/')) continue;
        const perm = entry.type === 'dir' ? 'drwxr-xr-x' : '-rw-r--r--';
        const size = entry.type === 'file' ? (entry.content?.length ?? 0) : 4096;
        items.push({
          filename: rest,
          longname: `${perm} 1 tester tester ${size} Jan 01 00:00 ${rest}`,
          attrs: this.makeAttrs(entry),
        });
      }
      sftp.name(reqid, items);
    });

    sftp.on('OPEN', (reqid, filename, flags) => {
      const resolved = this.normalizePath(filename);
      const isWrite = (flags & OPEN_MODE.WRITE) !== 0;
      const isCreat = (flags & OPEN_MODE.CREAT) !== 0;
      const isTrunc = (flags & OPEN_MODE.TRUNC) !== 0;

      const existing = this.vfs.get(resolved);
      if (!existing && !(isWrite || isCreat)) {
        sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
        return;
      }

      const initialBuf =
        existing && existing.type === 'file' && !isTrunc
          ? Buffer.from(existing.content ?? Buffer.alloc(0))
          : Buffer.alloc(0);

      if (isWrite || isCreat) {
        this.vfs.set(resolved, {
          type: 'file',
          content: initialBuf,
          mode: 0o100644,
          mtime: Math.floor(Date.now() / 1000),
        });
      }

      const id = nextHandleId++;
      fileHandles.set(id, {
        filePath: resolved,
        buffer: initialBuf,
        dirty: isWrite || isCreat,
      });
      sftp.handle(reqid, makeHandle(id));
    });

    sftp.on('READ', (reqid, handleBuf, offset, length) => {
      const h = fileHandles.get(parseHandle(handleBuf));
      if (!h) {
        sftp.status(reqid, STATUS_CODE.FAILURE);
        return;
      }
      if (offset >= h.buffer.length) {
        sftp.status(reqid, STATUS_CODE.EOF);
        return;
      }
      const slice = h.buffer.subarray(offset, Math.min(h.buffer.length, offset + length));
      sftp.data(reqid, slice);
    });

    sftp.on('WRITE', (reqid, handleBuf, offset, data) => {
      const h = fileHandles.get(parseHandle(handleBuf));
      if (!h) {
        sftp.status(reqid, STATUS_CODE.FAILURE);
        return;
      }
      const endPos = offset + data.length;
      if (endPos > h.buffer.length) {
        const grown = Buffer.alloc(endPos);
        h.buffer.copy(grown);
        h.buffer = grown;
      }
      data.copy(h.buffer, offset);
      h.dirty = true;
      this.vfs.set(h.filePath, {
        type: 'file',
        content: Buffer.from(h.buffer),
        mode: 0o100644,
        mtime: Math.floor(Date.now() / 1000),
      });
      sftp.status(reqid, STATUS_CODE.OK);
    });

    sftp.on('CLOSE', (reqid, handleBuf) => {
      const id = parseHandle(handleBuf);
      const fh = fileHandles.get(id);
      if (fh) {
        if (fh.dirty) {
          this.vfs.set(fh.filePath, {
            type: 'file',
            content: Buffer.from(fh.buffer),
            mode: 0o100644,
            mtime: Math.floor(Date.now() / 1000),
          });
        }
        fileHandles.delete(id);
      }
      dirHandles.delete(id);
      sftp.status(reqid, STATUS_CODE.OK);
    });
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.server.off('error', reject);
        resolve();
      });
    });
    const addr = this.server.address() as AddressInfo;
    this.port = addr.port;
    return this.port;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }
}

let mockServer: MockSshServer;
let tempDir = '';
let keyFilePath = '';
let store: DataStore;
let sshManager: SshManager;
let passwordServerId = '';
let keyServerId = '';

beforeAll(async () => {
  mockServer = new MockSshServer();
  await mockServer.listen();

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ssh-int-'));
  keyFilePath = path.join(tempDir, 'id_test_rsa');
  fs.writeFileSync(keyFilePath, mockServer.clientPrivateKeyPem, { mode: 0o600 });

  store = new DataStore(path.join(tempDir, 'data'), {
    cryptoOptions: { masterKey: crypto.randomBytes(32) },
  });
  sshManager = new SshManager(store, { keepaliveIntervalMs: 0 });

  const pwServer = store.saveServer({
    alias: 'mock-pw',
    host: '127.0.0.1',
    port: mockServer.port,
    username: mockServer.validUser,
    authType: 'password',
    password: mockServer.validPassword,
    defaultCwd: '/home/tester',
    permissionMode: 'standard',
    aiEnabled: true,
  });
  passwordServerId = pwServer.id;

  const keyServer = store.saveServer({
    alias: 'mock-key',
    host: '127.0.0.1',
    port: mockServer.port,
    username: mockServer.validUser,
    authType: 'privateKey',
    privateKeyPath: keyFilePath,
    passphrase: mockServer.keyPassphrase,
    permissionMode: 'standard',
    aiEnabled: true,
  });
  keyServerId = keyServer.id;
});

afterAll(async () => {
  sshManager?.disposeAll();
  await mockServer?.close();
  if (tempDir) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

describe('SSH integration against real in-process ssh2.Server', () => {
  it('authenticates with password and collects systemInfo via testConnection', async () => {
    const okRes = await sshManager.testConnection({ serverId: passwordServerId });
    expect(okRes.ok).toBe(true);
    expect(okRes.systemInfo).toEqual({
      uname: 'Linux mock-host 6.8.0',
      whoami: 'tester',
      home: '/home/tester',
    });

    const badRes = await sshManager.testConnection({
      host: '127.0.0.1',
      port: mockServer.port,
      username: mockServer.validUser,
      authType: 'password',
      password: 'wrong-password',
    });
    expect(badRes.ok).toBe(false);
    expect(badRes.error).toBeTruthy();
  });

  it('authenticates with encrypted privateKey + passphrase', async () => {
    const okRes = await sshManager.testConnection({ serverId: keyServerId });
    expect(okRes.ok).toBe(true);

    const execRes = await sshManager.exec(keyServerId, 'echo hello-from-key');
    expect(execRes.exitCode).toBe(0);
    expect(execRes.stdout.trim()).toBe('hello-from-key');

    const badPassRes = await sshManager.testConnection({
      host: '127.0.0.1',
      port: mockServer.port,
      username: mockServer.validUser,
      authType: 'privateKey',
      privateKeyPath: keyFilePath,
      passphrase: 'wrong-passphrase',
    });
    expect(badPassRes.ok).toBe(false);
  });

  it('executes ssh_exec commands with cwd, stderr, exit codes, truncation, timeout, and abort', async () => {
    const res1 = await sshManager.exec(passwordServerId, 'pwd', { cwd: '/var/log' });
    expect(res1.exitCode).toBe(0);
    expect(res1.stdout.trim()).toBe('/var/log');
    expect(res1.cwd).toBe('/var/log');

    const resFail = await sshManager.exec(passwordServerId, 'fail-stderr');
    expect(resFail.exitCode).toBe(42);
    expect(resFail.stdout).toContain('partial stdout');
    expect(resFail.stderr).toContain('something went wrong');

    const resTrunc = await sshManager.exec(passwordServerId, 'big-output', {
      maxOutputBytes: 1024,
    });
    expect(resTrunc.truncated).toBe(true);
    expect(Buffer.byteLength(resTrunc.stdout, 'utf8')).toBe(1024);

    // Timeout
    const resTimeout = await sshManager.exec(passwordServerId, 'sleep 10000', {
      timeoutMs: 1000,
    });
    expect(resTimeout.aborted).toBe(true);
    expect(resTimeout.stderr).toContain('超时');

    // Manual AbortController cancel
    const ac = new AbortController();
    const pending = sshManager.exec(passwordServerId, 'sleep 10000', {
      timeoutMs: 10_000,
      abortSignal: ac.signal,
    });
    setTimeout(() => ac.abort(), 150);
    const resAborted = await pending;
    expect(resAborted.aborted).toBe(true);
    expect(resAborted.stderr).toContain('中止');
  });

  it('persists cwd across execInConsole cd commands, supports cancelConsoleCommand and resetConsoleCwd', async () => {
    const r1 = await sshManager.execInConsole(passwordServerId, 'pwd');
    expect(r1.exitCode).toBe(0);
    expect(r1.stdout.trim()).toBe('/home/tester');
    expect(r1.cwd).toBe('/home/tester');
    expect(r1.stdout).not.toContain('__AGY_CWD_');

    const r2 = await sshManager.execInConsole(passwordServerId, 'cd /var/log');
    expect(r2.exitCode).toBe(0);
    expect(r2.cwd).toBe('/var/log');

    const r3 = await sshManager.execInConsole(passwordServerId, 'pwd');
    expect(r3.exitCode).toBe(0);
    expect(r3.stdout.trim()).toBe('/var/log');
    expect(r3.cwd).toBe('/var/log');

    // Relative cd from persisted cwd
    const r4 = await sshManager.execInConsole(passwordServerId, 'cd app');
    expect(r4.exitCode).toBe(0);
    expect(r4.cwd).toBe('/var/log/app');

    // Failed command preserves cwd and exit code
    const r5 = await sshManager.execInConsole(passwordServerId, 'fail-stderr');
    expect(r5.exitCode).toBe(42);
    expect(r5.cwd).toBe('/var/log/app');

    // Cancel active console command
    const runningPromise = sshManager.execInConsole(passwordServerId, 'sleep 10000', {
      timeoutMs: 10_000,
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(sshManager.cancelConsoleCommand(passwordServerId)).toBe(true);
    const cancelledRes = await runningPromise;
    expect(cancelledRes.aborted).toBe(true);

    // Reset cwd back to defaultCwd (/home/tester)
    const resetCwd = sshManager.resetConsoleCwd(passwordServerId);
    expect(resetCwd).toBe('/home/tester');
    expect(sshManager.getConsoleCwd(passwordServerId)).toBe('/home/tester');
  });

  it('supports SFTP listDir, readFile, writeFile (+ backup), uploadFile, and downloadFile', async () => {
    // listDir
    const listing = await sshManager.listDir(passwordServerId, '~');
    expect(listing.path).toBe('/home/tester');
    expect(listing.entries.map((e) => e.name)).toEqual(['sub', 'hello.txt']);
    expect(listing.entries[0].type).toBe('directory');
    expect(listing.entries[1].type).toBe('file');

    // readFile (full + truncated)
    const readFull = await sshManager.readFile(passwordServerId, '~/hello.txt');
    expect(readFull.content).toBe('Hello from mock SSH server!\nLine 2\n');
    expect(readFull.truncated).toBe(false);

    const readTrunc = await sshManager.readFile(passwordServerId, '~/hello.txt', 5);
    expect(readTrunc.content).toBe('Hello');
    expect(readTrunc.size).toBe(5);
    expect(readTrunc.truncated).toBe(true);

    // writeFile with createBackup=true on existing file
    const writeRes = await sshManager.writeFile(
      passwordServerId,
      '/home/tester/hello.txt',
      'Updated content v2\n',
      true,
    );
    expect(writeRes.bytesWritten).toBe(Buffer.byteLength('Updated content v2\n', 'utf8'));
    expect(writeRes.backupPath).toMatch(/^\/home\/tester\/hello\.txt\.bak\.\d+$/);

    const afterWrite = await sshManager.readFile(passwordServerId, '/home/tester/hello.txt');
    expect(afterWrite.content).toBe('Updated content v2\n');
    const backupContent = await sshManager.readFile(passwordServerId, writeRes.backupPath!);
    expect(backupContent.content).toBe('Hello from mock SSH server!\nLine 2\n');

    // uploadFile
    const localSrc = path.join(tempDir, 'upload-src.bin');
    const payload = 'Uploaded payload line 1\n中文内容\n' + 'Z'.repeat(4096);
    fs.writeFileSync(localSrc, payload, 'utf8');

    const upRes = await sshManager.uploadFile(
      passwordServerId,
      localSrc,
      '/tmp/uploaded.txt',
    );
    expect(upRes.bytesTransferred).toBe(Buffer.byteLength(payload, 'utf8'));
    expect(upRes.remotePath).toBe('/tmp/uploaded.txt');

    // downloadFile
    const localDest = path.join(tempDir, 'nested', 'downloaded.txt');
    const downRes = await sshManager.downloadFile(
      passwordServerId,
      '/tmp/uploaded.txt',
      localDest,
    );
    expect(downRes.bytesTransferred).toBe(Buffer.byteLength(payload, 'utf8'));
    expect(fs.readFileSync(localDest, 'utf8')).toBe(payload);
  });

  it('enforces readonly and aiEnabled=false server-side on MCP model tools', async () => {
    const mcpDataDir = path.join(tempDir, 'mcp-data');
    const ctx = createAgySshServer({ dataDir: mcpDataDir });

    ctx.store.saveServer({
      alias: 'ro-box',
      host: '127.0.0.1',
      port: mockServer.port,
      username: mockServer.validUser,
      authType: 'password',
      password: mockServer.validPassword,
      permissionMode: 'readonly',
      aiEnabled: true,
    });

    ctx.store.saveServer({
      alias: 'disabled-box',
      host: '127.0.0.1',
      port: mockServer.port,
      username: mockServer.validUser,
      authType: 'password',
      password: mockServer.validPassword,
      permissionMode: 'permissive',
      aiEnabled: false,
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new McpClient({ name: 'test-client', version: '1.0.0' });
    await Promise.all([
      ctx.mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    try {
      const cmdCountBefore = mockServer.executedCommands.length;

      // Readonly: ssh_write_file MUST be hard-denied
      const writeDeny = await mcpClient.callTool({
        name: 'ssh_write_file',
        arguments: {
          server: 'ro-box',
          remotePath: '/tmp/should-not-write.txt',
          content: 'blocked',
        },
      });
      expect(writeDeny.isError).toBe(true);
      expect(mockServer.vfs.has('/tmp/should-not-write.txt')).toBe(false);

      // Readonly: ssh_upload_file MUST be hard-denied
      const uploadSrc = path.join(tempDir, 'ro-upload.txt');
      fs.writeFileSync(uploadSrc, 'blocked', 'utf8');
      const uploadDeny = await mcpClient.callTool({
        name: 'ssh_upload_file',
        arguments: {
          server: 'ro-box',
          localPath: uploadSrc,
          remotePath: '/tmp/should-not-upload.txt',
        },
      });
      expect(uploadDeny.isError).toBe(true);
      expect(mockServer.vfs.has('/tmp/should-not-upload.txt')).toBe(false);

      // Readonly: mutating ssh_exec MUST be hard-denied and never reach SSH server
      const execDeny = await mcpClient.callTool({
        name: 'ssh_exec',
        arguments: {
          server: 'ro-box',
          command: 'rm -rf /tmp/anything',
        },
      });
      expect(execDeny.isError).toBe(true);
      expect(mockServer.executedCommands.length).toBe(cmdCountBefore);

      // aiEnabled=false: even readonly ssh_exec MUST be hard-denied
      const aiDisabledDeny = await mcpClient.callTool({
        name: 'ssh_exec',
        arguments: {
          server: 'disabled-box',
          command: 'pwd',
        },
      });
      expect(aiDisabledDeny.isError).toBe(true);
      expect(mockServer.executedCommands.length).toBe(cmdCountBefore);

      // Readonly: safe ssh_exec (pwd) MUST succeed
      const execAllow = await mcpClient.callTool({
        name: 'ssh_exec',
        arguments: {
          server: 'ro-box',
          command: 'pwd',
        },
      });
      expect(execAllow.isError).toBeFalsy();
      expect(JSON.stringify(execAllow.structuredContent)).toContain('/home/tester');

      // Audit log captured both denied and allowed AI calls
      const audit = ctx.store.getAuditLog({ source: 'ai' });
      expect(audit.some((a) => a.action === 'ssh_write_file' && !a.ok)).toBe(true);
      expect(audit.some((a) => a.action === 'ssh_exec' && a.ok)).toBe(true);
    } finally {
      await mcpClient.close();
      await ctx.dispose();
    }
  });

  it('supports interactive PTY shell open, long-poll read, split UTF-8, resize, reattach, and close', async () => {
    const ptyCountBefore = mockServer.ptyRequests.length;
    const winCountBefore = mockServer.windowChanges.length;

    // 1. openPty with initial dimensions
    const opened = await sshManager.openPty(passwordServerId, { cols: 100, rows: 32 });
    expect(opened.reattached).toBe(false);
    expect(opened.cols).toBe(100);
    expect(opened.rows).toBe(32);
    expect(mockServer.ptyRequests.length).toBe(ptyCountBefore + 1);
    expect(mockServer.ptyRequests.at(-1)).toEqual({
      term: 'xterm-256color',
      cols: 100,
      rows: 32,
    });

    // Wait for initial prompt via readPty
    let output = opened.bufferedData;
    let cursor = opened.cursor;
    while (!output.includes('tester@mock:~$ ')) {
      const chunk = await sshManager.readPty(opened.sessionId, cursor, 3000);
      expect(chunk.closed).toBe(false);
      output += chunk.data;
      cursor = chunk.cursor;
    }
    expect(output).toContain('tester@mock:~$ ');

    // 2. writePty + readPty interactive command output
    const writeEcho = sshManager.writePty(opened.sessionId, 'hello pty\r');
    expect(writeEcho).toEqual({ sessionId: opened.sessionId, ok: true, closed: false });
    let echoOut = '';
    while (!echoOut.includes('echo: hello pty')) {
      const chunk = await sshManager.readPty(opened.sessionId, cursor, 3000);
      echoOut += chunk.data;
      cursor = chunk.cursor;
    }
    expect(echoOut).toContain('echo: hello pty');

    // 3. Multi-byte UTF-8 split across SSH packets (StringDecoder integrity)
    sshManager.writePty(opened.sessionId, 'utf8\r');
    let utf8Out = '';
    while (!utf8Out.includes('🚀')) {
      const chunk = await sshManager.readPty(opened.sessionId, cursor, 3000);
      utf8Out += chunk.data;
      cursor = chunk.cursor;
    }
    expect(utf8Out).toContain('你好世界🚀');
    expect(utf8Out).not.toContain('\uFFFD');

    // 4. Long-poll readPty wakes promptly when delayed data arrives
    const startPoll = Date.now();
    const pendingRead = sshManager.readPty(opened.sessionId, cursor, 5000);
    setTimeout(() => {
      sshManager.writePty(opened.sessionId, 'delayed\r');
    }, 40);
    const delayedRes = await pendingRead;
    const elapsed = Date.now() - startPoll;
    expect(delayedRes.closed).toBe(false);
    expect(delayedRes.data).toContain('async-reply');
    expect(elapsed).toBeLessThan(2500);
    cursor = delayedRes.cursor;

    // 5. resizePty sends SSH window-change to server
    const resizeRes = sshManager.resizePty(opened.sessionId, 132, 40);
    expect(resizeRes).toEqual({
      sessionId: opened.sessionId,
      cols: 132,
      rows: 40,
      ok: true,
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(mockServer.windowChanges.length).toBeGreaterThan(winCountBefore);
    expect(mockServer.windowChanges.at(-1)).toEqual({ cols: 132, rows: 40 });

    // 6. openPty reattach returns same sessionId, reattached=true, retained bufferedData, and resizes
    const reattached = await sshManager.openPty(passwordServerId, { cols: 120, rows: 35 });
    expect(reattached.sessionId).toBe(opened.sessionId);
    expect(reattached.reattached).toBe(true);
    expect(reattached.cols).toBe(120);
    expect(reattached.rows).toBe(35);
    expect(reattached.bufferedData).toContain('你好世界🚀');
    expect(reattached.bufferedData).toContain('async-reply');
    expect(reattached.cursor).toBeGreaterThanOrEqual(cursor);
    cursor = reattached.cursor;
    await new Promise((r) => setTimeout(r, 50));
    expect(mockServer.windowChanges.at(-1)).toEqual({ cols: 120, rows: 35 });

    // 7. closePty wakes pending long-poll readPty immediately with closed=true
    const closePollStart = Date.now();
    const waitCloseRead = sshManager.readPty(opened.sessionId, cursor, 5000);
    setTimeout(() => {
      const closedRes = sshManager.closePty(opened.sessionId);
      expect(closedRes).toEqual({ sessionId: opened.sessionId, closed: true });
    }, 50);
    const afterCloseRead = await waitCloseRead;
    expect(afterCloseRead.closed).toBe(true);
    expect(Date.now() - closePollStart).toBeLessThan(2000);

    // Writing after close reports closed
    const writeAfterClose = sshManager.writePty(opened.sessionId, 'ls\r');
    expect(writeAfterClose).toEqual({
      sessionId: opened.sessionId,
      ok: false,
      closed: true,
    });
  });

  it('exposes app_pty_* MCP tools and records pty_open audit entry', async () => {
    const ptyMcpDir = path.join(tempDir, 'mcp-pty-data');
    const ctx = createAgySshServer({ dataDir: ptyMcpDir });
    const srv = ctx.store.saveServer({
      alias: 'pty-box',
      host: '127.0.0.1',
      port: mockServer.port,
      username: mockServer.validUser,
      authType: 'password',
      password: mockServer.validPassword,
      permissionMode: 'standard',
      aiEnabled: true,
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new McpClient({ name: 'pty-test-client', version: '1.0.0' });
    await Promise.all([
      ctx.mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    try {
      const openCall = await mcpClient.callTool({
        name: 'app_pty_open',
        arguments: { serverId: srv.id, cols: 90, rows: 28 },
      });
      expect(openCall.isError).toBeFalsy();
      const openData = openCall.structuredContent as {
        sessionId: string;
        cols: number;
        rows: number;
        reattached: boolean;
        cursor: number;
      };
      expect(openData.sessionId).toBeTruthy();
      expect(openData.cols).toBe(90);
      expect(openData.rows).toBe(28);
      expect(openData.reattached).toBe(false);

      const writeCall = await mcpClient.callTool({
        name: 'app_pty_write',
        arguments: { sessionId: openData.sessionId, data: 'mcp-pty-check\r' },
      });
      expect(writeCall.isError).toBeFalsy();

      let acc = '';
      let cur = openData.cursor;
      for (let i = 0; i < 5 && !acc.includes('echo: mcp-pty-check'); i++) {
        const readCall = await mcpClient.callTool({
          name: 'app_pty_read',
          arguments: { sessionId: openData.sessionId, cursor: cur, waitMs: 2000 },
        });
        expect(readCall.isError).toBeFalsy();
        const r = readCall.structuredContent as { data: string; cursor: number; closed: boolean };
        acc += r.data;
        cur = r.cursor;
      }
      expect(acc).toContain('echo: mcp-pty-check');

      const resizeCall = await mcpClient.callTool({
        name: 'app_pty_resize',
        arguments: { sessionId: openData.sessionId, cols: 110, rows: 30 },
      });
      expect(resizeCall.isError).toBeFalsy();
      expect((resizeCall.structuredContent as { ok: boolean }).ok).toBe(true);

      const closeCall = await mcpClient.callTool({
        name: 'app_pty_close',
        arguments: { sessionId: openData.sessionId },
      });
      expect(closeCall.isError).toBeFalsy();
      expect((closeCall.structuredContent as { closed: boolean }).closed).toBe(true);

      const audit = ctx.store.getAuditLog({ serverId: srv.id, source: 'console' });
      expect(audit.some((a) => a.action === 'pty_open' && a.ok)).toBe(true);
    } finally {
      await mcpClient.close();
      await ctx.dispose();
    }
  });
});
