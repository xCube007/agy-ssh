import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveDataDir } from '../server/paths.js';
import {
  createSidecarServer,
  type SidecarAppLike,
  type SidecarResponseCtor,
} from './server.js';

const __filename = fileURLToPath(import.meta.url);

interface LoadedSidecarSdk {
  sidecarApp: SidecarAppLike;
  ResponseCtor: SidecarResponseCtor;
}

async function loadOfficialSidecarSdk(): Promise<LoadedSidecarSdk | undefined> {
  const hasOfficialEnv = Boolean(
    process.env.ANTIGRAVITY_LS_ADDRESS &&
      process.env.ANTIGRAVITY_CSRF_TOKEN &&
      process.env.ANTIGRAVITY_SIDECAR_WEB_PORT,
  );
  if (!hasOfficialEnv) {
    return undefined;
  }

  try {
    const modName = 'sidecar_sdk';
    const sdk = (await import(modName)) as {
      SidecarApp: new () => SidecarAppLike;
      Response: SidecarResponseCtor;
    };
    return { sidecarApp: new sdk.SidecarApp(), ResponseCtor: sdk.Response };
  } catch {
    const candidates = [
      process.env.ANTIGRAVITY_APP_DATA_DIR
        ? path.join(process.env.ANTIGRAVITY_APP_DATA_DIR, 'lib', 'node_modules', 'sidecar_sdk', 'index.mjs')
        : '',
      path.join(os.homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'index.mjs'),
    ].filter(Boolean);

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        const sdk = (await import(pathToFileURL(candidate).href)) as {
          SidecarApp: new () => SidecarAppLike;
          Response: SidecarResponseCtor;
        };
        return { sidecarApp: new sdk.SidecarApp(), ResponseCtor: sdk.Response };
      }
    }
    return undefined;
  }
}

export async function startSidecarMain(): Promise<void> {
  const dataDir = resolveDataDir();
  const loaded = await loadOfficialSidecarSdk();
  const ctx = await createSidecarServer({
    dataDir,
    sidecarApp: loaded?.sidecarApp,
    ResponseCtor: loaded?.ResponseCtor,
  });

  let shuttingDown = false;
  const shutdown = async (exitAfter: boolean) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await ctx.dispose();
    } finally {
      if (exitAfter) {
        process.exit(0);
      }
    }
  };

  process.on('SIGINT', () => {
    void shutdown(true);
  });
  process.on('SIGTERM', () => {
    void shutdown(true);
  });
  process.on('exit', () => {
    ctx.sshManager.disposeAll();
  });

  if (!loaded) {
    console.log(`[agy-ssh-sidecar] Listening on ${ctx.origin} (dataDir=${dataDir})`);
  }
}

const isEntryPoint = (() => {
  try {
    if (!process.argv[1]) return false;
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  } catch {
    return false;
  }
})();

if (isEntryPoint) {
  startSidecarMain().catch((err) => {
    console.error('[agy-ssh-sidecar] Fatal error:', err);
    process.exit(1);
  });
}
