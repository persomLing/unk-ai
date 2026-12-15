import type { LocalManualStore } from '../../core/local-manual-store.ts';
import type { PluginEntry } from './plugin-discovery.ts';
import type { PluginSourceDirectory, SourcePluginEntry } from './plugin-source-directory.ts';

export type ManualSourceInfo =
  | { kind: 'linked'; fileName: string; label: string }
  | { kind: 'bundled'; fileName: string; label: string; entry: PluginEntry }
  | { kind: 'disk'; fileName: string; label: string; relativePath: string };

export interface ResolvedPluginManual {
  manualSource?: ManualSourceInfo;
  hasBuiltManual: boolean;
}

export const pluginManualKey = (id: string) => `plugin:${id}`;

/** Resolve manual priority across linked local overrides, bundled manuals, and disk sources. */
export async function resolvePluginManualInfo(
  id: string,
  bundledEntry: PluginEntry | undefined,
  diskEntry: SourcePluginEntry | undefined,
  manualStore: Pick<LocalManualStore, 'getInfo'>,
): Promise<ResolvedPluginManual> {
  const linked = await manualStore.getInfo(pluginManualKey(id)).catch(() => null);
  const hasBuiltManual = Boolean(bundledEntry?.manual || diskEntry?.manualPath);
  if (linked) {
    return {
      hasBuiltManual,
      manualSource: { kind: 'linked', fileName: linked.fileName, label: `本地文件：${linked.fileName}` },
    };
  }
  if (bundledEntry?.manual) {
    return {
      hasBuiltManual: true,
      manualSource: {
        kind: 'bundled',
        fileName: bundledEntry.manual.relativePath.split('/').at(-1) || 'MANUAL.md',
        label: bundledEntry.manual.relativePath,
        entry: bundledEntry,
      },
    };
  }
  if (diskEntry?.manualPath) {
    return {
      hasBuiltManual: true,
      manualSource: {
        kind: 'disk',
        fileName: diskEntry.manualPath.split('/').at(-1) || 'MANUAL.md',
        label: `src/plugins/${id}/${diskEntry.manualPath}`,
        relativePath: diskEntry.manualPath,
      },
    };
  }
  return { hasBuiltManual };
}

/** Load manual text from linked file, bundled resource, or authorized disk source. */
export async function loadPluginManualContent(options: {
  id: string;
  manualSource?: ManualSourceInfo;
  manualStore: Pick<LocalManualStore, 'readContent'>;
  sourceDir?: Pick<PluginSourceDirectory, 'readPluginManual'>;
  signal: AbortSignal;
  assertActive?: () => void;
}): Promise<{ sourceLabel: string; content: string } | null> {
  const { id, manualSource, manualStore, sourceDir, signal, assertActive } = options;
  const linked = await manualStore.readContent(pluginManualKey(id), { requestPermission: true, signal });
  assertActive?.();
  if (signal.aborted) return null;

  if (linked) {
    return { sourceLabel: `本地文件：${linked.fileName}`, content: linked.content };
  }
  if (manualSource?.kind === 'bundled') {
    const content = await manualSource.entry.manual!.load();
    assertActive?.();
    if (signal.aborted) return null;
    return { sourceLabel: `本地位置：${manualSource.label}`, content };
  }
  if (manualSource?.kind === 'disk' && sourceDir) {
    const disk = await sourceDir.readPluginManual(id, manualSource.relativePath, { requestPermission: true });
    assertActive?.();
    if (signal.aborted) return null;
    if (!disk) throw new Error('未能读取源码目录中的操作手册。');
    return { sourceLabel: `本地位置：${disk.relativePath}`, content: disk.content };
  }
  return null;
}
