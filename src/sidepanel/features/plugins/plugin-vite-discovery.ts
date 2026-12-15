import type { PluginManifest, PluginModule } from '../../../types/plugin-sdk.ts';
import { isValidRelativeManualPath } from '../../core/manual-preview.ts';
import { discoverPlugins } from './plugin-discovery.ts';
import type { PluginManualEntry } from './plugin-discovery.ts';

const manifests = import.meta.glob<PluginManifest>('../../../plugins/*/manifest.ts', { eager: true, import: 'default' });
const loaders = import.meta.glob<PluginModule>('../../../plugins/*/plugin.ts');
const manuals = import.meta.glob<string>('../../../plugins/**/*.md', { query: '?raw', import: 'default' });
const DEFAULT_MANUAL_CANDIDATES = ['MANUAL.md', 'manual.md', 'README.md', 'readme.md'] as const;

function resolvePluginManual(directory: string, manifest: PluginManifest): PluginManualEntry | undefined {
  const candidates = manifest?.manual
    ? (isValidRelativeManualPath(manifest.manual) ? [manifest.manual] : [])
    : [...DEFAULT_MANUAL_CANDIDATES];
  for (const candidate of candidates) {
    const globKey = `../../../plugins/${directory}/${candidate}`;
    const load = manuals[globKey];
    if (load) {
      return {
        relativePath: `src/plugins/${directory}/${candidate}`,
        load,
      };
    }
  }
  return undefined;
}

export const pluginEntries = discoverPlugins(Object.entries(manifests).map(([path, manifest]) => {
  const directory = path.split('/').at(-2)!;
  const manual = resolvePluginManual(directory, manifest);
  return {
    directory,
    manifest,
    load: loaders[path.replace(/manifest\.ts$/, 'plugin.ts')]!,
    ...(manual ? { manual } : {}),
  };
}));
