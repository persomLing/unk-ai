import type { PluginManifest, PluginPermission, PluginStorageUsage } from '../../../types/plugin-sdk.ts';
import type { LocalManualStore } from '../../core/local-manual-store.ts';
import type { PluginEntry } from './plugin-discovery.ts';
import type { ManualSourceInfo } from './plugin-manual.ts';
import { pluginManualKey, resolvePluginManualInfo } from './plugin-manual.ts';
import type { ParsedPluginPackage } from './plugin-package.ts';
import { parsePluginZip } from './plugin-package.ts';
import type { InstallPluginResult } from './plugin-package-installer.ts';
import { uninstallPlugin } from './plugin-package-installer.ts';
import type { RemovedPlugin } from './plugin-removal.ts';
import type {
  InstallCompiledPluginResult,
  PluginRuntimeDirectory,
  RuntimeDirectoryInfo,
  RuntimeInstalledRecord,
} from './plugin-runtime-directory.ts';
import type { PluginSourceDirectory, SourceDirectoryInfo, SourcePluginEntry } from './plugin-source-directory.ts';
import type { PluginSettings, PluginStore } from './plugin-store.ts';
import { isRestorableRemoved } from './plugin-store.ts';

export type ManagedPluginStatus = 'loaded' | 'disabled' | 'pending-reload' | 'removed-on-disk' | 'invalid';
export type ManagedPluginOrigin = 'bundled' | 'runtime' | 'disk-source';
export type PendingPluginInstall =
  | { kind: 'install'; parsed: ParsedPluginPackage; file: File }
  | {
      kind: 'install-compiled';
      parsed: ParsedPluginPackage;
      allowOverwrite: boolean;
      source: 'registry' | 'zip';
      registryRepo?: string;
    };

export interface ManagedPluginRecord {
  id: string;
  name: string;
  version: string;
  pendingVersion?: string;
  description: string;
  slashCommand?: string;
  permissions: readonly PluginPermission[];
  status: ManagedPluginStatus;
  bundled: boolean;
  origin: ManagedPluginOrigin;
  onDisk: boolean;
  error?: string;
  manifest?: PluginManifest;
  usage?: PluginStorageUsage;
  manualSource?: ManualSourceInfo;
  hasBuiltManual: boolean;
}

export interface PluginCatalogSnapshot {
  dirInfo: SourceDirectoryInfo;
  runtimeDirInfo?: RuntimeDirectoryInfo;
  items: ManagedPluginRecord[];
  hiddenBundledEntries: PluginEntry[];
  restorableBundledEntries: RemovedPlugin[];
  knownIds: Set<string>;
  knownCommands: Set<string>;
}

const DEFAULT_DIR_INFO: SourceDirectoryInfo = {
  supported: false,
  configured: false,
  granted: false,
  permission: 'unsupported',
  name: '',
};

export function pluginStatusLabel(status: ManagedPluginStatus): string {
  switch (status) {
    case 'loaded': return '已启用';
    case 'disabled': return '已停用';
    case 'pending-reload': return '待构建重载';
    case 'removed-on-disk': return '源码已删 · 待重载';
    case 'invalid': return '需检查清单';
  }
}

export function formatPluginStorageText(usage: PluginStorageUsage, emptyText = '暂无缓存'): string {
  if (usage.corrupted) return '本机数据版本不兼容，已保留原数据';
  const records = usage.recordBytes
    ? `记录 ${Math.max(0.1, usage.recordBytes / 1024).toFixed(1)} / ${Math.round((usage.recordMaxBytes ?? 0) / 1024)} KiB`
    : '';
  if (!usage.usedBytes) return records || emptyText;
  const usedKiB = Math.max(0.1, usage.usedBytes / 1024).toFixed(1);
  const maxKiB = Math.round(usage.maxBytes / 1024);
  return `已用 ${usedKiB} / ${maxKiB} KiB${usage.draftCount > 0 ? ` · ${usage.draftCount} 份草稿` : ''}${records ? ` · ${records}` : ''}`;
}

export function formatPluginPermissionsSummary(granted: number, total: number, usage: PluginStorageUsage): string {
  return `已授权 ${granted}/${total} 项权限 · ${formatPluginStorageText(usage, '本机暂无已存数据')}`;
}

export function pendingInstallPrompt(name: string): string {
  return `已校验「${name}」ZIP，首次导入需授权本机 UNK AI 源码目录（默认写入 src/plugins/）。`;
}

export function installedPluginNotice(result: InstallPluginResult): string {
  return `已写入 ${result.relativePath}/（${result.fileCount} 个文件）。请运行 npm run build 或等待 npm run dev 构建完成，再点击「重新加载扩展」。`;
}

export function pendingRuntimeInstallPrompt(name: string): string {
  return `已校验「${name}」插件包，首次安装需授权 Chrome 当前加载的 UNK AI 扩展目录。`;
}

export function installedCompiledPluginNotice(result: InstallCompiledPluginResult): string {
  return `已${result.upgraded ? '更新' : '安装'}「${result.manifest.name}」（${result.relativePath}/）。点击「重新加载扩展」即可立即生效，无需编译。`;
}

/** Load merged bundled, runtime, removed/restorable, and unbundled on-disk plugins for management UIs. */
export async function loadPluginCatalog(options: {
  entries: readonly PluginEntry[];
  store: Pick<PluginStore, 'settings' | 'inspect'>;
  sourceDir?: Pick<PluginSourceDirectory, 'info' | 'listSourcePlugins'>;
  runtimeDir?: Pick<PluginRuntimeDirectory, 'info' | 'listInstalled'>;
  manualStore: Pick<LocalManualStore, 'getInfo'>;
  isMarkedRemoved?: (id: string) => boolean;
  inspectUsage?: boolean;
  ignoreSettingsError?: boolean;
  now?: () => number;
  assertActive?: () => void;
}): Promise<PluginCatalogSnapshot> {
  const {
    entries,
    store,
    sourceDir,
    runtimeDir,
    manualStore,
    isMarkedRemoved = () => false,
    inspectUsage = false,
    ignoreSettingsError = false,
    now = Date.now,
    assertActive,
  } = options;

  let dirInfo = DEFAULT_DIR_INFO;
  let diskList: SourcePluginEntry[] = [];
  if (sourceDir) {
    const info = await sourceDir.info().catch(() => null);
    assertActive?.();
    if (info) dirInfo = info;
    if (dirInfo.granted) {
      try {
        diskList = await sourceDir.listSourcePlugins({ requestPermission: false });
      } catch {
        diskList = [];
      }
      assertActive?.();
    }
  }

  let runtimeDirInfo: RuntimeDirectoryInfo | undefined;
  let runtimeDiskList: RuntimeInstalledRecord[] = [];
  if (runtimeDir) {
    const rInfo = await runtimeDir.info().catch(() => null);
    assertActive?.();
    if (rInfo) {
      runtimeDirInfo = rInfo;
      if (rInfo.granted) {
        try {
          runtimeDiskList = await runtimeDir.listInstalled({ requestPermission: false });
        } catch {
          runtimeDiskList = [];
        }
        assertActive?.();
      }
    }
  }

  const diskMap = new Map(diskList.map(entry => [entry.id, entry]));
  const runtimeDiskMap = new Map(runtimeDiskList.map(entry => [entry.id, entry]));
  const activeEntries: PluginEntry[] = [];
  const hiddenBundledEntries: PluginEntry[] = [];
  const restorableBundledEntries: RemovedPlugin[] = [];
  const hiddenIds = new Set<string>();
  const knownIds = new Set<string>();
  const knownCommands = new Set<string>();
  const settingsMap = new Map<string, PluginSettings | null>();

  for (const entry of entries) {
    const settings = ignoreSettingsError
      ? await store.settings(entry.manifest).catch(() => null)
      : await store.settings(entry.manifest);
    assertActive?.();
    settingsMap.set(entry.manifest.id, settings);
    knownIds.add(entry.manifest.id);
    if (entry.manifest.slashCommand) knownCommands.add(entry.manifest.slashCommand);

    if (entry.origin !== 'runtime' && (settings?.removed || isMarkedRemoved(entry.manifest.id))) {
      hiddenBundledEntries.push(entry);
      hiddenIds.add(entry.manifest.id);
      if (settings && isRestorableRemoved(settings, now()) && typeof settings.removedAt === 'number') {
        restorableBundledEntries.push({ entry, removedAt: settings.removedAt });
      }
    } else if (entry.origin === 'runtime' && isMarkedRemoved(entry.manifest.id)) {
      hiddenIds.add(entry.manifest.id);
    } else {
      activeEntries.push(entry);
    }
  }

  const bundledIds = new Set(activeEntries.map(entry => entry.manifest.id));
  const items: ManagedPluginRecord[] = [];

  for (const entry of activeEntries) {
    const { manifest } = entry;
    const isRuntime = entry.origin === 'runtime';
    const diskEntry = isRuntime ? undefined : diskMap.get(manifest.id);
    const runtimeRecord = isRuntime ? runtimeDiskMap.get(manifest.id) : undefined;
    const diskVersion = isRuntime ? runtimeRecord?.manifest.version
      : diskEntry?.hasPluginEntry && !diskEntry.error ? diskEntry.manifest?.version : undefined;
    const settings = settingsMap.get(manifest.id);
    const [usage, manualInfo] = await Promise.all([
      inspectUsage ? store.inspect(manifest.id) : Promise.resolve(undefined),
      resolvePluginManualInfo(manifest.id, entry, diskEntry, manualStore),
    ]);
    assertActive?.();
    const onDisk = isRuntime
      ? (runtimeDirInfo?.granted ? Boolean(runtimeRecord) : true)
      : (dirInfo.granted ? Boolean(diskEntry) : true);
    const status: ManagedPluginStatus = !onDisk
      ? 'removed-on-disk'
      : settings && !settings.enabled
        ? 'disabled'
        : 'loaded';
    items.push({
      id: manifest.id,
      name: manifest.name,
      version: runtimeRecord?.manifest.version ?? manifest.version,
      ...(diskVersion && diskVersion !== manifest.version ? { pendingVersion: diskVersion } : {}),
      description: runtimeRecord?.manifest.description ?? manifest.description,
      slashCommand: runtimeRecord?.manifest.slashCommand ?? manifest.slashCommand,
      permissions: manifest.permissions,
      status,
      bundled: true,
      origin: isRuntime ? 'runtime' : 'bundled',
      onDisk,
      manifest,
      ...(usage ? { usage } : {}),
      ...manualInfo,
    });
  }

  for (const runtimeRec of runtimeDiskList) {
    if (bundledIds.has(runtimeRec.id) || hiddenIds.has(runtimeRec.id) || isMarkedRemoved(runtimeRec.id)) continue;
    const [usage, manualInfo] = await Promise.all([
      inspectUsage ? store.inspect(runtimeRec.id) : Promise.resolve(undefined),
      resolvePluginManualInfo(runtimeRec.id, undefined, undefined, manualStore),
    ]);
    assertActive?.();
    knownIds.add(runtimeRec.id);
    if (runtimeRec.manifest.slashCommand) knownCommands.add(runtimeRec.manifest.slashCommand);
    items.push({
      id: runtimeRec.id,
      name: runtimeRec.manifest.name,
      version: runtimeRec.manifest.version,
      description: runtimeRec.manifest.description,
      slashCommand: runtimeRec.manifest.slashCommand,
      permissions: runtimeRec.manifest.permissions,
      status: 'pending-reload',
      bundled: false,
      origin: 'runtime',
      onDisk: true,
      manifest: runtimeRec.manifest,
      ...(usage ? { usage } : {}),
      ...manualInfo,
    });
  }

  for (const disk of diskList) {
    if (bundledIds.has(disk.id) || hiddenIds.has(disk.id) || runtimeDiskMap.has(disk.id) || isMarkedRemoved(disk.id)) continue;
    const [usage, manualInfo] = await Promise.all([
      inspectUsage ? store.inspect(disk.id) : Promise.resolve(undefined),
      resolvePluginManualInfo(disk.id, undefined, disk, manualStore),
    ]);
    assertActive?.();
    const manifest = disk.manifest;
    const invalidReason = disk.error || (!disk.hasPluginEntry ? '目录缺少 plugin.ts 入口文件。' : undefined);
    knownIds.add(disk.id);
    if (manifest?.slashCommand) knownCommands.add(manifest.slashCommand);
    items.push({
      id: disk.id,
      name: manifest?.name ?? disk.id,
      version: manifest?.version ?? '0.0.0',
      description: manifest?.description ?? '',
      slashCommand: manifest?.slashCommand,
      permissions: manifest?.permissions ?? [],
      status: invalidReason ? 'invalid' : 'pending-reload',
      bundled: false,
      origin: 'disk-source',
      onDisk: true,
      ...(invalidReason ? { error: invalidReason } : {}),
      ...(usage ? { usage } : {}),
      ...manualInfo,
    });
  }

  return {
    dirInfo,
    ...(runtimeDirInfo ? { runtimeDirInfo } : {}),
    items,
    hiddenBundledEntries,
    restorableBundledEntries,
    knownIds,
    knownCommands,
  };
}

/** Validate a ZIP file and verify its ID/command do not collide with installed or removed plugins. */
export async function parseAndCheckPluginZip(
  file: Pick<File, 'name' | 'size' | 'arrayBuffer'>,
  options: {
    knownIds: ReadonlySet<string>;
    knownCommands: Iterable<string>;
    hostVersion?: string;
    allowOverwrite?: boolean;
    signal?: AbortSignal;
  },
): Promise<ParsedPluginPackage> {
  const { knownIds, knownCommands, hostVersion, allowOverwrite = false, signal } = options;
  const parsed = await parsePluginZip(file, { existingCommands: knownCommands, hostVersion, signal });
  if (!allowOverwrite && knownIds.has(parsed.manifest.id)) {
    throw new Error(`插件「${parsed.manifest.name}」（${parsed.manifest.id}）已存在，请先删除旧版本后再导入。`);
  }
  return parsed;
}

/** Delete a bundled plugin silently (2-day recovery), uninstall a runtime plugin, or delete an unbundled source plugin. */
export async function deleteManagedPlugin(options: {
  target: { id: string; name: string; bundled: boolean; origin?: ManagedPluginOrigin };
  store: Pick<PluginStore, 'scoped' | 'removeSettings'> & Partial<Pick<PluginStore, 'markRemoved'>>;
  sourceDir?: Pick<PluginSourceDirectory, 'info' | 'getPluginsDir'>;
  runtimeDir?: Pick<PluginRuntimeDirectory, 'info' | 'removeCompiledPlugin'>;
  manualStore: Pick<LocalManualStore, 'unlink'>;
  onDeactivate: (id: string) => Promise<void> | void;
  now?: () => number;
  signal?: AbortSignal;
  assertActive?: () => void;
}): Promise<{ dirInfo?: SourceDirectoryInfo; runtimeDirInfo?: RuntimeDirectoryInfo; sourceDeleted: boolean; needsReload?: boolean; message: string }> {
  const { target, store, sourceDir, runtimeDir, manualStore, onDeactivate, now = Date.now, signal, assertActive } = options;
  if (target.origin === 'runtime') {
    if (!runtimeDir) {
      throw new Error('当前环境缺少扩展目录控制器，无法卸载在线安装的插件。');
    }
    const rInfo = await runtimeDir.info().catch(() => null);
    assertActive?.();
    await runtimeDir.removeCompiledPlugin(target.id, { requestPermission: true, signal });
    assertActive?.();
    await onDeactivate(target.id);
    assertActive?.();
    await store.scoped(target.id, signal ?? new AbortController().signal).clear();
    await store.removeSettings(target.id);
    assertActive?.();
    await manualStore.unlink(pluginManualKey(target.id)).catch(() => {});
    assertActive?.();
    const nextInfo = await runtimeDir.info().catch(() => rInfo);
    return {
      ...(nextInfo ? { runtimeDirInfo: nextInfo } : {}),
      sourceDeleted: true,
      needsReload: true,
      message: `已卸载「${target.name}」并清除本机缓存。点击「重新加载扩展」完成清理。`,
    };
  }

  if (target.bundled) {
    await uninstallPlugin({
      id: target.id,
      store,
      onDeactivate,
      deleteSource: false,
      persistRemoved: true,
      removedAt: now(),
      signal,
    });
    assertActive?.();
    await manualStore.unlink(pluginManualKey(target.id)).catch(() => {});
    assertActive?.();
    return { sourceDeleted: false, message: `已删除「${target.name}」并清除本机缓存，2 天内可恢复。` };
  }

  const info = await sourceDir?.info().catch(() => null) ?? null;
  assertActive?.();
  const result = await uninstallPlugin({
    id: target.id,
    sourceDir,
    store,
    onDeactivate,
    deleteSource: Boolean(sourceDir && info?.granted),
    requestSourcePermission: false,
    persistRemoved: false,
    signal,
  });
  assertActive?.();
  await manualStore.unlink(pluginManualKey(target.id)).catch(() => {});
  assertActive?.();
  return {
    ...(info ? { dirInfo: info } : {}),
    sourceDeleted: result.sourceDeleted,
    message: result.sourceDeleted
      ? `已删除未加载插件「${target.name}」与本机缓存。`
      : `已清除未加载插件「${target.name}」的本机缓存。`,
  };
}

/** Execute a per-item restore or immediate purge inside the plugin store's lock. */
export async function applyPluginRemovalAction(options: {
  item: RemovedPlugin;
  action: 'restore-bundled' | 'purge-removed';
  store: Pick<PluginStore, 'resolveRemoval'>;
  now: () => number;
  signal: AbortSignal;
  onRestored?: (id: string) => void;
}): Promise<{ applied: boolean; message: string; isError: boolean }> {
  const { item, action, store, now, signal, onRestored } = options;
  const applied = await store.resolveRemoval(item.entry.manifest, item.removedAt, action, now, signal);
  if (applied && action === 'restore-bundled') onRestored?.(item.entry.manifest.id);
  if (!applied) {
    return { applied: false, message: '恢复期限已过或记录已更新，请核对列表。', isError: true };
  }
  return {
    applied: true,
    message: action === 'restore-bundled' ? '已恢复插件。' : '已彻底清除可恢复记录。',
    isError: false,
  };
}
