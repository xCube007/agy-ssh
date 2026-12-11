import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function resolveDataDir(argv: string[] = process.argv.slice(2)): string {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--data-dir' || arg === '--data_dir') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        return path.resolve(next);
      }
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

  const appDataDir = process.env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (appDataDir) {
    return path.resolve(appDataDir, 'plugin_data', 'agy-ssh');
  }

  const defaultPluginDataDir = path.join(
    os.homedir(),
    '.gemini',
    'antigravity',
    'plugin_data',
    'agy-ssh',
  );
  if (fs.existsSync(defaultPluginDataDir)) {
    return defaultPluginDataDir;
  }

  return path.join(os.homedir(), '.agy-ssh');
}

export function resolveAppHtmlPath(overridePath?: string): string {
  if (overridePath?.trim()) {
    return path.resolve(overridePath.trim());
  }
  const fromEnv = process.env.AGY_SSH_APP_HTML?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  const candidates = [
    path.resolve(__dirname, '../ui/app.html'),
    path.resolve(__dirname, '../../dist/ui/app.html'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

export function loadAppHtml(overridePath?: string): string {
  const htmlPath = resolveAppHtmlPath(overridePath);
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>SSH Manager</title>
  <style>
    body { font-family: system-ui, sans-serif; padding: 24px; color: #333; }
    code { background: #f3f4f6; padding: 2px 6px; border-radius: 4px; }
  </style>
</head>
<body>
  <h2>SSH Manager UI Not Built Yet</h2>
  <p>Single-file UI bundle not found at: <code>${htmlPath.replace(/</g, '&lt;')}</code></p>
  <p>Run <code>npm run build:ui</code> in the plugin directory and reopen the panel.</p>
</body>
</html>`;
}
