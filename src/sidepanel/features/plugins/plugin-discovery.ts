import { PLUGIN_PERMISSIONS } from '../../../types/plugin-sdk.ts';
import type { PluginManifest, PluginModule } from '../../../types/plugin-sdk.ts';
import { isValidRelativeManualPath } from '../../core/manual-preview.ts';
import { validPluginId } from './plugin-context.ts';
import { resolvePluginCompatibility } from './plugin-compatibility.ts';

export type PluginEntryOrigin = 'bundled' | 'runtime';
export type PluginManualEntry = { relativePath: string; load(): Promise<string> };
export type PluginEntry = { manifest: PluginManifest; load(): Promise<PluginModule>; manual?: PluginManualEntry; origin?: PluginEntryOrigin };
export const RESERVED_PLUGIN_COMMANDS = Object.freeze(['/fund', '/compare', '/sum', '/video', '/img', '/new', '/check', '/screen', '/pk',
  '/portfolio', '/strategy', '/plan', '/rules', '/pagefund', '/temp'] as const);

export function validatePluginManifest(m: PluginManifest, id: string, commands: Set<string>): PluginManifest {
  if (!m || !validPluginId(id) || id !== m.id || m.apiVersion !== 1 || m.exclusiveMode !== true
    || typeof m.name !== 'string' || !m.name.trim() || m.name.length > 24
    || typeof m.description !== 'string' || m.description.length > 120
    || typeof m.icon !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(m.icon)
    || typeof m.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(m.version)
    || !Array.isArray(m.permissions) || m.permissions.some(p => typeof p !== 'string' || !Object.hasOwn(PLUGIN_PERMISSIONS, p))
    || (m.manual !== undefined && !isValidRelativeManualPath(m.manual))
    || (m.slashCommand !== undefined && (typeof m.slashCommand !== 'string'
      || !/^\/[a-z][a-z0-9-]{0,30}$/.test(m.slashCommand) || commands.has(m.slashCommand)))) {
    throw new Error('插件清单不兼容或命令冲突。');
  }
  const compatibility = resolvePluginCompatibility(m.compatibility);
  if (m.slashCommand) commands.add(m.slashCommand);
  return Object.freeze({ ...m, compatibility, permissions: Object.freeze([...new Set(m.permissions)]) });
}

export function discoverPlugins(entries: readonly (PluginEntry & { directory: string })[],
  onError: (id: string) => void = id => console.warn('跳过无效插件', id)): PluginEntry[] {
  const commands = new Set<string>(RESERVED_PLUGIN_COMMANDS);
  const plugins = new Map<string, PluginEntry>();
  for (const entry of entries) {
    try {
      const { manifest, directory, load, manual, origin } = entry;
      if (plugins.has(directory) || typeof load !== 'function') throw new Error('插件入口重复或缺失。');
      const validated = validatePluginManifest(manifest, directory, commands);
      const safeManual = manual && typeof manual.relativePath === 'string' && typeof manual.load === 'function'
        ? manual
        : undefined;
      plugins.set(directory, { manifest: validated, load, ...(safeManual ? { manual: safeManual } : {}), ...(origin ? { origin } : {}) });
    } catch { onError(entry.directory); }
  }
  return [...plugins.values()];
}
