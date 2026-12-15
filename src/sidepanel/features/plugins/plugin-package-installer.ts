import type { PluginManifest } from '../../../types/plugin-sdk.ts';
import { validPluginId } from './plugin-context.ts';
import { parsePluginZip } from './plugin-package.ts';
import type { ParsedPluginPackage } from './plugin-package.ts';
import type { PluginDirectoryHandle, PluginSourceDirectory, SourceDirectoryInfo } from './plugin-source-directory.ts';
import type { PluginStore } from './plugin-store.ts';

export type SourceWriteAccessResult =
  | { status: 'granted'; info: SourceDirectoryInfo }
  | { status: 'cancelled'; info: SourceDirectoryInfo }
  | { status: 'needs-gesture'; info: SourceDirectoryInfo };

export function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError');
}

export function isUserGestureError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name = '', message = '' } = error as { name?: string; message?: string };
  return name === 'SecurityError' || name === 'NotAllowedError' || /user activation|user gesture/i.test(message);
}

/** Lazily reuse or authorize write access to `src/plugins/`, distinguishing user cancel and expired gesture. */
export async function ensurePluginSourceWrite(
  sourceDir: Pick<PluginSourceDirectory, 'info' | 'choose' | 'getPluginsDir'>,
): Promise<SourceWriteAccessResult> {
  let info = await sourceDir.info();
  if (!info.supported) {
    throw new Error('当前浏览器不支持读写本地源码目录，请使用最新版 Chrome。');
  }
  if (info.granted) {
    return { status: 'granted', info };
  }
  try {
    if (info.configured) {
      try {
        await sourceDir.getPluginsDir({ requestPermission: true });
        info = await sourceDir.info();
        if (info.granted) return { status: 'granted', info };
      } catch (error) {
        if (isUserGestureError(error) || isAbortError(error)) throw error;
      }
    }
    info = await sourceDir.choose();
    return { status: info.granted ? 'granted' : 'cancelled', info };
  } catch (error) {
    if (isAbortError(error)) return { status: 'cancelled', info };
    if (isUserGestureError(error)) return { status: 'needs-gesture', info };
    throw error;
  }
}

type ZipFileInput = Parameters<typeof parsePluginZip>[0];

export interface InstallPluginOptions {
  file?: ZipFileInput;
  parsed?: ParsedPluginPackage;
  sourceDir: Pick<PluginSourceDirectory, 'getPluginsDir'>;
  existingIds?: Iterable<string>;
  existingCommands?: Iterable<string>;
  signal?: AbortSignal;
}

export interface InstallPluginResult {
  manifest: PluginManifest;
  fileCount: number;
  totalBytes: number;
  relativePath: string;
}

export interface UninstallPluginOptions {
  id: string;
  sourceDir?: Pick<PluginSourceDirectory, 'getPluginsDir'>;
  store: Pick<PluginStore, 'scoped' | 'removeSettings'> & Partial<Pick<PluginStore, 'markRemoved'>>;
  onDeactivate: (id: string) => Promise<void> | void;
  deleteSource?: boolean;
  requestSourcePermission?: boolean;
  persistRemoved?: boolean;
  removedAt?: number;
  signal?: AbortSignal;
}

export interface UninstallPluginResult {
  id: string;
  cacheCleared: boolean;
  sourceDeleted: boolean;
  sourceStatus: 'deleted' | 'already-missing' | 'skipped';
}

function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'NotFoundError');
}

async function writeRelativeFile(root: PluginDirectoryHandle, relativePath: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
  const parts = relativePath.split('/');
  let dir = root;
  for (const segment of parts.slice(0, -1)) {
    signal?.throwIfAborted();
    dir = await dir.getDirectoryHandle(segment, { create: true });
  }
  signal?.throwIfAborted();
  const fileHandle = await dir.getFileHandle(parts.at(-1)!, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    signal?.throwIfAborted();
    await writable.write(new Uint8Array(bytes));
    await writable.close();
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
}

/** Validate a plugin ZIP, extract it into `src/plugins/<id>/`, and roll back on failure. */
export async function installPluginZip({
  file, parsed, sourceDir, existingIds = [], existingCommands = [], signal,
}: InstallPluginOptions): Promise<InstallPluginResult> {
  signal?.throwIfAborted();
  const { manifest, files, totalBytes } = parsed ?? await parsePluginZip(file, { existingCommands, signal });
  signal?.throwIfAborted();

  if (new Set(existingIds).has(manifest.id)) {
    throw new Error(`插件「${manifest.name}」（${manifest.id}）已存在，请先删除旧版本后再导入。`);
  }

  const pluginsDir = await sourceDir.getPluginsDir({ requestPermission: true });
  signal?.throwIfAborted();

  let existsOnDisk = false;
  try {
    await pluginsDir.getDirectoryHandle(manifest.id, { create: false });
    existsOnDisk = true;
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  if (existsOnDisk) {
    throw new Error(`源码目录中已存在 ${manifest.id}，请先删除后再导入。`);
  }

  const targetDir = await pluginsDir.getDirectoryHandle(manifest.id, { create: true });
  try {
    for (const [relativePath, bytes] of files) {
      signal?.throwIfAborted();
      await writeRelativeFile(targetDir, relativePath, bytes, signal);
    }
    signal?.throwIfAborted();
  } catch (error) {
    await pluginsDir.removeEntry(manifest.id, { recursive: true }).catch(() => {});
    throw error;
  }

  return {
    manifest,
    fileCount: files.size,
    totalBytes,
    relativePath: `src/plugins/${manifest.id}`,
  };
}

/** Deactivate a plugin, clear all cached settings/data, and optionally remove its source folder. */
export async function uninstallPlugin({
  id,
  sourceDir,
  store,
  onDeactivate,
  deleteSource = true,
  requestSourcePermission = true,
  persistRemoved = false,
  removedAt,
  signal,
}: UninstallPluginOptions): Promise<UninstallPluginResult> {
  if (!validPluginId(id)) throw new Error('插件标识无效，无法执行删除。');
  const opSignal = signal ?? new AbortController().signal;
  opSignal.throwIfAborted();

  // Verify the bound source directory BEFORE wiping local cache so an unbound/ungranted
  // attempt fails cleanly without leaving half-removed state.
  let pluginsDir: PluginDirectoryHandle | undefined;
  let targetDir: PluginDirectoryHandle | undefined;
  let sourceMissing = false;
  if (deleteSource) {
    if (!sourceDir) throw new Error('当前页面未配置本地源码目录控制器。');
    pluginsDir = await sourceDir.getPluginsDir({ requestPermission: requestSourcePermission });
    opSignal.throwIfAborted();
    try {
      targetDir = await pluginsDir.getDirectoryHandle(id, { create: false });
    } catch (error) {
      if (!isNotFound(error)) throw error;
      sourceMissing = true;
    }
    if (targetDir) {
      try {
        await targetDir.getFileHandle('manifest.ts', { create: false });
      } catch {
        throw new Error('目标目录缺少 manifest.ts，为避免误删已中止删除。');
      }
    }
  }

  await onDeactivate(id);
  opSignal.throwIfAborted();
  await store.scoped(id, opSignal).clear();
  if (persistRemoved && store.markRemoved) {
    await store.markRemoved(id, removedAt);
  } else {
    await store.removeSettings(id);
  }

  if (!deleteSource) {
    return { id, cacheCleared: true, sourceDeleted: false, sourceStatus: 'skipped' };
  }
  if (sourceMissing || !pluginsDir) {
    return { id, cacheCleared: true, sourceDeleted: false, sourceStatus: 'already-missing' };
  }

  await pluginsDir.removeEntry(id, { recursive: true });
  return { id, cacheCleared: true, sourceDeleted: true, sourceStatus: 'deleted' };
}
