import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { z } from 'zod';
import {
  clearAuditLogAction,
  clearAuditLogSchema,
  consoleCancelAction,
  consoleCancelSchema,
  consoleExecAction,
  consoleExecSchema,
  consoleResetCwdAction,
  consoleResetCwdSchema,
  consumePanelIntentAction,
  deleteServerAction,
  deleteServerSchema,
  getAppStateAction,
  getAuditLogAction,
  getAuditLogSchema,
  getStateSchema,
  ptyCloseAction,
  ptyCloseSchema,
  ptyOpenAction,
  ptyOpenSchema,
  ptyReadAction,
  ptyReadSchema,
  ptyResizeAction,
  ptyResizeSchema,
  ptyWriteAction,
  ptyWriteSchema,
  saveServerAction,
  saveServerSchema,
  testServerAction,
  testServerSchema,
} from '../server/app-actions.js';
import { loadAppHtml } from '../server/paths.js';
import { SshManager } from '../server/ssh-manager.js';
import { DataStore } from '../server/store.js';

interface SidecarRawResponse {
  status?: number;
  contentType: string;
  body: string | Buffer;
  headers?: Record<string, string>;
}

export interface SidecarAppLike {
  page(routePath: string, handler: () => unknown): void;
  api(routePath: string, handler: (data: Record<string, unknown>) => unknown, method?: string): void;
  run(): Promise<Server>;
  close(): Promise<void>;
}

export interface SidecarServerContext {
  store: DataStore;
  sshManager: SshManager;
  port: number;
  origin: string;
  dispose: () => Promise<void>;
}

export type SidecarResponseCtor = new (
  body: string | Buffer,
  options?: { contentType?: string; status?: number; headers?: Record<string, string> },
) => unknown;

export interface CreateSidecarServerOptions {
  dataDir: string;
  appHtmlPath?: string;
  port?: number;
  token?: string;
  sidecarApp?: SidecarAppLike;
  ResponseCtor?: SidecarResponseCtor;
}

interface ApiHandlerEntry {
  schema: z.ZodTypeAny;
  run: (parsed: unknown) => Promise<unknown> | unknown;
}

function jsonErrorResponse(status: number, error: string): SidecarRawResponse {
  return {
    status,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify({ error }),
  };
}

function buildApiRoutes(
  store: DataStore,
  sshManager: SshManager,
): Map<string, ApiHandlerEntry> {
  const routes = new Map<string, ApiHandlerEntry>();

  const register = <T extends z.ZodTypeAny>(
    routePath: string,
    schema: T,
    run: (parsed: z.infer<T>) => Promise<unknown> | unknown,
  ) => {
    routes.set(routePath, {
      schema,
      run: (parsed) => run(parsed as z.infer<T>),
    });
  };

  register('/api/state', getStateSchema, (args) =>
    getAppStateAction(store, sshManager, Boolean(args.consumeIntent)),
  );
  register('/api/intent', getStateSchema, () => consumePanelIntentAction(store));
  register('/api/servers/save', saveServerSchema, (args) =>
    saveServerAction(store, sshManager, args),
  );
  register('/api/servers/delete', deleteServerSchema, (args) =>
    deleteServerAction(store, sshManager, args).result,
  );
  register('/api/servers/test', testServerSchema, (args) =>
    testServerAction(sshManager, args),
  );
  register('/api/console/exec', consoleExecSchema, async (args) =>
    (await consoleExecAction(store, sshManager, args)).result,
  );
  register('/api/console/cancel', consoleCancelSchema, (args) =>
    consoleCancelAction(sshManager, args),
  );
  register('/api/console/reset-cwd', consoleResetCwdSchema, (args) =>
    consoleResetCwdAction(sshManager, args),
  );
  register('/api/audit/list', getAuditLogSchema, (args) => getAuditLogAction(store, args));
  register('/api/audit/clear', clearAuditLogSchema, (args) => clearAuditLogAction(store, args));
  register('/api/pty/open', ptyOpenSchema, async (args) =>
    (await ptyOpenAction(store, sshManager, args)).result,
  );
  register('/api/pty/read', ptyReadSchema, (args) => ptyReadAction(sshManager, args));
  register('/api/pty/write', ptyWriteSchema, (args) => ptyWriteAction(sshManager, args));
  register('/api/pty/resize', ptyResizeSchema, (args) => ptyResizeAction(sshManager, args));
  register('/api/pty/close', ptyCloseSchema, (args) => ptyCloseAction(sshManager, args));

  return routes;
}

function formatZodIssues(err: z.ZodError): string {
  return err.issues
    .map((issue) => {
      const key = issue.path.join('.');
      return key ? `${key}: ${issue.message}` : issue.message;
    })
    .join('; ');
}

function findFallbackPreloadJs(): string {
  const candidates = [
    process.env.ANTIGRAVITY_APP_DATA_DIR
      ? path.join(
          process.env.ANTIGRAVITY_APP_DATA_DIR,
          'lib',
          'node_modules',
          'sidecar_sdk',
          'preload.js',
        )
      : '',
    path.join(
      os.homedir(),
      '.gemini',
      'antigravity',
      'lib',
      'node_modules',
      'sidecar_sdk',
      'preload.js',
    ),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      try {
        return fs.readFileSync(candidate, 'utf8');
      } catch {
        // Ignore read error and fall back to minimal stub
      }
    }
  }
  return 'window.sidecar = window.sidecar || { fetch: (u, o) => fetch(u, o) };\n';
}

function validateToken(req: IncomingMessage, url: URL, expectedToken?: string): boolean {
  if (!expectedToken) return true;
  const rawHeader = req.headers['x-sidecar-token'];
  const headerVal = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const provided = String(headerVal || url.searchParams.get('token') || '');
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

function createStandaloneSidecarApp(port: number, token?: string): SidecarAppLike {
  const pages = new Map<string, () => unknown>();
  const apis = new Map<string, Map<string, (data: Record<string, unknown>) => unknown>>();
  let server: Server | undefined;

  return {
    page(routePath, handler) {
      pages.set(routePath, handler);
    },
    api(routePath, handler, method = 'POST') {
      if (!apis.has(routePath)) {
        apis.set(routePath, new Map());
      }
      apis.get(routePath)!.set(method.toUpperCase(), handler);
    },
    run() {
      pages.set('/preload.js', () => ({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: findFallbackPreloadJs(),
      }));

      server = createServer(async (req, res) => {
        const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);

        if (req.method !== 'GET' && !validateToken(req, url, token)) {
          res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }

        if (req.method === 'GET' && pages.has(url.pathname)) {
          const content = await pages.get(url.pathname)!();
          if (content && typeof content === 'object' && 'body' in content && 'contentType' in content) {
            const raw = content as SidecarRawResponse;
            res.writeHead(raw.status ?? 200, {
              'Content-Type': raw.contentType,
              ...(raw.headers ?? {}),
            });
            res.end(raw.body);
            return;
          }
          res.writeHead(200, {
            'Content-Type': url.pathname.endsWith('.js')
              ? 'application/javascript; charset=utf-8'
              : 'text/html; charset=utf-8',
          });
          res.end(String(content ?? ''));
          return;
        }

        const methodMap = apis.get(url.pathname);
        if (methodMap) {
          const handler = req.method ? methodMap.get(req.method) : undefined;
          if (!handler) {
            res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'Method Not Allowed' }));
            return;
          }
          let body = '';
          req.on('data', (chunk) => {
            body += String(chunk);
          });
          req.on('end', async () => {
            try {
              const data: Record<string, unknown> = {};
              for (const [key, value] of url.searchParams.entries()) {
                if (key.toLowerCase() !== 'token') {
                  data[key] = value;
                }
              }
              if (body.trim()) {
                Object.assign(data, JSON.parse(body));
              }
              const result = await handler(data);
              if (result && typeof result === 'object' && 'body' in result && 'contentType' in result) {
                const raw = result as SidecarRawResponse;
                res.writeHead(raw.status ?? 200, {
                  'Content-Type': raw.contentType,
                  ...(raw.headers ?? {}),
                });
                res.end(raw.body);
                return;
              }
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify(result));
            } catch (err) {
              res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
            }
          });
          return;
        }

        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
      });

      return new Promise((resolve, reject) => {
        server!.once('error', reject);
        server!.listen(port, '127.0.0.1', () => {
          resolve(server!);
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        if (!server) {
          resolve();
          return;
        }
        server.close(() => resolve());
      });
    },
  };
}

export async function createSidecarServer(
  options: CreateSidecarServerOptions,
): Promise<SidecarServerContext> {
  const store = new DataStore(options.dataDir);
  const sshManager = new SshManager(store);

  const requestedPort =
    options.port ?? Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0);
  const token = options.token ?? process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;

  const app =
    options.sidecarApp ?? createStandaloneSidecarApp(requestedPort, token);

  app.page('/', () => {
    const html = loadAppHtml(options.appHtmlPath);
    if (options.ResponseCtor) {
      return new options.ResponseCtor(html, {
        status: 200,
        contentType: 'text/html; charset=utf-8',
      });
    }
    return {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: html,
    } satisfies SidecarRawResponse;
  });

  const routes = buildApiRoutes(store, sshManager);
  for (const [routePath, entry] of routes.entries()) {
    app.api(
      routePath,
      async (data) => {
        const parsed = entry.schema.safeParse(data ?? {});
        if (!parsed.success) {
          return jsonErrorResponse(400, formatZodIssues(parsed.error));
        }
        try {
          return await entry.run(parsed.data);
        } catch (err) {
          return jsonErrorResponse(400, err instanceof Error ? err.message : String(err));
        }
      },
      'POST',
    );
  }

  const httpServer = await app.run();
  const addr = httpServer.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : requestedPort;

  return {
    store,
    sshManager,
    port: boundPort,
    origin: `http://127.0.0.1:${boundPort}`,
    dispose: async () => {
      sshManager.disposeAll();
      await app.close();
    },
  };
}
