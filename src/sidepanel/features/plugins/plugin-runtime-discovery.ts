import type { PluginManifest, PluginModule } from '../../../types/plugin-sdk.ts';
import { isValidRelativeManualPath } from '../../core/manual-preview.ts';
import type { PluginEntry } from './plugin-discovery.ts';
import { discoverPlugins } from './plugin-discovery.ts';
import { compareSemver } from './plugin-package.ts';
import type { RuntimeInstalledIndex } from './plugin-runtime-directory.ts';

type RuntimeApi = Pick<typeof chrome.runtime, 'getURL'>;

export interface LoadRuntimePluginsOptions {
  runtime?: RuntimeApi;
  fetchImpl?: typeof fetch;
  importModule?: (url: string) => Promise<PluginModule>;
  hostVersion?: string;
}

const SEMVER_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

async function defaultImportModule(url: string): Promise<PluginModule> {
  return import(/* @vite-ignore */ url) as Promise<PluginModule>;
}

export async function loadRuntimePluginEntries({
  runtime = globalThis.chrome?.runtime,
  fetchImpl = fetch,
  importModule = defaultImportModule,
  hostVersion,
}: LoadRuntimePluginsOptions = {}): Promise<PluginEntry[]> {
  if (!runtime?.getURL) return [];
  let indexRaw: unknown;
  try {
    const response = await fetchImpl(runtime.getURL('plugins/installed.json'), {
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return [];
    indexRaw = await response.json();
  } catch {
    return [];
  }

  if (!indexRaw || typeof indexRaw !== 'object') return [];
  const index = indexRaw as Partial<RuntimeInstalledIndex>;
  if (index.version !== 1 || !Array.isArray(index.plugins)) return [];

  const candidates: Array<PluginEntry & { directory: string }> = [];
  for (const record of index.plugins) {
    if (!record || typeof record !== 'object') continue;
    const { id, manifest, entry, manual, minHostVersion } = record;
    if (typeof id !== 'string' || entry !== 'plugin.js' || !manifest) continue;
    if (minHostVersion && SEMVER_PATTERN.test(minHostVersion) && hostVersion && SEMVER_PATTERN.test(hostVersion)) {
      if (compareSemver(hostVersion, minHostVersion) < 0) continue;
    }
    const moduleUrl = runtime.getURL(`plugins/${id}/${entry}`);
    const manualPath = manual ?? manifest.manual;
    const validManual = manualPath && isValidRelativeManualPath(manualPath) ? manualPath : undefined;
    candidates.push({
      directory: id,
      origin: 'runtime',
      manifest: manifest as PluginManifest,
      load: () => importModule(moduleUrl),
      ...(validManual
        ? {
            manual: {
              relativePath: `plugins/${id}/${validManual}`,
              async load() {
                const res = await fetchImpl(runtime.getURL(`plugins/${id}/${validManual}`), {
                  cache: 'no-store',
                  signal: AbortSignal.timeout(5000),
                });
                if (!res.ok) throw new Error(`未能读取操作手册（HTTP ${res.status}）。`);
                return res.text();
              },
            },
          }
        : {}),
    });
  }

  return discoverPlugins(candidates);
}

/** Merge bundled (`src/plugins/`) and runtime (`plugins/`) entries, preferring bundled entries on ID/command collision. */
export function mergePluginEntries(
  bundled: readonly PluginEntry[],
  runtime: readonly PluginEntry[],
): PluginEntry[] {
  const candidates: Array<PluginEntry & { directory: string }> = [
    ...bundled.map(entry => ({ ...entry, origin: entry.origin ?? ('bundled' as const), directory: entry.manifest.id })),
    ...runtime.map(entry => ({ ...entry, origin: entry.origin ?? ('runtime' as const), directory: entry.manifest.id })),
  ];
  return discoverPlugins(candidates);
}
