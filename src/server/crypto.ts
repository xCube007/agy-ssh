import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH_BYTES = 32;
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const PAYLOAD_VERSION = 'v1';
const MASTER_KEY_FILENAME = '.master.key';

const DPAPI_PREFIX = 'dpapi:';
const RAW_PREFIX = 'raw:';

const cachedKeysByPath = new Map<string, Buffer>();

function runPowerShellDpapi(action: 'Protect' | 'Unprotect', base64Input: string): string {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$bytes = [Convert]::FromBase64String($env:AGY_SSH_DPAPI_IN)',
    action === 'Protect'
      ? '$out = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)'
      : '$out = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('; ');

  const stdout = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      env: {
        ...process.env,
        AGY_SSH_DPAPI_IN: base64Input,
      },
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error(`Windows DPAPI ${action} returned empty output.`);
  }
  return trimmed;
}

export function dpapiProtect(plainBytes: Buffer): Buffer {
  const protectedBase64 = runPowerShellDpapi('Protect', plainBytes.toString('base64'));
  return Buffer.from(protectedBase64, 'base64');
}

export function dpapiUnprotect(protectedBytes: Buffer): Buffer {
  const plainBase64 = runPowerShellDpapi('Unprotect', protectedBytes.toString('base64'));
  return Buffer.from(plainBase64, 'base64');
}

function writeFileAtomicSync(filePath: string, content: string, mode = 0o600): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode });
  try {
    fs.chmodSync(tmpPath, mode);
  } catch {
    // chmod may be a no-op on Windows; ignore.
  }
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function encryptString(plaintext: string, key: Buffer): string {
  if (key.length !== KEY_LENGTH_BYTES) {
    throw new Error(`Invalid AES-256-GCM key length: expected ${KEY_LENGTH_BYTES} bytes, got ${key.length}.`);
  }
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [
    PAYLOAD_VERSION,
    iv.toString('base64'),
    authTag.toString('base64'),
    encrypted.toString('base64'),
  ].join(':');
}

export function decryptString(ciphertext: string, key: Buffer): string {
  if (key.length !== KEY_LENGTH_BYTES) {
    throw new Error(`Invalid AES-256-GCM key length: expected ${KEY_LENGTH_BYTES} bytes, got ${key.length}.`);
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== PAYLOAD_VERSION) {
    throw new Error('Malformed encrypted payload format.');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const authTag = Buffer.from(parts[2], 'base64');
  const encrypted = Buffer.from(parts[3], 'base64');

  if (iv.length !== IV_LENGTH_BYTES) {
    throw new Error(`Invalid IV length: expected ${IV_LENGTH_BYTES} bytes.`);
  }
  if (authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error(`Invalid auth tag length: expected ${AUTH_TAG_LENGTH_BYTES} bytes.`);
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export interface MasterKeyOptions {
  /** Override whether Windows DPAPI should be attempted (defaults to process.platform === 'win32'). */
  useDpapi?: boolean;
  /** Disable module-level path caching (useful in isolated tests). */
  bypassCache?: boolean;
}

export function loadOrCreateMasterKey(dataDir: string, options: MasterKeyOptions = {}): Buffer {
  const keyFilePath = path.resolve(dataDir, MASTER_KEY_FILENAME);
  if (!options.bypassCache) {
    const cached = cachedKeysByPath.get(keyFilePath);
    if (cached) {
      return Buffer.from(cached);
    }
  }

  const shouldUseDpapi = options.useDpapi ?? process.platform === 'win32';

  if (fs.existsSync(keyFilePath)) {
    const rawContent = fs.readFileSync(keyFilePath, 'utf8').trim();
    let key: Buffer;
    if (rawContent.startsWith(DPAPI_PREFIX)) {
      const protectedBytes = Buffer.from(rawContent.slice(DPAPI_PREFIX.length), 'base64');
      key = dpapiUnprotect(protectedBytes);
    } else if (rawContent.startsWith(RAW_PREFIX)) {
      key = Buffer.from(rawContent.slice(RAW_PREFIX.length), 'base64');
    } else {
      // Backwards-compatible fallback for bare base64 key files
      key = Buffer.from(rawContent, 'base64');
    }

    if (key.length !== KEY_LENGTH_BYTES) {
      throw new Error(
        `Corrupted master key at ${keyFilePath}: expected ${KEY_LENGTH_BYTES} bytes, got ${key.length}.`,
      );
    }

    if (!options.bypassCache) {
      cachedKeysByPath.set(keyFilePath, Buffer.from(key));
    }
    return key;
  }

  const newKey = crypto.randomBytes(KEY_LENGTH_BYTES);
  let serialized: string;

  if (shouldUseDpapi) {
    try {
      const protectedBytes = dpapiProtect(newKey);
      serialized = `${DPAPI_PREFIX}${protectedBytes.toString('base64')}\n`;
    } catch {
      // Safe fallback if DPAPI is unavailable in a restricted environment
      serialized = `${RAW_PREFIX}${newKey.toString('base64')}\n`;
    }
  } else {
    serialized = `${RAW_PREFIX}${newKey.toString('base64')}\n`;
  }

  writeFileAtomicSync(keyFilePath, serialized, 0o600);

  if (!options.bypassCache) {
    cachedKeysByPath.set(keyFilePath, Buffer.from(newKey));
  }
  return newKey;
}

export function clearMasterKeyCache(dataDir?: string): void {
  if (dataDir) {
    cachedKeysByPath.delete(path.resolve(dataDir, MASTER_KEY_FILENAME));
  } else {
    cachedKeysByPath.clear();
  }
}

export interface SecretCryptoOptions {
  dataDir?: string;
  masterKey?: Buffer;
  useDpapi?: boolean;
  bypassCache?: boolean;
}

export class SecretCrypto {
  private readonly dataDir?: string;
  private readonly useDpapi?: boolean;
  private readonly bypassCache?: boolean;
  private cachedKey: Buffer | null = null;

  constructor(options: SecretCryptoOptions = {}) {
    this.dataDir = options.dataDir;
    this.useDpapi = options.useDpapi;
    this.bypassCache = options.bypassCache;
    if (options.masterKey) {
      if (options.masterKey.length !== KEY_LENGTH_BYTES) {
        throw new Error(
          `Injected masterKey must be ${KEY_LENGTH_BYTES} bytes, got ${options.masterKey.length}.`,
        );
      }
      this.cachedKey = Buffer.from(options.masterKey);
    }
  }

  getMasterKey(): Buffer {
    if (this.cachedKey) {
      return this.cachedKey;
    }
    if (!this.dataDir) {
      throw new Error('SecretCrypto requires either dataDir or masterKey.');
    }
    this.cachedKey = loadOrCreateMasterKey(this.dataDir, {
      useDpapi: this.useDpapi,
      bypassCache: this.bypassCache,
    });
    return this.cachedKey;
  }

  encrypt(plaintext: string): string {
    return encryptString(plaintext, this.getMasterKey());
  }

  decrypt(ciphertext: string): string {
    return decryptString(ciphertext, this.getMasterKey());
  }

  encryptJson<T>(value: T): string {
    return this.encrypt(JSON.stringify(value));
  }

  decryptJson<T>(ciphertext: string): T {
    return JSON.parse(this.decrypt(ciphertext)) as T;
  }
}
