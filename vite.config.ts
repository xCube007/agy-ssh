import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, 'dist/ui');

function renameIndexToAppHtml(): Plugin {
  return {
    name: 'rename-index-to-app-html',
    closeBundle() {
      const indexHtml = path.join(outDir, 'index.html');
      const appHtml = path.join(outDir, 'app.html');
      if (fs.existsSync(indexHtml)) {
        if (fs.existsSync(appHtml)) {
          fs.unlinkSync(appHtml);
        }
        fs.renameSync(indexHtml, appHtml);
      }
    },
  };
}

export default defineConfig({
  root: path.resolve(__dirname, 'src/ui'),
  plugins: [
    react(),
    viteSingleFile({
      removeViteModuleLoader: true,
    }),
    renameIndexToAppHtml(),
  ],
  build: {
    outDir,
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    sourcemap: false,
    rollupOptions: {
      input: path.resolve(__dirname, 'src/ui/index.html'),
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
