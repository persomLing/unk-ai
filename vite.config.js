import { defineConfig } from 'vite';
import { dirname, resolve } from 'node:path';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build as esbuild } from 'esbuild';

const mermaidRuntimeFile = 'assets/mermaid-runtime.js';
const mermaidRequire = createRequire(import.meta.resolve('beautiful-mermaid'));
const chartRuntimeFile = 'assets/echarts-runtime.js';
const chartRuntimeSource = resolve(import.meta.dirname, 'src/sidepanel/features/charts/echarts-runtime.ts');
// Keep the classic IIFEs' existing runtime strictness while tsc checks with alwaysStrict.
const classicScriptTsconfig = {
  extends: resolve(import.meta.dirname, 'tsconfig.json'),
  compilerOptions: { alwaysStrict: false },
};

function bundleChartRuntime() {
  return {
    name: 'bundle-chart-runtime',
    apply: 'build',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !source.startsWith('.')) return null;
      const path = resolve(dirname(importer), source);
      if (path !== chartRuntimeSource) return null;
      return { id: `/${chartRuntimeFile}`, external: 'absolute' };
    },
    async buildStart() {
      this.addWatchFile(resolve(import.meta.dirname, 'package-lock.json'));
      // A version-independent URL and self-contained ESM let an open side panel load its first chart after an in-place rebuild.
      const { outputFiles, metafile } = await esbuild({
        entryPoints: [chartRuntimeSource],
        bundle: true,
        format: 'esm',
        platform: 'browser',
        target: ['chrome120'],
        minify: true,
        legalComments: 'eof',
        metafile: true,
        write: false,
      });
      for (const file of Object.keys(metafile.inputs)) {
        if (!file.startsWith('node_modules/')) this.addWatchFile(resolve(file));
      }
      this.emitFile({ type: 'asset', fileName: chartRuntimeFile, source: outputFiles[0].contents });
    },
  };
}

function bundleMermaidRuntime() {
  return {
    name: 'bundle-mermaid-runtime',
    async buildStart() {
      this.addWatchFile(resolve(import.meta.dirname, 'package-lock.json'));
      // The ELK layout engine is already bundled. Keep it out of Rollup's main graph.
      const { outputFiles } = await esbuild({
        stdin: {
          contents: "export { renderMermaidSVG } from 'beautiful-mermaid';",
          resolveDir: import.meta.dirname,
          sourcefile: 'mermaid-runtime.js',
        },
        bundle: true,
        format: 'esm',
        platform: 'browser',
        target: ['chrome120'],
        minify: true,
        legalComments: 'eof',
        banner: { js: '/*! ELK: Copyright (c) 2017, 2021 Kiel University and others. SPDX-License-Identifier: EPL-2.0. See third-party/elkjs.LICENSE. */' },
        write: false,
      });
      this.emitFile({ type: 'asset', fileName: mermaidRuntimeFile, source: outputFiles[0].contents });
    },
  };
}

function copyExtensionAssets() {
  let outputDir;
  return {
    name: 'copy-extension-assets',
    configResolved(config) {
      outputDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const files = [
        ['manifest.json', 'manifest.json'],
        ['src/content/aria-snapshot-bundle.js', 'content/aria-snapshot-bundle.js'],
        ['_locales/zh_CN/messages.json', '_locales/zh_CN/messages.json'],
        ['node_modules/mp4box/LICENSE', 'third-party/mp4box.LICENSE'],
        ['node_modules/fflate/LICENSE', 'third-party/fflate.LICENSE'],
        ['node_modules/katex/LICENSE', 'third-party/katex.LICENSE'],
        ['node_modules/echarts/LICENSE', 'third-party/echarts.LICENSE'],
        ['node_modules/echarts/NOTICE', 'third-party/echarts.NOTICE'],
        ['node_modules/beautiful-mermaid/LICENSE', 'third-party/beautiful-mermaid.LICENSE'],
        [mermaidRequire.resolve('elkjs/LICENSE.md'), 'third-party/elkjs.LICENSE'],
        [resolve(dirname(mermaidRequire.resolve('entities')), '../../LICENSE'), 'third-party/mermaid-entities.LICENSE'],
      ];
      for (const size of [16, 32, 48, 128]) {
        files.push([`icons/icon-${size}.png`, `icons/icon-${size}.png`]);
      }
      for (const [source, destination] of files) {
        mkdirSync(resolve(outputDir, destination, '..'), { recursive: true });
        copyFileSync(resolve(import.meta.dirname, source), resolve(outputDir, destination));
      }
      for (const name of ['extractor', 'agent-scanner', 'content', 'page-selection', 'figure-picker']) {
        const source = resolve(import.meta.dirname, `src/content/${name}.ts`);
        const outfile = resolve(outputDir, `content/${name}.js`);
        await esbuild({
          entryPoints: [source],
          outfile,
          bundle: true,
          format: 'iife',
          platform: 'browser',
          target: ['chrome120'],
          sourcemap: false,
          tsconfigRaw: classicScriptTsconfig,
        });
      }
      for (const directory of ['cmaps', 'standard_fonts']) {
        cpSync(
          resolve(import.meta.dirname, 'node_modules/pdfjs-dist', directory),
          resolve(outputDir, 'pdfjs', directory),
          { recursive: true },
        );
      }
      mkdirSync(resolve(outputDir, 'pdfjs'), { recursive: true });
      copyFileSync(
        resolve(import.meta.dirname, 'node_modules/pdfjs-dist/LICENSE'),
        resolve(outputDir, 'pdfjs/LICENSE'),
      );
      mkdirSync(resolve(outputDir, 'assets'), { recursive: true });
      await esbuild({
        entryPoints: [resolve(import.meta.dirname, 'src/sidepanel/features/export/export-charts-bundle-entry.ts')],
        outfile: resolve(outputDir, 'assets/export-charts-runtime.js'),
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: ['chrome120'],
        minify: true,
        legalComments: 'none',
        tsconfigRaw: classicScriptTsconfig,
      });
    },
  };
}

function pluginBuildScope() {
  let isPublic = false;
  let outputDir = resolve(import.meta.dirname, 'dist');
  return {
    name: 'plugin-build-scope',
    enforce: 'pre',
    config(config, { mode }) {
      isPublic = mode === 'public';
      if (!config.build?.outDir) return { build: { outDir: 'dist' } };
    },
    configResolved(config) {
      outputDir = resolve(config.root, config.build.outDir);
    },
    buildStart() {
      if (!existsSync(outputDir)) return;
      for (const entry of readdirSync(outputDir)) {
        if (!isPublic && entry === 'plugins') continue;
        rmSync(resolve(outputDir, entry), { recursive: true, force: true });
      }
    },
    load(id) {
      if (!isPublic) return null;
      const normalized = id.split('?')[0].replaceAll('\\', '/');
      if (normalized.endsWith('/src/sidepanel/features/plugins/plugin-vite-discovery.ts')) {
        return 'export const pluginEntries = [];\n';
      }
      return null;
    },
    generateBundle(_options, bundle) {
      if (isPublic) {
        for (const file of Object.values(bundle)) {
          if (file.type !== 'chunk') continue;
          for (const id of Object.keys(file.modules)) {
            const path = id.replaceAll('\\', '/');
            if (/\/src\/plugins\//.test(path)) {
              this.error('Public build includes a local plugin module: ' + id);
            }
          }
        }
      }
      this.emitFile({
        type: 'asset',
        fileName: 'assets/build-scope.json',
        source: JSON.stringify({
          version: 1,
          scope: isPublic ? 'public' : 'local',
          includesLocalPlugins: !isPublic,
        }),
      });
    },
  };
}

export default defineConfig({
  plugins: [pluginBuildScope(), bundleChartRuntime(), copyExtensionAssets()],
  build: {
    emptyOutDir: false,
    target: 'chrome120',
    rollupOptions: {
      plugins: [bundleMermaidRuntime()],
      external: ['beautiful-mermaid'],
      input: {
        sidepanel: resolve(import.meta.dirname, 'src/sidepanel/index.html'),
        'sidepanel-theme-boot': resolve(import.meta.dirname, 'src/sidepanel/theme-boot.ts'),
        options: resolve(import.meta.dirname, 'src/options/index.html'),
        'service-worker': resolve(import.meta.dirname, 'src/background/service-worker.ts'),
      },
      output: {
        // Explicit synchronous feature boundaries. Do not recursively pull shared
        // dependencies into UI chunks: the service worker and options share core modules.
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          const path = id.replaceAll('\\', '/');
          if (path.includes('/src/sidepanel/features/agent/')) return 'agent-capability';
          if (path.endsWith('/src/sidepanel/features/fund-mode/fund-mode-ui.ts')) return 'fund-workbench';
          if (path.endsWith('/src/sidepanel/features/history/history-sidebar.ts')
            || path.endsWith('/src/sidepanel/features/messages/turn-navigator.ts')) return 'history-workbench';
          if (path.endsWith('/src/sidepanel/features/video-notes/video-illustration.ts')) return 'video-illustration';
          if (path.endsWith('/src/app/conversation-service.ts')
            || path.endsWith('/src/sidepanel/composition/application-root.ts')) return 'conversation-orchestration';
          if (path.endsWith('/src/sidepanel/features/composer/reading-companion.ts')
            || path.endsWith('/src/sidepanel/features/composer/reading-companion-art.ts')) return 'reading-companion';
        },
        paths: { 'beautiful-mermaid': '/' + mermaidRuntimeFile },
        entryFileNames: (chunk) =>
          chunk.name === 'service-worker'
            ? 'service-worker.js'
            : chunk.name === 'sidepanel-theme-boot'
              ? 'src/sidepanel/theme-boot.js'
              : 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
