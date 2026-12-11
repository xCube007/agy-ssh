import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgySshServer } from '../src/server/index.js';
import { createSidecarServer, type SidecarServerContext } from '../src/sidecar/server.js';
import { SIDECAR_VIEW_LINK } from '../src/shared/types.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Sidecar HTTP server and MCP open_ssh_panel handoff', () => {
  it('serves HTML + preload.js, enforces x-sidecar-token, and supports CRUD + intent handoff', async () => {
    const dataDir = createTempDir('agy-ssh-sidecar-data-');
    const uiDir = createTempDir('agy-ssh-sidecar-ui-');
    const htmlFile = path.join(uiDir, 'app.html');
    fs.writeFileSync(
      htmlFile,
      '<!doctype html><html><head><script src="/preload.js"></script></head><body>OK</body></html>',
      'utf8',
    );

    const token = 'test-sidecar-secret-token';
    const sidecar: SidecarServerContext = await createSidecarServer({
      dataDir,
      appHtmlPath: htmlFile,
      port: 0,
      token,
    });
    cleanups.push(() => sidecar.dispose());

    // 1. GET / and /preload.js
    const htmlRes = await fetch(`${sidecar.origin}/`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    expect(await htmlRes.text()).toContain('<script src="/preload.js"></script>');

    const preloadRes = await fetch(`${sidecar.origin}/preload.js`);
    expect(preloadRes.status).toBe(200);
    expect(preloadRes.headers.get('content-type')).toContain('javascript');

    // 2. Rejects unauthorized POST
    const unauthRes = await fetch(`${sidecar.origin}/api/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(unauthRes.status).toBe(401);

    // 3. MCP open_ssh_panel writes intent and returns sidecar:// pill link (no ui:// resource)
    const mcpCtx = createAgySshServer({ dataDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new McpClient({ name: 'sidecar-test', version: '1.0.0' });
    await Promise.all([
      mcpCtx.mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);
    cleanups.push(async () => {
      await mcpClient.close();
      await mcpCtx.dispose();
    });

    expect(mcpClient.getServerCapabilities()?.resources).toBeUndefined();
    const tools = await mcpClient.listTools();
    const openPanelTool = tools.tools.find((t) => t.name === 'open_ssh_panel');
    expect(openPanelTool).toBeDefined();
    expect(openPanelTool?._meta).toBeUndefined();

    const openRes = await mcpClient.callTool({
      name: 'open_ssh_panel',
      arguments: {
        tab: 'servers',
        prefill: { alias: 'edge-01', host: '10.20.30.40', username: 'deploy' },
      },
    });
    expect(openRes.isError).toBeFalsy();
    const text = (openRes.content as Array<{ type: string; text?: string }>)
      .map((c) => c.text ?? '')
      .join('\n');
    expect(text).toContain(SIDECAR_VIEW_LINK);

    // 4. Sidecar /api/state consumes the staged intent once
    const stateRes1 = await fetch(`${sidecar.origin}/api/state`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': token,
      },
      body: JSON.stringify({ consumeIntent: true }),
    });
    expect(stateRes1.status).toBe(200);
    const state1 = (await stateRes1.json()) as {
      servers: unknown[];
      intent?: { prefill?: { alias?: string; host?: string } };
    };
    expect(state1.servers).toEqual([]);
    expect(state1.intent?.prefill?.alias).toBe('edge-01');
    expect(state1.intent?.prefill?.host).toBe('10.20.30.40');

    const intentRes2 = await fetch(`${sidecar.origin}/api/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': token,
      },
      body: '{}',
    });
    expect(intentRes2.status).toBe(200);
    expect(await intentRes2.json()).toEqual({ intent: null });

    // 5. Save and delete server via Sidecar HTTP API
    const saveRes = await fetch(`${sidecar.origin}/api/servers/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': token,
      },
      body: JSON.stringify({
        alias: 'edge-01',
        host: '10.20.30.40',
        username: 'deploy',
        authType: 'password',
        password: 'pw-value',
      }),
    });
    expect(saveRes.status).toBe(200);
    const saved = (await saveRes.json()) as {
      server: { id: string; alias: string };
      state: { servers: Array<{ id: string }> };
    };
    expect(saved.server.alias).toBe('edge-01');
    expect(saved.state.servers).toHaveLength(1);
    expect(mcpCtx.store.listServers().map((s) => s.alias)).toEqual(['edge-01']);

    const delRes = await fetch(`${sidecar.origin}/api/servers/delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': token,
      },
      body: JSON.stringify({ serverId: saved.server.id }),
    });
    expect(delRes.status).toBe(200);
    const deleted = (await delRes.json()) as { state: { servers: unknown[] } };
    expect(deleted.state.servers).toHaveLength(0);
  });
});
