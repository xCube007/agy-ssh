import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateOperationPolicy, normalizeToolName } from '../shared/policy.js';
import type { PolicyDecision, ServerConfig } from '../shared/types.js';

const GUARDED_TOOLS = new Set(['ssh_exec', 'ssh_write_file', 'ssh_upload_file']);
const WRAPPER_TOOLS = new Set(['call_mcp_tool', 'mcp_tool']);

export interface HookOutput {
  decision: PolicyDecision;
  reason?: string;
}

const ALLOW_PASSTHROUGH: HookOutput = { decision: 'allow' };

interface ServersFileShape {
  servers?: ServerConfig[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function parseMaybeJsonObject(value: unknown): Record<string, unknown> {
  const rec = asRecord(value);
  if (rec) return rec;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        return asRecord(parsed) ?? {};
      } catch {
        return {};
      }
    }
  }
  return {};
}

function pickFirstString(
  obj: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function isAgySshServerName(serverName: string): boolean {
  const lower = serverName.trim().toLowerCase();
  return lower.includes('agy-ssh') || lower === 'ssh';
}

function extractToolAndArgs(payload: Record<string, unknown>): {
  serverName?: string;
  toolName: string;
  toolArgs: Record<string, unknown>;
} | null {
  const toolCall = asRecord(payload.toolCall) ?? asRecord(payload.tool_call);

  const outerName =
    (toolCall
      ? pickFirstString(toolCall, ['name', 'toolName', 'tool_name', 'ToolName'])
      : undefined) ??
    pickFirstString(payload, ['toolName', 'tool_name', 'ToolName', 'name']);

  if (!outerName) {
    return null;
  }

  const outerArgs = parseMaybeJsonObject(
    toolCall
      ? (toolCall.args ?? toolCall.arguments ?? toolCall.Arguments ?? toolCall.input)
      : (payload.args ??
          payload.arguments ??
          payload.Arguments ??
          payload.toolInput ??
          payload.tool_input),
  );

  const outerLower = outerName.trim().toLowerCase();
  if (WRAPPER_TOOLS.has(outerLower)) {
    const serverName = pickFirstString(outerArgs, [
      'ServerName',
      'serverName',
      'server_name',
      'server',
    ]);
    const innerName = pickFirstString(outerArgs, [
      'ToolName',
      'toolName',
      'tool_name',
      'name',
      'Name',
      'tool',
    ]);
    if (!innerName) {
      return null;
    }
    const innerArgs = parseMaybeJsonObject(
      outerArgs.Arguments ??
        outerArgs.arguments ??
        outerArgs.args ??
        outerArgs.Args ??
        outerArgs.toolArgs ??
        outerArgs.tool_args ??
        outerArgs.input ??
        outerArgs.params,
    );
    return {
      serverName,
      toolName: innerName,
      toolArgs: innerArgs,
    };
  }

  return {
    toolName: outerName,
    toolArgs: outerArgs,
  };
}

export function resolveHookDataDir(argv: string[] = process.argv.slice(2)): string {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--data-dir' || arg === '--data_dir') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) return path.resolve(next);
    } else if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val) return path.resolve(val);
    } else if (arg.startsWith('--data_dir=')) {
      const val = arg.slice('--data_dir='.length).trim();
      if (val) return path.resolve(val);
    }
  }

  const fromEnv = process.env.PLUGIN_DATA?.trim() || process.env.AGY_SSH_DATA_DIR?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }

  const defaultPluginDataDir = path.join(
    os.homedir(),
    '.gemini',
    'antigravity',
    'plugin_data',
    'agy-ssh',
  );
  if (fs.existsSync(path.join(defaultPluginDataDir, 'servers.json'))) {
    return defaultPluginDataDir;
  }

  const legacyDataDir = path.join(os.homedir(), '.agy-ssh');
  if (fs.existsSync(path.join(legacyDataDir, 'servers.json'))) {
    return legacyDataDir;
  }

  return defaultPluginDataDir;
}

function loadServersFromDataDir(dataDir: string): ServerConfig[] {
  const serversPath = path.join(dataDir, 'servers.json');
  if (!fs.existsSync(serversPath)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(serversPath, 'utf8').trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ServersFileShape | ServerConfig[];
    if (Array.isArray(parsed)) {
      return parsed;
    }
    return Array.isArray(parsed.servers) ? parsed.servers : [];
  } catch {
    return [];
  }
}

export function evaluateHookPayload(rawStdin: string, dataDir?: string): HookOutput {
  const trimmed = rawStdin.trim();
  if (!trimmed) {
    return { ...ALLOW_PASSTHROUGH };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ...ALLOW_PASSTHROUGH };
  }

  const payload = asRecord(parsed);
  if (!payload) {
    return { ...ALLOW_PASSTHROUGH };
  }

  const extracted = extractToolAndArgs(payload);
  if (!extracted) {
    return { ...ALLOW_PASSTHROUGH };
  }

  // If call_mcp_tool explicitly targets another MCP server, allow without interference.
  if (extracted.serverName && !isAgySshServerName(extracted.serverName)) {
    return { ...ALLOW_PASSTHROUGH };
  }

  const canonicalTool = normalizeToolName(extracted.toolName);
  if (!GUARDED_TOOLS.has(canonicalTool)) {
    return { ...ALLOW_PASSTHROUGH };
  }

  const serverRef = pickFirstString(extracted.toolArgs, [
    'server',
    'serverAlias',
    'server_alias',
    'serverId',
    'server_id',
    'alias',
  ]);
  if (!serverRef) {
    return { ...ALLOW_PASSTHROUGH };
  }

  const effectiveDataDir = dataDir ?? resolveHookDataDir();
  const servers = loadServersFromDataDir(effectiveDataDir);
  const lowerRef = serverRef.toLowerCase();
  const server =
    servers.find((s) => s.id === serverRef) ??
    servers.find((s) => s.alias?.toLowerCase() === lowerRef);

  if (!server) {
    return { ...ALLOW_PASSTHROUGH };
  }

  const command = pickFirstString(extracted.toolArgs, ['command', 'cmd']);
  const remotePath = pickFirstString(extracted.toolArgs, ['remotePath', 'remote_path', 'path']);

  const evaluation = evaluateOperationPolicy({
    server,
    tool: canonicalTool,
    command,
    remotePath,
  });

  if (evaluation.decision === 'deny' || evaluation.decision === 'force_ask') {
    const reason =
      evaluation.reason?.trim() ||
      `Operation "${canonicalTool}" on server "${server.alias}" was blocked by safety policy / 服务器 "${server.alias}" 的安全策略拦截了 ${canonicalTool} 操作。`;
    return {
      decision: evaluation.decision,
      reason,
    };
  }

  return {
    decision: 'allow',
    ...(evaluation.reason?.trim() ? { reason: evaluation.reason.trim() } : {}),
  };
}

function readAllStdin(): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    process.stdin.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.on('error', reject);
  });
}

async function main(): Promise<void> {
  const input = await readAllStdin();
  const output = evaluateHookPayload(input);
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

const isEntryPoint = (() => {
  try {
    if (!process.argv[1]) return false;
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isEntryPoint) {
  main().catch(() => {
    process.stdout.write(`${JSON.stringify(ALLOW_PASSTHROUGH)}\n`);
    process.exit(0);
  });
}
