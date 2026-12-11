#!/usr/bin/env node
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const RUNTIME_ROOT_PACKAGES = ['ssh2'];

function defaultDestDir() {
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-ssh');
}

function printHelp() {
  console.log(`agy-ssh — Antigravity SSH Manager Plugin Installer

Usage:
  npx agy-ssh [install] [--dest <dir>]   Install or update the plugin (default)
  npx agy-ssh uninstall [--dest <dir>]   Remove the installed plugin directory
  npx agy-ssh --help | -h                Show this help message

Options:
  --dest <dir>   Target plugin directory (default: ${defaultDestDir()})

Notes:
  User server configurations and encrypted credentials stored in Antigravity's
  PLUGIN_DATA directory are preserved on both update and uninstall.`);
}

function parseCliArgs(argv) {
  let command = 'install';
  let commandExplicit = false;
  let destDir = defaultDestDir();
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--dest') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing directory path after --dest.');
      }
      destDir = path.resolve(next);
      i++;
      continue;
    }
    if (arg.startsWith('--dest=')) {
      const value = arg.slice('--dest='.length).trim();
      if (!value) {
        throw new Error('Missing directory path after --dest=.');
      }
      destDir = path.resolve(value);
      continue;
    }
    if (!arg.startsWith('-') && !commandExplicit) {
      if (arg === 'install' || arg === 'uninstall') {
        command = arg;
        commandExplicit = true;
        continue;
      }
      if (arg === 'help') {
        help = true;
        commandExplicit = true;
        continue;
      }
      throw new Error(
        `Unknown command "${arg}". Run "npx agy-ssh --help" for usage.`,
      );
    }
    throw new Error(
      `Unknown argument "${arg}". Run "npx agy-ssh --help" for usage.`,
    );
  }

  return { command, destDir, help };
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function assertBuildArtifactsExist() {
  const required = [
    path.join(rootDir, 'dist', 'server', 'index.js'),
    path.join(rootDir, 'dist', 'sidecar', 'index.js'),
    path.join(rootDir, 'dist', 'hooks', 'safety-guard.js'),
    path.join(rootDir, 'dist', 'ui', 'app.html'),
    path.join(rootDir, 'sidecars', 'ssh-manager', 'sidecar.json'),
    path.join(rootDir, 'sidecars', 'ssh-manager', 'main.mjs'),
  ];
  const missing = required.filter((p) => !fs.existsSync(p));
  if (missing.length > 0) {
    throw new Error(
      `Missing build artifacts:\n${missing.map((m) => `  - ${m}`).join('\n')}\nRun "npm run build" before installing.`,
    );
  }
}

function resolvePackageDir(pkgName, searchFromDirs) {
  const pkgSegments = pkgName.split('/');

  // 1. Walk up ancestor directories from each starting directory checking node_modules/<pkgName>/package.json
  const checkedDirs = new Set();
  for (const startDir of searchFromDirs) {
    if (!startDir) continue;
    let current = path.resolve(startDir);
    while (true) {
      if (!checkedDirs.has(current)) {
        checkedDirs.add(current);
        const candidate = path.join(current, 'node_modules', ...pkgSegments);
        if (fs.existsSync(path.join(candidate, 'package.json'))) {
          return candidate;
        }
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  // 2. Fallback to Node module resolution via createRequire from each starting directory
  for (const startDir of searchFromDirs) {
    if (!startDir) continue;
    try {
      const req = createRequire(path.join(path.resolve(startDir), 'package.json'));
      const resolvedPkgJson = req.resolve(`${pkgName}/package.json`);
      return path.dirname(resolvedPkgJson);
    } catch {
      // Optional or not resolvable from this root; continue trying others.
    }
  }

  return null;
}

function collectRuntimePackages(rootPkgNames) {
  const visited = new Map(); // pkgName -> source dir
  const queue = rootPkgNames.map((pkgName) => ({ pkgName, fromDir: rootDir }));

  while (queue.length > 0) {
    const item = queue.shift();
    if (!item || !item.pkgName || visited.has(item.pkgName)) continue;

    const searchRoots =
      item.fromDir && item.fromDir !== rootDir
        ? [item.fromDir, rootDir]
        : [rootDir];
    const pkgDir = resolvePackageDir(item.pkgName, searchRoots);
    if (!pkgDir) continue;

    visited.set(item.pkgName, pkgDir);

    const pkgJson = readJson(path.join(pkgDir, 'package.json'));
    const depNames = [
      ...Object.keys(pkgJson.dependencies ?? {}),
      ...Object.keys(pkgJson.optionalDependencies ?? {}),
    ];
    for (const dep of depNames) {
      if (!visited.has(dep)) {
        queue.push({ pkgName: dep, fromDir: pkgDir });
      }
    }
  }

  return visited;
}

function copyDirClean(src, dest) {
  try {
    fs.rmSync(dest, { recursive: true, force: true });
  } catch (err) {
    // On Windows, a running Antigravity sidecar holds its working directory handle (EPERM/EBUSY).
    // Fall back to overwriting files in place so upgrades succeed without closing Antigravity first.
    const code = err && typeof err === 'object' ? err.code : undefined;
    if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
      throw err;
    }
  }
  fs.cpSync(src, dest, { recursive: true, force: true });
}

function runInstall(destDir) {
  assertBuildArtifactsExist();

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
  const dirsToCopy = ['rules', 'skills', 'sidecars', 'assets', 'dist'];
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
      'Could not resolve runtime dependency "ssh2" in node_modules. Run "npm install" first.',
    );
  }

  for (const [pkgName, srcPkgDir] of runtimePackages.entries()) {
    const targetPkgDir = path.join(destNodeModules, ...pkgName.split('/'));
    fs.mkdirSync(path.dirname(targetPkgDir), { recursive: true });
    fs.cpSync(srcPkgDir, targetPkgDir, { recursive: true, force: true });
  }

  const appHtmlSize = fs.statSync(path.join(destDir, 'dist', 'ui', 'app.html')).size;
  const serverSize = fs.statSync(path.join(destDir, 'dist', 'server', 'index.js')).size;
  const sidecarSize = fs.statSync(path.join(destDir, 'dist', 'sidecar', 'index.js')).size;
  const hookSize = fs.statSync(path.join(destDir, 'dist', 'hooks', 'safety-guard.js')).size;

  console.log(`[agy-ssh] Installed plugin -> ${destDir}`);
  console.log(
    `[agy-ssh] Bundles: server=${(serverSize / 1024).toFixed(1)} KB, sidecar=${(sidecarSize / 1024).toFixed(1)} KB, hook=${(hookSize / 1024).toFixed(1)} KB, ui=${(appHtmlSize / 1024).toFixed(1)} KB`,
  );
  console.log(
    `[agy-ssh] Runtime packages (${runtimePackages.size}): ${[...runtimePackages.keys()].sort().join(', ')}`,
  );
  console.log(
    '[agy-ssh] Next: Refresh MCP server "agy-ssh_ssh" in Antigravity (or reopen Antigravity) to activate.',
  );
}

function runUninstall(destDir) {
  if (!fs.existsSync(destDir)) {
    console.log(`[agy-ssh] Plugin directory not found (already uninstalled): ${destDir}`);
    console.log(
      '[agy-ssh] Note: User data in Antigravity PLUGIN_DATA (servers.json, secrets.enc.json, audit.json) was left untouched.',
    );
    return;
  }

  fs.rmSync(destDir, { recursive: true, force: true });
  console.log(`[agy-ssh] Uninstalled plugin directory -> ${destDir}`);
  console.log(
    '[agy-ssh] Note: User server configs and encrypted credentials in Antigravity PLUGIN_DATA were NOT deleted.',
  );
}

function main() {
  const { command, destDir, help } = parseCliArgs(process.argv.slice(2));
  if (help) {
    printHelp();
    return;
  }
  if (command === 'uninstall') {
    runUninstall(destDir);
    return;
  }
  runInstall(destDir);
}

try {
  main();
} catch (err) {
  console.error('[agy-ssh] Error:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
