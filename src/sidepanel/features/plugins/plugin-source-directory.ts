import type { PluginManifest } from '../../../types/plugin-sdk.ts';
import { isValidRelativeManualPath, MAX_MANUAL_BYTES, normalizeManualText } from '../../core/manual-preview.ts';
import { validPluginId } from './plugin-context.ts';
import { RESERVED_PLUGIN_COMMANDS, validatePluginManifest } from './plugin-discovery.ts';
import { parsePluginManifestSource } from './plugin-package.ts';

export type PluginDirectoryKind = 'repo-root' | 'plugins-dir';

export interface PluginFileHandle {
  readonly kind?: 'file';
  readonly name: string;
  getFile(): Promise<{ text(): Promise<string>; size?: number }>;
  createWritable(): Promise<{ write(data: BufferSource | Blob | string): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }>;
}

export interface PluginDirectoryHandle {
  readonly kind?: 'directory';
  readonly name: string;
  queryPermission?(options: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<PluginDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<PluginFileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries(): AsyncIterable<[string, { kind: 'file' | 'directory'; name: string }]>;
}

export interface SourceDirectoryInfo {
  supported: boolean;
  configured: boolean;
  granted: boolean;
  permission: PermissionState | 'unsupported';
  name: string;
  kind?: PluginDirectoryKind;
}

export interface SourcePluginEntry {
  id: string;
  manifest?: PluginManifest;
  hasPluginEntry: boolean;
  manualPath?: string;
  error?: string;
}

const DEFAULT_MANUAL_CANDIDATES = ['MANUAL.md', 'manual.md', 'README.md', 'readme.md'] as const;

interface SourceDirectoryOptions {
  readHandle?: () => Promise<PluginDirectoryHandle | null>;
  writeHandle?: (handle: PluginDirectoryHandle) => Promise<void>;
  clearHandle?: () => Promise<void>;
  pickDirectory?: () => Promise<PluginDirectoryHandle>;
  supported?: () => boolean;
}

const DB_NAME = 'unk-ai-plugin-source-directory';
const DB_VERSION = 1;
const STORE_NAME = 'handles';
const HANDLE_KEY = 'plugins-root';

type PickerGlobal = typeof globalThis & {
  showDirectoryPicker?: (options: { id: string; mode: 'readwrite'; startIn?: string }) => Promise<PluginDirectoryHandle>;
};

function indexedDbAvailable(): boolean {
  return typeof globalThis.indexedDB !== 'undefined';
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!indexedDbAvailable()) {
      reject(new Error('当前浏览器不支持保存源码目录句柄。'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开源码目录存储。'));
  });
}

async function defaultReadHandle(): Promise<PluginDirectoryHandle | null> {
  if (!indexedDbAvailable()) return null;
  const db = await openDatabase();
  try {
    return await new Promise<PluginDirectoryHandle | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
      req.onsuccess = () => resolve((req.result as PluginDirectoryHandle | undefined) ?? null);
      req.onerror = () => reject(req.error || new Error('无法读取已绑定的源码目录。'));
    });
  } finally { db.close(); }
}

async function defaultWriteHandle(handle: PluginDirectoryHandle): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('保存源码目录权限已取消。'));
      tx.onerror = () => reject(tx.error || new Error('无法保存源码目录权限。'));
    });
  } finally { db.close(); }
}

async function defaultClearHandle(): Promise<void> {
  if (!indexedDbAvailable()) return;
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('清除源码目录绑定失败。'));
      tx.onerror = () => reject(tx.error || new Error('清除源码目录绑定失败。'));
    });
  } finally { db.close(); }
}

function defaultSupported(): boolean {
  return typeof (globalThis as PickerGlobal).showDirectoryPicker === 'function';
}

function defaultPickDirectory(): Promise<PluginDirectoryHandle> {
  if (!defaultSupported()) {
    throw new Error('当前浏览器不支持选择本地文件夹，请使用最新版 Chrome。');
  }
  return (globalThis as PickerGlobal).showDirectoryPicker!({
    id: 'unk-ai-plugin-source',
    mode: 'readwrite',
    startIn: 'documents',
  });
}

async function permissionFor(handle: PluginDirectoryHandle | null, request = false): Promise<PermissionState> {
  if (!handle) return 'denied';
  try {
    if (typeof handle.queryPermission !== 'function') return 'granted';
    let state = await handle.queryPermission({ mode: 'readwrite' });
    if (state === 'prompt' && request && typeof handle.requestPermission === 'function') {
      state = await handle.requestPermission({ mode: 'readwrite' });
    }
    return state;
  } catch {
    return 'denied';
  }
}

async function getNestedFileHandle(root: PluginDirectoryHandle, relativePath: string): Promise<PluginFileHandle> {
  if (!isValidRelativeManualPath(relativePath)) {
    throw new Error('操作手册相对路径无效。');
  }
  const parts = relativePath.split('/');
  let dir = root;
  for (const segment of parts.slice(0, -1)) {
    dir = await dir.getDirectoryHandle(segment, { create: false });
  }
  return dir.getFileHandle(parts.at(-1)!, { create: false });
}

async function findDiskManualPath(subDir: PluginDirectoryHandle, declared?: string): Promise<string | undefined> {
  if (declared) {
    if (!isValidRelativeManualPath(declared)) return undefined;
    try {
      await getNestedFileHandle(subDir, declared);
      return declared;
    } catch {
      return undefined;
    }
  }
  for (const candidate of DEFAULT_MANUAL_CANDIDATES) {
    try {
      await getNestedFileHandle(subDir, candidate);
      return candidate;
    } catch { /* Try next candidate filename. */ }
  }
  return undefined;
}

/** Resolve either `src/plugins` directly or a repo root containing `src/types/plugin-sdk.ts`. */
export async function resolvePluginsRoot(
  handle: PluginDirectoryHandle,
  { create = false }: { create?: boolean } = {},
): Promise<{ pluginsDir: PluginDirectoryHandle; kind: PluginDirectoryKind }> {
  if (handle.name === 'plugins') {
    return { pluginsDir: handle, kind: 'plugins-dir' };
  }
  try {
    const src = await handle.getDirectoryHandle('src', { create: false });
    const types = await src.getDirectoryHandle('types', { create: false });
    await types.getFileHandle('plugin-sdk.ts', { create: false });
    const pluginsDir = await src.getDirectoryHandle('plugins', { create });
    return { pluginsDir, kind: 'repo-root' };
  } catch {
    throw new Error('请选择 UNK AI 源码根目录（包含 src/types/plugin-sdk.ts），或直接选择 src/plugins 目录。');
  }
}

export function createPluginSourceDirectory({
  readHandle = defaultReadHandle,
  writeHandle = defaultWriteHandle,
  clearHandle = defaultClearHandle,
  pickDirectory = defaultPickDirectory,
  supported = defaultSupported,
}: SourceDirectoryOptions = {}) {
  let cached: PluginDirectoryHandle | null = null;

  async function currentHandle(): Promise<PluginDirectoryHandle | null> {
    const stored = await readHandle().catch(() => null);
    if (stored) cached = stored;
    return stored ?? cached;
  }

  async function info(): Promise<SourceDirectoryInfo> {
    if (!supported()) {
      return { supported: false, configured: false, granted: false, permission: 'unsupported', name: '' };
    }
    const handle = await currentHandle();
    const permission = await permissionFor(handle, false);
    const granted = permission === 'granted';
    let kind: PluginDirectoryKind | undefined;
    if (handle && granted) {
      try { ({ kind } = await resolvePluginsRoot(handle, { create: false })); } catch { /* Invalidated tree; report below on use. */ }
    }
    return { supported: true, configured: Boolean(handle), granted, permission, name: handle?.name || '', ...(kind ? { kind } : {}) };
  }

  async function choose(): Promise<SourceDirectoryInfo> {
    if (!supported()) {
      throw new Error('当前浏览器不支持选择本地文件夹，请使用最新版 Chrome。');
    }
    const handle = await pickDirectory();
    const permission = await permissionFor(handle, true);
    if (permission !== 'granted') throw new Error('未获得所选目录的读写权限。');
    const { kind } = await resolvePluginsRoot(handle, { create: true });
    cached = handle;
    await writeHandle(handle);
    return { supported: true, configured: true, granted: true, permission, name: handle.name || 'plugins', kind };
  }

  async function getPluginsDir({ requestPermission = false }: { requestPermission?: boolean } = {}): Promise<PluginDirectoryHandle> {
    const handle = await currentHandle();
    if (!handle) throw new Error('尚未授权本地源码目录，请选择 UNK AI 项目根目录或 src/plugins 目录。');
    const permission = await permissionFor(handle, requestPermission);
    if (permission !== 'granted') throw new Error('尚未获得源码目录的读写权限，请重新授权或选择目录。');
    const { pluginsDir } = await resolvePluginsRoot(handle, { create: requestPermission });
    return pluginsDir;
  }

  async function listSourcePlugins({ requestPermission = false }: { requestPermission?: boolean } = {}): Promise<SourcePluginEntry[]> {
    const pluginsDir = await getPluginsDir({ requestPermission });
    const items: SourcePluginEntry[] = [];
    const commands = new Set<string>(RESERVED_PLUGIN_COMMANDS);
    for await (const [name, entry] of pluginsDir.entries()) {
      if (entry.kind !== 'directory' || !validPluginId(name)) continue;
      try {
        const sub = await pluginsDir.getDirectoryHandle(name, { create: false });
        const manifestHandle = await sub.getFileHandle('manifest.ts', { create: false });
        const manifestText = await (await manifestHandle.getFile()).text();
        const parsed = parsePluginManifestSource(manifestText);
        const manifest = validatePluginManifest(parsed, name, new Set(commands));
        if (manifest.slashCommand) commands.add(manifest.slashCommand);
        let hasPluginEntry = false;
        try {
          await sub.getFileHandle('plugin.ts', { create: false });
          hasPluginEntry = true;
        } catch { hasPluginEntry = false; }
        const manualPath = await findDiskManualPath(sub, manifest.manual);
        items.push({ id: name, manifest, hasPluginEntry, ...(manualPath ? { manualPath } : {}) });
      } catch (error) {
        items.push({ id: name, hasPluginEntry: false, error: (error as Error).message || '无法读取清单。' });
      }
    }
    return items.sort((a, b) => a.id.localeCompare(b.id));
  }

  async function readPluginManual(
    id: string,
    relativePath?: string,
    { requestPermission = false }: { requestPermission?: boolean } = {},
  ): Promise<{ relativePath: string; content: string } | null> {
    if (!validPluginId(id)) throw new Error('插件标识无效。');
    if (relativePath !== undefined && !isValidRelativeManualPath(relativePath)) {
      throw new Error('操作手册路径无效。');
    }
    const pluginsDir = await getPluginsDir({ requestPermission });
    let sub: PluginDirectoryHandle;
    try {
      sub = await pluginsDir.getDirectoryHandle(id, { create: false });
    } catch {
      return null;
    }
    const target = relativePath ?? await findDiskManualPath(sub);
    if (!target) return null;
    try {
      const handle = await getNestedFileHandle(sub, target);
      const file = await handle.getFile();
      if (typeof file.size === 'number' && file.size > MAX_MANUAL_BYTES) {
        throw new Error(`操作手册不能超过 ${Math.round(MAX_MANUAL_BYTES / 1024)} KiB。`);
      }
      const content = normalizeManualText(await file.text());
      return { relativePath: `src/plugins/${id}/${target}`, content };
    } catch (error) {
      if (error && typeof error === 'object' && (error as { name?: string }).name === 'NotFoundError') return null;
      throw error;
    }
  }

  async function clearBinding(): Promise<void> {
    cached = null;
    await clearHandle();
  }

  return Object.freeze({ info, choose, getPluginsDir, listSourcePlugins, readPluginManual, clearBinding });
}

export type PluginSourceDirectory = ReturnType<typeof createPluginSourceDirectory>;
