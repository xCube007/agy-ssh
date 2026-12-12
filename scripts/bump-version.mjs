#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(rootDir, relPath), 'utf8'));
}

function writeText(relPath, content) {
  fs.writeFileSync(path.join(rootDir, relPath), content, 'utf8');
}

const bumpArg = (process.argv[2] || '').trim();
if (!bumpArg) {
  console.error('Usage: node scripts/bump-version.mjs <patch|minor|major|none|X.Y.Z>');
  process.exit(1);
}

if (bumpArg !== 'none') {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npmCmd, ['version', bumpArg, '--no-git-tag-version'], {
    cwd: rootDir,
    stdio: 'inherit',
  });
}

const pkg = readJson('package.json');
const version = pkg.version;

// Sync plugin.json
const pluginJson = readJson('plugin.json');
pluginJson.version = version;
writeText('plugin.json', `${JSON.stringify(pluginJson, null, 2)}\n`);

// Sync src/server/index.ts
const serverIndexPath = path.join(rootDir, 'src', 'server', 'index.ts');
const serverIndex = fs.readFileSync(serverIndexPath, 'utf8');
const updatedServerIndex = serverIndex.replace(
  /const SERVER_VERSION = '[^']+';/,
  `const SERVER_VERSION = '${version}';`,
);
if (updatedServerIndex === serverIndex && !serverIndex.includes(`'${version}'`)) {
  throw new Error('Failed to locate SERVER_VERSION in src/server/index.ts');
}
fs.writeFileSync(serverIndexPath, updatedServerIndex, 'utf8');

// Sync README badges
for (const readmeName of ['README.md', 'README.en.md']) {
  const readmePath = path.join(rootDir, readmeName);
  const content = fs.readFileSync(readmePath, 'utf8');
  const updated = content.replace(
    /npm%20package-v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?-22c55e/g,
    `npm%20package-v${version}-22c55e`,
  );
  fs.writeFileSync(readmePath, updated, 'utf8');
}

console.log(version);
