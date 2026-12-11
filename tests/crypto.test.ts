import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SecretCrypto,
  clearMasterKeyCache,
  decryptString,
  dpapiProtect,
  dpapiUnprotect,
  encryptString,
  loadOrCreateMasterKey,
} from '../src/server/crypto.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ssh-crypto-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearMasterKeyCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('AES-256-GCM string encryption', () => {
  it('roundtrips ASCII, Unicode, empty, and large secrets', () => {
    const key = crypto.randomBytes(32);
    const samples = [
      '',
      's3cr3t!@#',
      '中文密码🔐🚀with\nnewlines\tand spaces',
      'x'.repeat(32_768),
    ];

    for (const plaintext of samples) {
      const ciphertext = encryptString(plaintext, key);
      expect(ciphertext.startsWith('v1:')).toBe(true);
      expect(ciphertext).not.toContain(plaintext || 'NEVER_EMPTY_MATCH');
      expect(decryptString(ciphertext, key)).toBe(plaintext);
    }
  });

  it('uses a fresh random IV on every encryption', () => {
    const key = crypto.randomBytes(32);
    const c1 = encryptString('same-password', key);
    const c2 = encryptString('same-password', key);
    expect(c1).not.toBe(c2);
    expect(decryptString(c1, key)).toBe('same-password');
    expect(decryptString(c2, key)).toBe('same-password');
  });

  it('detects tampering in ciphertext, authTag, IV, format, or wrong key', () => {
    const key = crypto.randomBytes(32);
    const wrongKey = crypto.randomBytes(32);
    const ciphertext = encryptString('super-secret-password', key);
    const [version, ivB64, tagB64, dataB64] = ciphertext.split(':');

    // Wrong key
    expect(() => decryptString(ciphertext, wrongKey)).toThrow();

    // Tampered ciphertext data
    const dataBuf = Buffer.from(dataB64, 'base64');
    dataBuf[0] ^= 0xff;
    expect(() =>
      decryptString([version, ivB64, tagB64, dataBuf.toString('base64')].join(':'), key),
    ).toThrow();

    // Tampered auth tag
    const tagBuf = Buffer.from(tagB64, 'base64');
    tagBuf[0] ^= 0x01;
    expect(() =>
      decryptString([version, ivB64, tagBuf.toString('base64'), dataB64].join(':'), key),
    ).toThrow();

    // Tampered IV
    const ivBuf = Buffer.from(ivB64, 'base64');
    ivBuf[0] ^= 0x80;
    expect(() =>
      decryptString([version, ivBuf.toString('base64'), tagB64, dataB64].join(':'), key),
    ).toThrow();

    // Malformed format / version
    expect(() => decryptString(`v2:${ivB64}:${tagB64}:${dataB64}`, key)).toThrow();
    expect(() => decryptString('not-valid', key)).toThrow();
  });

  it('rejects invalid key lengths', () => {
    const shortKey = crypto.randomBytes(16);
    expect(() => encryptString('abc', shortKey)).toThrow();
    expect(() => decryptString('v1:a:b:c', shortKey)).toThrow();
    expect(() => new SecretCrypto({ masterKey: shortKey })).toThrow();
  });
});

describe('Master key persistence & SecretCrypto', () => {
  it('persists and reloads the same 32-byte master key (raw fallback mode)', () => {
    const dir = makeTempDir();
    const k1 = loadOrCreateMasterKey(dir, { useDpapi: false, bypassCache: true });
    expect(k1.length).toBe(32);

    const keyFile = path.join(dir, '.master.key');
    expect(fs.existsSync(keyFile)).toBe(true);
    expect(fs.readFileSync(keyFile, 'utf8').startsWith('raw:')).toBe(true);

    clearMasterKeyCache(dir);
    const k2 = loadOrCreateMasterKey(dir, { useDpapi: false, bypassCache: true });
    expect(k2.equals(k1)).toBe(true);

    const sc1 = new SecretCrypto({ dataDir: dir, useDpapi: false, bypassCache: true });
    const enc = sc1.encryptJson({ password: 'pw1', passphrase: 'pp1' });
    const sc2 = new SecretCrypto({ dataDir: dir, useDpapi: false, bypassCache: true });
    expect(sc2.decryptJson(enc)).toEqual({ password: 'pw1', passphrase: 'pp1' });
  });

  it.skipIf(process.platform !== 'win32')(
    'protects and unprotects bytes via Windows DPAPI and persists dpapi: master key',
    () => {
      const sample = crypto.randomBytes(32);
      const protectedBuf = dpapiProtect(sample);
      expect(protectedBuf.equals(sample)).toBe(false);
      const restored = dpapiUnprotect(protectedBuf);
      expect(restored.equals(sample)).toBe(true);

      const dir = makeTempDir();
      const k1 = loadOrCreateMasterKey(dir, { useDpapi: true, bypassCache: true });
      expect(k1.length).toBe(32);

      const rawKeyFile = fs.readFileSync(path.join(dir, '.master.key'), 'utf8');
      expect(rawKeyFile.startsWith('dpapi:')).toBe(true);

      clearMasterKeyCache(dir);
      const k2 = loadOrCreateMasterKey(dir, { useDpapi: true, bypassCache: true });
      expect(k2.equals(k1)).toBe(true);

      const sc1 = new SecretCrypto({ dataDir: dir, useDpapi: true, bypassCache: true });
      const enc = sc1.encrypt('dpapi-protected-secret');
      clearMasterKeyCache(dir);
      const sc2 = new SecretCrypto({ dataDir: dir, useDpapi: true, bypassCache: true });
      expect(sc2.decrypt(enc)).toBe('dpapi-protected-secret');
    },
  );
});
