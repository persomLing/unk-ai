import { defineConfig } from 'vite';
import { dirname, resolve } from 'node:path';
import { copyFileSync, cpSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build as esbuild } from 'esbuild';

const mermaidRuntimeFile = 'assets/mermaid-runtime.js';
const mermaidRequire = createRequire(import.meta.resolve('beautiful-mermaid'));
const chartRuntimeFile = 'assets/echarts-runtime.js';
const chartRuntimeJs = resolve(import.meta.dirname, 'src/sidepanel/features/charts/echarts-runtime.js');
const chartRuntimeTs = chartRuntimeJs.replace(/\.js$/, '.ts');
// Keep the classic IIFEs' existing runtime strictness while tsc checks with alwaysStrict.
const classicScriptTsconfig = {
  extends: resolve(import.meta.dirname, 'tsconfig.json'),
  compilerOptions: { alwaysStrict: false },
};

function resolveScript(source) {
  const js = resolve(import.meta.dirname, source);
  const ts = js.replace(/\.js$/, '.ts');
  return !existsSync(js) && existsSync(ts) ? ts : js;
}

function bundleChartRuntime() {
  return {
    name: 'bundle-chart-runtime',
    apply: 'build',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !source.startsWith('.')) return null;
      const path = resolve(dirname(importer), source);
      if (path !== chartRuntimeJs && path !== chartRuntimeTs) return null;
      return { id: `/${chartRuntimeFile}`, external: 'absolute' };
    },
    async buildStart() {
      this.addWatchFile(resolve(import.meta.dirname, 'package-lock.json'));
      // A version-independent URL and self-contained ESM let an open side panel load its first chart after an in-place rebuild.
      const { outputFiles, metafile } = await esbuild({
        entryPoints: [resolveScript(chartRuntimeJs)],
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
        const source = resolveScript(`src/content/${name}.js`);
        const outfile = resolve(outputDir, `content/${name}.js`);
        if (source.endsWith('.ts')) {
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
        } else {
          copyFileSync(source, outfile);
        }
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
        entryPoints: [resolveScript('src/sidepanel/features/export/export-charts-bundle-entry.js')],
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

export default defineConfig({
  plugins: [bundleChartRuntime(), copyExtensionAssets()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    rollupOptions: {
      plugins: [bundleMermaidRuntime()],
      external: ['beautiful-mermaid'],
      input: {
        sidepanel: resolve(import.meta.dirname, 'src/sidepanel/index.html'),
        'sidepanel-theme-boot': resolveScript('src/sidepanel/theme-boot.js'),
        options: resolve(import.meta.dirname, 'src/options/index.html'),
        'service-worker': resolveScript('src/background/service-worker.js'),
      },
      output: {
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
