import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_AUDIT_ENTRIES } from '../src/shared/types.js';
import { DataStore } from '../src/server/store.js';

const tempDirs: string[] = [];

function createStore(): { dir: string; store: DataStore } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ssh-store-'));
  tempDirs.push(dir);
  const store = new DataStore(dir, {
    cryptoOptions: { masterKey: crypto.randomBytes(32) },
  });
  return { dir, store };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('DataStore server CRUD and secret isolation', () => {
  it('supports create, list, lookup by id/alias, update, and delete', () => {
    const { store } = createStore();
    expect(store.listServers()).toEqual([]);

    const created = store.saveServer({
      alias: 'prod-web-01',
      host: '10.0.0.10',
      port: 2222,
      username: 'ubuntu',
      authType: 'password',
      password: 'top-secret-password',
      tags: ['Prod', 'web', 'prod'],
      description: 'Primary web server',
      permissionMode: 'standard',
      aiEnabled: true,
    });

    expect(created.id).toBeTruthy();
    expect(created.port).toBe(2222);
    expect(created.hasPassword).toBe(true);
    expect(created.hasPassphrase).toBe(false);
    expect(created.tags).toEqual(['Prod', 'web']);

    expect(store.listServers()).toHaveLength(1);
    expect(store.getServerById(created.id)?.alias).toBe('prod-web-01');
    expect(store.getServerByAlias('PROD-WEB-01')?.id).toBe(created.id);
    expect(store.resolveServer(created.id)?.id).toBe(created.id);
    expect(store.resolveServer('prod-web-01')?.id).toBe(created.id);

    const updated = store.saveServer({
      id: created.id,
      alias: 'PROD-WEB-01',
      host: '10.0.0.11',
      port: 22,
      username: 'deploy',
      authType: 'password',
      permissionMode: 'readonly',
      aiEnabled: false,
    });
    expect(updated.id).toBe(created.id);
    expect(updated.host).toBe('10.0.0.11');
    expect(updated.permissionMode).toBe('readonly');
    expect(updated.aiEnabled).toBe(false);

    expect(store.deleteServer(created.id)).toBe(true);
    expect(store.deleteServer(created.id)).toBe(false);
    expect(store.listServers()).toHaveLength(0);
    expect(store.getServerSecret(created.id)).toEqual({});
  });

  it('enforces case-insensitive alias uniqueness across distinct servers', () => {
    const { store } = createStore();
    store.saveServer({
      alias: 'Staging-DB',
      host: '10.0.1.5',
      username: 'postgres',
      authType: 'password',
      password: 'pw1',
    });

    expect(() =>
      store.saveServer({
        alias: 'staging-db',
        host: '10.0.1.6',
        username: 'postgres',
        authType: 'password',
        password: 'pw2',
      }),
    ).toThrow(/已存在|冲突/);
  });

  it('never writes plaintext secrets to servers.json or secrets.enc.json', () => {
    const { dir, store } = createStore();
    const passwordPlain = 'UltraSecretPassword_987654!';
    const passphrasePlain = 'UltraSecretPassphrase_123456!';

    const pwServer = store.saveServer({
      alias: 'pw-box',
      host: '192.168.1.10',
      username: 'root',
      authType: 'password',
      password: passwordPlain,
    });

    const keyServer = store.saveServer({
      alias: 'key-box',
      host: '192.168.1.11',
      username: 'ubuntu',
      authType: 'privateKey',
      privateKeyPath: '~/.ssh/id_ed25519',
      passphrase: passphrasePlain,
    });

    const serversRaw = fs.readFileSync(path.join(dir, 'servers.json'), 'utf8');
    expect(serversRaw).not.toContain(passwordPlain);
    expect(serversRaw).not.toContain(passphrasePlain);
    expect(serversRaw).not.toContain('"password":');
    expect(serversRaw).not.toContain('"passphrase":');
    const parsedServers = JSON.parse(serversRaw) as { servers: Array<Record<string, unknown>> };
    for (const srv of parsedServers.servers) {
      expect('password' in srv).toBe(false);
      expect('passphrase' in srv).toBe(false);
    }

    const secretsRaw = fs.readFileSync(path.join(dir, 'secrets.enc.json'), 'utf8');
    expect(secretsRaw).not.toContain(passwordPlain);
    expect(secretsRaw).not.toContain(passphrasePlain);

    expect(store.getServerSecret(pwServer.id)).toEqual({ password: passwordPlain });
    expect(store.getServerSecret(keyServer.id)).toEqual({ passphrase: passphrasePlain });
  });

  it('preserves existing secrets when blank/omitted on edit, and clears when explicitly requested', () => {
    const { store } = createStore();
    const srv = store.saveServer({
      alias: 'app-node',
      host: '10.1.1.1',
      username: 'app',
      authType: 'privateKey',
      privateKeyPath: '/keys/id_rsa',
      password: 'initial-password',
      passphrase: 'initial-passphrase',
    });

    // Edit without passing password/passphrase (or passing empty strings)
    const afterBlankEdit = store.saveServer({
      id: srv.id,
      alias: 'app-node',
      host: '10.1.1.2',
      username: 'app',
      authType: 'privateKey',
      privateKeyPath: '/keys/id_rsa',
      password: '',
      passphrase: '',
    });

    expect(afterBlankEdit.hasPassword).toBe(true);
    expect(afterBlankEdit.hasPassphrase).toBe(true);
    expect(store.getServerSecret(srv.id)).toEqual({
      password: 'initial-password',
      passphrase: 'initial-passphrase',
    });

    // Explicitly clear password while rotating passphrase
    const afterClear = store.saveServer({
      id: srv.id,
      alias: 'app-node',
      host: '10.1.1.2',
      username: 'app',
      authType: 'privateKey',
      privateKeyPath: '/keys/id_rsa',
      clearPassword: true,
      passphrase: 'rotated-passphrase',
    });

    expect(afterClear.hasPassword).toBe(false);
    expect(afterClear.hasPassphrase).toBe(true);
    expect(store.getServerSecret(srv.id)).toEqual({
      passphrase: 'rotated-passphrase',
    });
  });
});

describe('DataStore audit ring buffer', () => {
  it('caps audit log at MAX_AUDIT_ENTRIES (500) keeping newest entries first', () => {
    const { store } = createStore();
    const total = MAX_AUDIT_ENTRIES + 25;

    for (let i = 1; i <= total; i++) {
      store.appendAudit({
        serverId: i % 2 === 0 ? 'srv-a' : 'srv-b',
        serverAlias: i % 2 === 0 ? 'alpha' : 'beta',
        source: i % 3 === 0 ? 'console' : 'ai',
        action: i % 3 === 0 ? 'console_exec' : 'ssh_exec',
        summary: `cmd-${i}`,
        ok: true,
        durationMs: i,
      });
    }

    const all = store.getAuditLog();
    expect(all).toHaveLength(MAX_AUDIT_ENTRIES);
    expect(all[0].summary).toBe(`cmd-${total}`);
    expect(all[all.length - 1].summary).toBe(`cmd-${total - MAX_AUDIT_ENTRIES + 1}`);

    // Filtering by serverId, source, and limit
    const onlyAlpha = store.getAuditLog({ serverId: 'srv-a' });
    expect(onlyAlpha.every((e) => e.serverId === 'srv-a')).toBe(true);
    expect(onlyAlpha.length).toBeGreaterThan(0);

    const onlyConsole = store.getAuditLog({ source: 'console', limit: 10 });
    expect(onlyConsole).toHaveLength(10);
    expect(onlyConsole.every((e) => e.source === 'console')).toBe(true);

    // Clear per-server then clear globally
    const remainingAfterAlphaClear = store.clearAuditLog('srv-a');
    expect(remainingAfterAlphaClear.every((e) => e.serverId !== 'srv-a')).toBe(true);
    expect(store.clearAuditLog()).toEqual([]);
    expect(store.getAuditLog()).toEqual([]);
  });
});

describe('DataStore panel intent handoff', () => {
  it('saves, consumes once, and expires stale panel intents', () => {
    const { dir, store } = createStore();
    expect(store.consumePanelIntent()).toBeNull();

    const saved = store.savePanelIntent({
      tab: 'console',
      serverAlias: 'prod-web',
      prefill: { host: '10.0.0.5', username: 'ubuntu' },
    });
    expect(saved.tab).toBe('console');
    expect(saved.serverAlias).toBe('prod-web');
    expect(saved.prefill?.host).toBe('10.0.0.5');

    const consumed = store.consumePanelIntent();
    expect(consumed?.tab).toBe('console');
    expect(consumed?.serverAlias).toBe('prod-web');
    expect(consumed?.prefill?.host).toBe('10.0.0.5');
    // Second consume returns null
    expect(store.consumePanelIntent()).toBeNull();

    // Expired intent is discarded
    const expiredPath = path.join(dir, 'panel-intent.json');
    fs.writeFileSync(
      expiredPath,
      JSON.stringify({
        tab: 'servers',
        createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      }),
      'utf8',
    );
    expect(store.consumePanelIntent(60_000)).toBeNull();
    expect(fs.existsSync(expiredPath)).toBe(false);
  });
});
