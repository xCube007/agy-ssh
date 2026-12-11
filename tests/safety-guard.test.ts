import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DataStore } from '../src/server/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOK_SCRIPT = path.resolve(__dirname, '..', 'dist', 'hooks', 'safety-guard.js');

let dataDir = '';

function runSafetyGuard(
  stdinPayload: unknown,
  customEnv?: NodeJS.ProcessEnv,
): Record<string, unknown> {
  const input =
    typeof stdinPayload === 'string' ? stdinPayload : JSON.stringify(stdinPayload);
  const result = spawnSync(process.execPath, [HOOK_SCRIPT], {
    input,
    encoding: 'utf8',
    env: {
      ...process.env,
      PLUGIN_DATA: dataDir,
      ...customEnv,
    },
    timeout: 10_000,
  });

  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const stdout = result.stdout.trim();
  expect(stdout.length).toBeGreaterThan(0);
  const parsed = JSON.parse(stdout) as Record<string, unknown>;
  expect(typeof parsed.decision).toBe('string');
  return parsed;
}

beforeAll(() => {
  expect(
    fs.existsSync(HOOK_SCRIPT),
    `Built hook script missing at ${HOOK_SCRIPT}. Run "npm run build:hooks" first.`,
  ).toBe(true);

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ssh-hook-'));
  const store = new DataStore(dataDir, {
    cryptoOptions: { masterKey: crypto.randomBytes(32) },
  });

  store.saveServer({
    alias: 'perm-srv',
    host: '127.0.0.1',
    username: 'root',
    authType: 'password',
    password: 'pw',
    permissionMode: 'permissive',
    aiEnabled: true,
  });

  store.saveServer({
    alias: 'std-srv',
    host: '127.0.0.1',
    username: 'ubuntu',
    authType: 'password',
    password: 'pw',
    permissionMode: 'standard',
    aiEnabled: true,
  });

  store.saveServer({
    alias: 'ro-srv',
    host: '127.0.0.1',
    username: 'viewer',
    authType: 'password',
    password: 'pw',
    permissionMode: 'readonly',
    aiEnabled: true,
  });

  store.saveServer({
    alias: 'noai-srv',
    host: '127.0.0.1',
    username: 'admin',
    authType: 'password',
    password: 'pw',
    permissionMode: 'permissive',
    aiEnabled: false,
  });
});

afterAll(() => {
  if (dataDir) {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

describe('dist/hooks/safety-guard.js child process', () => {
  it('always returns explicit {"decision":"allow"} for unguarded tools, unrelated MCP servers, and malformed input', () => {
    expect(
      runSafetyGuard({
        toolName: 'read_file',
        toolInput: { Path: '/tmp/foo' },
      }),
    ).toEqual({ decision: 'allow' });

    expect(
      runSafetyGuard({
        toolName: 'ssh_list_servers',
        toolInput: {},
      }),
    ).toEqual({ decision: 'allow' });

    expect(
      runSafetyGuard({
        toolName: 'open_ssh_panel',
        toolInput: {},
      }),
    ).toEqual({ decision: 'allow' });

    // Antigravity call_mcp_tool shape for unguarded agy-ssh tools
    expect(
      runSafetyGuard({
        toolName: 'call_mcp_tool',
        toolInput: {
          ServerName: 'agy-ssh_ssh',
          ToolName: 'ssh_list_servers',
          Arguments: {},
        },
      }),
    ).toEqual({ decision: 'allow' });

    expect(
      runSafetyGuard({
        toolName: 'call_mcp_tool',
        toolInput: {
          ServerName: 'agy-ssh_ssh',
          ToolName: 'open_ssh_panel',
          Arguments: {},
        },
      }),
    ).toEqual({ decision: 'allow' });

    // Unrelated MCP server via call_mcp_tool (even if ToolName happens to look like ssh_exec)
    expect(
      runSafetyGuard({
        toolName: 'call_mcp_tool',
        toolInput: {
          ServerName: 'github',
          ToolName: 'list_pull_requests',
          Arguments: { repo: 'org/app' },
        },
      }),
    ).toEqual({ decision: 'allow' });

    expect(
      runSafetyGuard({
        toolName: 'call_mcp_tool',
        toolInput: {
          ServerName: 'other_mcp_server',
          ToolName: 'ssh_exec',
          Arguments: { server: 'ro-srv', command: 'rm -rf /tmp/x' },
        },
      }),
    ).toEqual({ decision: 'allow' });

    expect(runSafetyGuard('not valid json')).toEqual({ decision: 'allow' });
    expect(runSafetyGuard('')).toEqual({ decision: 'allow' });
  });

  it('evaluates direct tool names (including namespaced MCP prefixes)', () => {
    // Standard safe command -> allow
    const allowRes = runSafetyGuard({
      toolName: 'ssh_exec',
      toolInput: { server: 'std-srv', command: 'df -h' },
    });
    expect(allowRes.decision).toBe('allow');

    // Standard high-risk command with namespaced prefix -> force_ask with non-empty reason
    const askRes = runSafetyGuard({
      toolName: 'agy-ssh_ssh_exec',
      toolInput: { server: 'STD-SRV', command: 'sudo rm -rf /tmp/old-build' },
    });
    expect(askRes.decision).toBe('force_ask');
    expect(typeof askRes.reason).toBe('string');
    expect((askRes.reason as string).trim().length).toBeGreaterThan(0);

    // Permissive high-risk command -> allow
    const permRes = runSafetyGuard({
      toolName: 'ssh_exec',
      toolInput: { server: 'perm-srv', command: 'rm -rf /tmp/old-build' },
    });
    expect(permRes.decision).toBe('allow');

    // Readonly write -> deny with non-empty reason
    const denyRes = runSafetyGuard({
      toolName: 'agy-ssh_ssh_write_file',
      toolInput: {
        server: 'ro-srv',
        remotePath: '/tmp/file.txt',
        content: 'hello',
      },
    });
    expect(denyRes.decision).toBe('deny');
    expect(typeof denyRes.reason).toBe('string');
    expect((denyRes.reason as string).trim().length).toBeGreaterThan(0);
  });

  it('evaluates call_mcp_tool and mcp_tool wrappers (object and JSON-string arguments)', () => {
    // Standard sensitive path write via Antigravity call_mcp_tool { ServerName, ToolName, Arguments } -> force_ask
    const sensitiveWrite = runSafetyGuard({
      toolName: 'call_mcp_tool',
      toolInput: {
        ServerName: 'agy-ssh_ssh',
        ToolName: 'ssh_write_file',
        Arguments: {
          server: 'std-srv',
          remotePath: '/etc/nginx/nginx.conf',
          content: 'server {}',
        },
      },
    });
    expect(sensitiveWrite.decision).toBe('force_ask');
    expect((sensitiveWrite.reason as string).trim().length).toBeGreaterThan(0);

    // Standard sensitive upload via call_mcp_tool with JSON-stringified Arguments -> force_ask
    const sensitiveUpload = runSafetyGuard({
      toolName: 'call_mcp_tool',
      toolInput: {
        ServerName: 'agy-ssh_ssh',
        ToolName: 'agy-ssh_ssh_upload_file',
        Arguments: JSON.stringify({
          server: 'std-srv',
          localPath: 'C:/tmp/key.pub',
          remotePath: '/root/.ssh/authorized_keys',
        }),
      },
    });
    expect(sensitiveUpload.decision).toBe('force_ask');
    expect((sensitiveUpload.reason as string).trim().length).toBeGreaterThan(0);

    // Readonly mutating exec via mcp_tool -> deny
    const roDeny = runSafetyGuard({
      toolCall: {
        name: 'mcp_tool',
        args: {
          serverName: 'agy-ssh_ssh',
          name: 'ssh_exec',
          args: {
            server: 'ro-srv',
            command: 'systemctl restart nginx',
          },
        },
      },
    });
    expect(roDeny.decision).toBe('deny');
    expect((roDeny.reason as string).trim().length).toBeGreaterThan(0);

    // aiEnabled=false even for harmless ls -> deny
    const aiDisabled = runSafetyGuard({
      toolName: 'call_mcp_tool',
      toolInput: {
        ServerName: 'agy-ssh_ssh',
        ToolName: 'ssh_exec',
        Arguments: {
          server: 'noai-srv',
          command: 'ls -la',
        },
      },
    });
    expect(aiDisabled.decision).toBe('deny');
    expect((aiDisabled.reason as string).trim().length).toBeGreaterThan(0);
  });

  it('returns explicit {"decision":"allow"} when server alias is unknown', () => {
    expect(
      runSafetyGuard({
        toolName: 'ssh_exec',
        toolInput: { server: 'non-existent', command: 'ls' },
      }),
    ).toEqual({ decision: 'allow' });
  });
});
