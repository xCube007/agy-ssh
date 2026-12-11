import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const RUNTIME_ROOT_PACKAGES = ['ssh2'];

function parseDestDir(argv) {
  const destIdx = argv.indexOf('--dest');
  if (destIdx !== -1 && argv[destIdx + 1]) {
    return path.resolve(argv[destIdx + 1]);
  }
  const destEq = argv.find((a) => a.startsWith('--dest='));
  if (destEq) {
    return path.resolve(destEq.slice('--dest='.length));
  }
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-ssh');
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function assertBuildArtifactsExist() {
  const required = [
    path.join(rootDir, 'dist', 'server', 'index.js'),
    path.join(rootDir, 'dist', 'hooks', 'safety-guard.js'),
    path.join(rootDir, 'dist', 'ui', 'app.html'),
  ];
  const missing = required.filter((p) => !fs.existsSync(p));
  if (missing.length > 0) {
    throw new Error(
      `Missing build artifacts:\n${missing.map((m) => `  - ${m}`).join('\n')}\nRun "npm run build" before "npm run install:plugin".`,
    );
  }
}

function resolvePackageDir(pkgName, searchFromDirs) {
  for (const base of searchFromDirs) {
    const candidate = path.join(base, 'node_modules', ...pkgName.split('/'));
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
  }
  return null;
}

function collectRuntimePackages(rootPkgNames) {
  const visited = new Map(); // pkgName -> source dir
  const queue = [...rootPkgNames];

  while (queue.length > 0) {
    const pkgName = queue.shift();
    if (!pkgName || visited.has(pkgName)) continue;

    const pkgDir = resolvePackageDir(pkgName, [rootDir]);
    if (!pkgDir) continue;
    visited.set(pkgName, pkgDir);

    const pkgJson = readJson(path.join(pkgDir, 'package.json'));
    const depNames = [
      ...Object.keys(pkgJson.dependencies ?? {}),
      ...Object.keys(pkgJson.optionalDependencies ?? {}),
    ];
    for (const dep of depNames) {
      if (!visited.has(dep)) {
        queue.push(dep);
      }
    }
  }

  return visited;
}

function copyDirClean(src, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true, force: true });
}

function main() {
  assertBuildArtifactsExist();

  const destDir = parseDestDir(process.argv.slice(2));
  fs.mkdirSync(destDir, { recursive: true });

  // Copy top-level plugin manifest & config files
  const rootFiles = ['plugin.json', 'mcp_config.json', 'hooks.json', 'README.md'];
  for (const file of rootFiles) {
    const src = path.join(rootDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(destDir, file));
    }
  }

  // Write minimal ESM package.json so Node runs dist/server/index.js & dist/hooks/safety-guard.js as ESM
  const sourcePkg = readJson(path.join(rootDir, 'package.json'));
  const runtimePkg = {
    name: sourcePkg.name,
    version: sourcePkg.version,
    private: true,
    type: 'module',
  };
  fs.writeFileSync(
    path.join(destDir, 'package.json'),
    `${JSON.stringify(runtimePkg, null, 2)}\n`,
    'utf8',
  );

  // Copy plugin directories and built dist/
  const dirsToCopy = ['rules', 'skills', 'assets', 'dist'];
  for (const dir of dirsToCopy) {
    const src = path.join(rootDir, dir);
    if (fs.existsSync(src)) {
      copyDirClean(src, path.join(destDir, dir));
    }
  }

  // Copy only runtime node_modules needed by dist/server/index.js (ssh2 dependency closure)
  const destNodeModules = path.join(destDir, 'node_modules');
  fs.rmSync(destNodeModules, { recursive: true, force: true });
  fs.mkdirSync(destNodeModules, { recursive: true });

  const runtimePackages = collectRuntimePackages(RUNTIME_ROOT_PACKAGES);
  if (!runtimePackages.has('ssh2')) {
    throw new Error(
      'Could not find "ssh2" in local node_modules. Run "npm install" first.',
    );
  }

  for (const [pkgName, srcPkgDir] of runtimePackages.entries()) {
    const targetPkgDir = path.join(destNodeModules, ...pkgName.split('/'));
    fs.mkdirSync(path.dirname(targetPkgDir), { recursive: true });
    fs.cpSync(srcPkgDir, targetPkgDir, { recursive: true, force: true });
  }

  const appHtmlSize = fs.statSync(path.join(destDir, 'dist', 'ui', 'app.html')).size;
  const serverSize = fs.statSync(path.join(destDir, 'dist', 'server', 'index.js')).size;
  const hookSize = fs.statSync(path.join(destDir, 'dist', 'hooks', 'safety-guard.js')).size;

  console.log(`[install-plugin] Installed agy-ssh -> ${destDir}`);
  console.log(
    `[install-plugin] Bundles: server=${(serverSize / 1024).toFixed(1)} KB, hook=${(hookSize / 1024).toFixed(1)} KB, ui=${(appHtmlSize / 1024).toFixed(1)} KB`,
  );
  console.log(
    `[install-plugin] Runtime packages (${runtimePackages.size}): ${[...runtimePackages.keys()].sort().join(', ')}`,
  );
  console.log(
    '[install-plugin] Next: Refresh MCP server "agy-ssh_ssh" in Antigravity (or call RefreshMcpServers) to activate changes.',
  );
}

try {
  main();
} catch (err) {
  console.error('[install-plugin] Installation failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
