import { defineConfig } from 'vite';
import { readFileSync, realpathSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import preact from '@preact/preset-vite';

// Vite 7 and esbuild disagree on Windows junction paths; remove when Vite handles linked working directories.
process.chdir(realpathSync.native(process.cwd()));

const buildId = randomBytes(6).toString('hex');
const commitSuffix = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim().slice(-7);

function shellAssets(bundle) {
  const shell = new Set([
    'index.html',
    'avi.png',
    'manifest.webmanifest',
    'icons/icon-192.png',
    'icons/icon-512.png',
    'icons/maskable-512.png',
    'icons/apple-touch-icon.png',
  ]);
  const chunks = Object.values(bundle).filter((asset) => asset.type === 'chunk');

  function includeChunk(chunk) {
    if (shell.has(chunk.fileName)) return;
    shell.add(chunk.fileName);
    for (const dependency of chunk.imports) includeChunk(bundle[dependency]);
  }

  // 2026-12-26: Local screens must open offline even when lazy. Optional library imports stay on demand.
  for (const chunk of chunks) {
    const hasScreen = chunk.moduleIds.some((id) => id.includes('/src/components/') && !id.includes('/node_modules/'));
    if (chunk.isEntry || hasScreen) includeChunk(chunk);
  }
  for (const name of Object.keys(bundle)) {
    if (name.endsWith('.css') || name.endsWith('.woff2')) shell.add(name);
  }
  const optional = chunks.map((chunk) => chunk.fileName).filter((name) => !shell.has(name));
  const entry = chunks.find((chunk) => chunk.isEntry);
  const entryFiles = [entry.fileName, ...entry.viteMetadata.importedCss];
  return { shell: [...shell], optional, entryFiles };
}

export default defineConfig({
  base: './',
  define: { 'import.meta.env.VITE_WORKSPACE_COMMIT': JSON.stringify(commitSuffix) },
  plugins: [
    preact(),
    {
      name: 'pwa-shell',
      apply: 'build',
      enforce: 'post',
      generateBundle(_options, bundle) {
        const { shell, optional, entryFiles } = shellAssets(bundle);
        const template = readFileSync(new URL('./src/service-worker.js', import.meta.url), 'utf8');
        const source = template
          .replace('__PRECACHE_ASSETS__', JSON.stringify(shell))
          .replace('__OPTIONAL_CHUNKS__', JSON.stringify(optional))
          .replace('__ENTRY_FILES__', JSON.stringify(entryFiles))
          .replace('__BUILD_ID__', JSON.stringify(buildId));
        this.emitFile({ type: 'asset', fileName: 'sw.js', source });
      },
    },
    {
      name: 'development-csp',
      apply: 'serve',
      transformIndexHtml: (html) => html.replace("style-src 'self';", "style-src 'self' 'unsafe-inline';"),
    },
  ],
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
