import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function parseTarget(argv) {
  const arg = argv.find((a) => a.startsWith('--target='));
  if (!arg) return 'all';
  const value = arg.slice('--target='.length).trim().toLowerCase();
  if (value === 'server' || value === 'sidecar' || value === 'hooks' || value === 'all') {
    return value;
  }
  throw new Error(`Invalid --target value "${value}". Expected server | sidecar | hooks | all.`);
}

async function buildServer() {
  const entry = path.join(rootDir, 'src', 'server', 'index.ts');
  const outfile = path.join(rootDir, 'dist', 'server', 'index.js');
  if (!fs.existsSync(entry)) {
    throw new Error(`Server entrypoint not found: ${entry}`);
  }
  fs.mkdirSync(path.dirname(outfile), { recursive: true });

  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    sourcemap: false,
    minify: false,
    // Keep ssh2 and optional native modules external so Node loads ssh2 cleanly on Windows/macOS/Linux.
    external: ['ssh2', 'cpu-features', '*.node'],
    banner: {
      js: [
        "import { createRequire as __agyCreateRequire } from 'node:module';",
        'const require = __agyCreateRequire(import.meta.url);',
      ].join('\n'),
    },
    logLevel: 'info',
  });
}

async function buildSidecar() {
  const entry = path.join(rootDir, 'src', 'sidecar', 'index.ts');
  const outfile = path.join(rootDir, 'dist', 'sidecar', 'index.js');
  if (!fs.existsSync(entry)) {
    throw new Error(`Sidecar entrypoint not found: ${entry}`);
  }
  fs.mkdirSync(path.dirname(outfile), { recursive: true });

  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    sourcemap: false,
    minify: false,
    external: ['ssh2', 'cpu-features', '*.node', 'sidecar_sdk'],
    banner: {
      js: [
        "import { createRequire as __agyCreateRequire } from 'node:module';",
        'const require = __agyCreateRequire(import.meta.url);',
      ].join('\n'),
    },
    logLevel: 'info',
  });
}

async function buildHooks() {
  const entry = path.join(rootDir, 'src', 'hooks', 'safety-guard.ts');
  const outfile = path.join(rootDir, 'dist', 'hooks', 'safety-guard.js');
  if (!fs.existsSync(entry)) {
    throw new Error(`Hook entrypoint not found: ${entry}`);
  }
  fs.mkdirSync(path.dirname(outfile), { recursive: true });

  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    sourcemap: false,
    minify: false,
    // Zero external dependencies so PreToolUse hook startup is instant.
    external: [],
    logLevel: 'info',
  });
}

async function main() {
  const target = parseTarget(process.argv.slice(2));
  if (target === 'server' || target === 'all') {
    await buildServer();
  }
  if (target === 'sidecar' || target === 'all') {
    await buildSidecar();
  }
  if (target === 'hooks' || target === 'all') {
    await buildHooks();
  }
}

main().catch((err) => {
  console.error('[build-server] Build failed:', err);
  process.exitCode = 1;
});
