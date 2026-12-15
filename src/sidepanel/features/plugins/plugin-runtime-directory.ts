import { verifyInstallDirectory } from '../../../options/unpacked-update.ts';
import type { PluginManifest } from '../../../types/plugin-sdk.ts';
import { MAX_MANUAL_BYTES, isValidRelativeManualPath, normalizeManualText } from '../../core/manual-preview.ts';
import { validPluginId } from './plugin-context.ts';
import type { ParsedPluginPackage } from './plugin-package.ts';

export interface RuntimeInstalledRecord {
  id: string;
  manifest: PluginManifest;
  entry: string;
  manual?: string;
  minHostVersion?: string;
  installedAt: string;
  source: 'registry' | 'zip';
  registryRepo?: string;
}

export interface RuntimeInstalledIndex {
  version: 1;
  plugins: RuntimeInstalledRecord[];
}

export interface RuntimeDirectoryInfo {
  supported: boolean;
  configured: boolean;
  granted: boolean;
  permission: PermissionState | 'unsupported';
  name: string;
}

export type RuntimeWriteAccessResult =
  | { status: 'granted'; info: RuntimeDirectoryInfo }
  | { status: 'cancelled'; info: RuntimeDirectoryInfo }
  | { status: 'needs-gesture'; info: RuntimeDirectoryInfo };

export interface InstallCompiledPluginResult {
  manifest: PluginManifest;
  fileCount: number;
  totalBytes: number;
  relativePath: string;
  upgraded: boolean;
}

type RuntimeApi = Pick<typeof chrome.runtime, 'getManifest' | 'getURL'>;

interface RuntimeDirectoryOptions {
  readHandle?: () => Promise<FileSystemDirectoryHandle | null>;
  writeHandle?: (handle: FileSystemDirectoryHandle) => Promise<void>;
  clearHandle?: () => Promise<void>;
  pickDirectory?: () => Promise<FileSystemDirectoryHandle>;
  supported?: () => boolean;
  verifyDirectory?: (root: FileSystemDirectoryHandle, runtime: RuntimeApi) => Promise<void>;
  runtime?: RuntimeApi;
  now?: () => Date;
}

const DB_NAME = 'unk-ai-plugin-install-directory';
const DB_VERSION = 1;
const STORE_NAME = 'handles';
const HANDLE_KEY = 'extension-root';

type PickerGlobal = typeof globalThis & {
  showDirectoryPicker?: (options: { id: string; mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
};

function indexedDbAvailable(): boolean {
  return typeof globalThis.indexedDB !== 'undefined';
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!indexedDbAvailable()) {
      reject(new Error('当前浏览器不支持保存扩展目录句柄。'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开扩展目录存储。'));
  });
}

async function defaultReadHandle(): Promise<FileSystemDirectoryHandle | null> {
  if (!indexedDbAvailable()) return null;
  const db = await openDatabase();
  try {
    return await new Promise<FileSystemDirectoryHandle | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
      req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle | undefined) ?? null);
      req.onerror = () => reject(req.error || new Error('无法读取已绑定的扩展目录。'));
    });
  } finally {
    db.close();
  }
}

async function defaultWriteHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('保存扩展目录权限已取消。'));
      tx.onerror = () => reject(tx.error || new Error('无法保存扩展目录权限。'));
    });
  } finally {
    db.close();
  }
}

async function defaultClearHandle(): Promise<void> {
  if (!indexedDbAvailable()) return;
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('清除扩展目录绑定失败。'));
      tx.onerror = () => reject(tx.error || new Error('清除扩展目录绑定失败。'));
    });
  } finally {
    db.close();
  }
}

function defaultSupported(): boolean {
  return typeof (globalThis as PickerGlobal).showDirectoryPicker === 'function';
}

function defaultPickDirectory(): Promise<FileSystemDirectoryHandle> {
  if (!defaultSupported()) {
    throw new Error('当前浏览器不支持选择本地文件夹，请使用最新版 Chrome。');
  }
  return (globalThis as PickerGlobal).showDirectoryPicker!({
    id: 'unk-ai-extension-install-root',
    mode: 'readwrite',
  });
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError');
}

function isNotFoundError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'NotFoundError');
}

function isUserGestureError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name = '', message = '' } = error as { name?: string; message?: string };
  return name === 'SecurityError' || name === 'NotAllowedError' || /user activation|user gesture/i.test(message);
}

type PermissionCapableHandle = FileSystemDirectoryHandle & {
  queryPermission?(options: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
};

async function permissionFor(handle: FileSystemDirectoryHandle | null, request = false): Promise<PermissionState> {
  if (!handle) return 'denied';
  try {
    const target = handle as PermissionCapableHandle;
    if (typeof target.queryPermission !== 'function') return 'granted';
    let state = await target.queryPermission({ mode: 'readwrite' });
    if (state === 'prompt' && request && typeof target.requestPermission === 'function') {
      state = await target.requestPermission({ mode: 'readwrite' });
    }
    return state;
  } catch {
    return 'denied';
  }
}

async function writeBytes(
  dir: FileSystemDirectoryHandle,
  relativePath: string,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  const parts = relativePath.split('/');
  let cursor = dir;
  for (const segment of parts.slice(0, -1)) {
    signal?.throwIfAborted();
    cursor = await cursor.getDirectoryHandle(segment, { create: true });
  }
  signal?.throwIfAborted();
  const handle = await cursor.getFileHandle(parts.at(-1)!, { create: true });
  const writable = await handle.createWritable();
  try {
    signal?.throwIfAborted();
    await writable.write(new Uint8Array(bytes));
    await writable.close();
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
}

async function snapshotPluginTree(
  dir: FileSystemDirectoryHandle,
  prefix = '',
): Promise<Array<{ path: string; bytes: Uint8Array }>> {
  const out: Array<{ path: string; bytes: Uint8Array }> = [];
  for await (const [name, entry] of (dir as unknown as {
    entries(): AsyncIterable<[string, { kind: 'file' | 'directory' }]>;
  }).entries()) {
    const path = prefix ? `${prefix}/${name}` : name;
    if (entry.kind === 'directory') {
      const child = await dir.getDirectoryHandle(name, { create: false });
      out.push(...(await snapshotPluginTree(child, path)));
    } else {
      const fh = await dir.getFileHandle(name, { create: false });
      const file = await fh.getFile();
      out.push({ path, bytes: new Uint8Array(await file.arrayBuffer()) });
    }
  }
  return out;
}

function normalizeIndex(raw: unknown): RuntimeInstalledIndex {
  if (!raw || typeof raw !== 'object') return { version: 1, plugins: [] };
  const record = raw as { version?: unknown; plugins?: unknown };
  if (record.version !== 1 || !Array.isArray(record.plugins)) return { version: 1, plugins: [] };
  const plugins = record.plugins.filter((item): item is RuntimeInstalledRecord => Boolean(
    item && typeof item === 'object'
    && validPluginId((item as RuntimeInstalledRecord).id)
    && (item as RuntimeInstalledRecord).manifest
    && typeof (item as RuntimeInstalledRecord).entry === 'string',
  ));
  return { version: 1, plugins };
}

async function readInstalledIndex(pluginsDir: FileSystemDirectoryHandle): Promise<RuntimeInstalledIndex> {
  try {
    const fh = await pluginsDir.getFileHandle('installed.json', { create: false });
    const text = await (await fh.getFile()).text();
    return normalizeIndex(JSON.parse(text));
  } catch (error) {
    if (isNotFoundError(error)) return { version: 1, plugins: [] };
    throw error;
  }
}

async function writeInstalledIndex(
  pluginsDir: FileSystemDirectoryHandle,
  index: RuntimeInstalledIndex,
  signal?: AbortSignal,
): Promise<void> {
  const bytes = new TextEncoder().encode(`${JSON.stringify(index, null, 2)}\n`);
  await writeBytes(pluginsDir, 'installed.json', bytes, signal);
}

/** Verified read-write store for zero-build compiled plugins under `<extRoot>/plugins/`. */
export function createPluginRuntimeDirectory({
  readHandle = defaultReadHandle,
  writeHandle = defaultWriteHandle,
  clearHandle = defaultClearHandle,
  pickDirectory = defaultPickDirectory,
  supported = defaultSupported,
  verifyDirectory = verifyInstallDirectory,
  runtime = globalThis.chrome?.runtime,
  now = () => new Date(),
}: RuntimeDirectoryOptions = {}) {
  let cached: FileSystemDirectoryHandle | null = null;
  let verifiedHandle: FileSystemDirectoryHandle | null = null;

  async function currentHandle(): Promise<FileSystemDirectoryHandle | null> {
    const stored = await readHandle().catch(() => null);
    if (stored) cached = stored;
    return stored ?? cached;
  }

  async function info(): Promise<RuntimeDirectoryInfo> {
    if (!supported()) {
      return { supported: false, configured: false, granted: false, permission: 'unsupported', name: '' };
    }
    const handle = await currentHandle();
    const permission = await permissionFor(handle, false);
    return {
      supported: true,
      configured: Boolean(handle),
      granted: permission === 'granted',
      permission,
      name: handle?.name || '',
    };
  }

  async function verifyRoot(handle: FileSystemDirectoryHandle): Promise<void> {
    if (verifiedHandle === handle) return;
    if (!runtime) throw new Error('当前环境缺少 chrome.runtime，无法核验扩展目录。');
    await verifyDirectory(handle, runtime);
    verifiedHandle = handle;
  }

  async function choose(): Promise<RuntimeDirectoryInfo> {
    if (!supported()) {
      throw new Error('当前浏览器不支持选择本地文件夹，请使用最新版 Chrome。');
    }
    const handle = await pickDirectory();
    const permission = await permissionFor(handle, true);
    if (permission !== 'granted') throw new Error('未获得所选扩展目录的读写权限。');
    await verifyRoot(handle);
    cached = handle;
    await writeHandle(handle);
    return { supported: true, configured: true, granted: true, permission, name: handle.name || 'dist' };
  }

  async function getExtensionRoot({ requestPermission = false }: { requestPermission?: boolean } = {}): Promise<FileSystemDirectoryHandle> {
    const handle = await currentHandle();
    if (!handle) throw new Error('尚未选择 Chrome 当前加载的 UNK AI 扩展目录。');
    const permission = await permissionFor(handle, requestPermission);
    if (permission !== 'granted') throw new Error('尚未获得扩展目录的读写权限，请重新授权。');
    await verifyRoot(handle);
    return handle;
  }

  async function ensureWriteAccess(): Promise<RuntimeWriteAccessResult> {
    let status = await info();
    if (!status.supported) {
      throw new Error('当前浏览器不支持读写扩展目录，请使用最新版 Chrome。');
    }
    if (status.granted) {
      try {
        await getExtensionRoot({ requestPermission: false });
        return { status: 'granted', info: status };
      } catch (error) {
        if (isAbortError(error)) return { status: 'cancelled', info: status };
        if (isUserGestureError(error)) return { status: 'needs-gesture', info: status };
        throw error;
      }
    }
    try {
      if (status.configured) {
        try {
          await getExtensionRoot({ requestPermission: true });
          status = await info();
          if (status.granted) return { status: 'granted', info: status };
        } catch (error) {
          if (isUserGestureError(error) || isAbortError(error)) throw error;
        }
      }
      status = await choose();
      return { status: status.granted ? 'granted' : 'cancelled', info: status };
    } catch (error) {
      if (isAbortError(error)) return { status: 'cancelled', info: status };
      if (isUserGestureError(error)) return { status: 'needs-gesture', info: status };
      throw error;
    }
  }

  async function installCompiledPlugin(
    parsed: ParsedPluginPackage,
    {
      allowOverwrite = false,
      source = 'zip',
      registryRepo,
      signal,
    }: { allowOverwrite?: boolean; source?: 'registry' | 'zip'; registryRepo?: string; signal?: AbortSignal } = {},
  ): Promise<InstallCompiledPluginResult> {
    signal?.throwIfAborted();
    if (parsed.format !== 'compiled') {
      throw new Error('仅支持安装预编译插件包。');
    }
    const { manifest, files, totalBytes, minHostVersion, entryFile } = parsed;
    const extRoot = await getExtensionRoot({ requestPermission: true });
    signal?.throwIfAborted();
    const pluginsDir = await extRoot.getDirectoryHandle('plugins', { create: true });
    signal?.throwIfAborted();

    const index = await readInstalledIndex(pluginsDir);
    const existingIndex = index.plugins.findIndex(item => item.id === manifest.id);
    if (existingIndex !== -1 && !allowOverwrite) {
      throw new Error(`插件「${manifest.name}」（${manifest.id}）已存在，请先删除旧版本后再导入。`);
    }

    let existedDir = false;
    let backupFiles: Array<{ path: string; bytes: Uint8Array }> = [];
    try {
      const existingDirHandle = await pluginsDir.getDirectoryHandle(manifest.id, { create: false });
      existedDir = true;
      if (!allowOverwrite) {
        throw new Error(`扩展目录中已存在 ${manifest.id}，请先删除后再安装。`);
      }
      backupFiles = await snapshotPluginTree(existingDirHandle);
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
    }

    if (existedDir) {
      await pluginsDir.removeEntry(manifest.id, { recursive: true });
    }
    const targetDir = await pluginsDir.getDirectoryHandle(manifest.id, { create: true });

    try {
      for (const [relativePath, bytes] of files) {
        signal?.throwIfAborted();
        await writeBytes(targetDir, relativePath, bytes, signal);
      }
      signal?.throwIfAborted();

      const nextRecord: RuntimeInstalledRecord = {
        id: manifest.id,
        manifest,
        entry: entryFile,
        ...(manifest.manual ? { manual: manifest.manual } : {}),
        ...(minHostVersion ? { minHostVersion } : {}),
        installedAt: now().toISOString(),
        source,
        ...(registryRepo ? { registryRepo } : {}),
      };
      const nextPlugins = index.plugins.filter(item => item.id !== manifest.id);
      nextPlugins.push(nextRecord);
      nextPlugins.sort((a, b) => a.id.localeCompare(b.id));
      await writeInstalledIndex(pluginsDir, { version: 1, plugins: nextPlugins }, signal);
    } catch (error) {
      await pluginsDir.removeEntry(manifest.id, { recursive: true }).catch(() => {});
      if (existedDir && backupFiles.length) {
        try {
          const restoreDir = await pluginsDir.getDirectoryHandle(manifest.id, { create: true });
          for (const item of backupFiles) {
            await writeBytes(restoreDir, item.path, item.bytes);
          }
        } catch {
          /* Best-effort directory restore after failed write. */
        }
      }
      throw error;
    }

    return {
      manifest,
      fileCount: files.size,
      totalBytes,
      relativePath: `plugins/${manifest.id}`,
      upgraded: existingIndex !== -1,
    };
  }

  async function removeCompiledPlugin(
    id: string,
    { requestPermission = false, signal }: { requestPermission?: boolean; signal?: AbortSignal } = {},
  ): Promise<{ removed: boolean }> {
    if (!validPluginId(id)) throw new Error('插件标识无效，无法卸载。');
    signal?.throwIfAborted();
    const extRoot = await getExtensionRoot({ requestPermission });
    signal?.throwIfAborted();
    let pluginsDir: FileSystemDirectoryHandle;
    try {
      pluginsDir = await extRoot.getDirectoryHandle('plugins', { create: false });
    } catch (error) {
      if (isNotFoundError(error)) return { removed: false };
      throw error;
    }

    let removed = false;
    try {
      await pluginsDir.removeEntry(id, { recursive: true });
      removed = true;
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
    }

    const index = await readInstalledIndex(pluginsDir);
    const nextPlugins = index.plugins.filter(item => item.id !== id);
    if (nextPlugins.length !== index.plugins.length) {
      await writeInstalledIndex(pluginsDir, { version: 1, plugins: nextPlugins }, signal);
      removed = true;
    }
    return { removed };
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
    const extRoot = await getExtensionRoot({ requestPermission });
    let sub: FileSystemDirectoryHandle;
    try {
      const pluginsDir = await extRoot.getDirectoryHandle('plugins', { create: false });
      sub = await pluginsDir.getDirectoryHandle(id, { create: false });
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
    const candidates = relativePath ? [relativePath] : ['MANUAL.md', 'manual.md', 'README.md', 'readme.md'];
    for (const candidate of candidates) {
      try {
        const parts = candidate.split('/');
        let dir = sub;
        for (const seg of parts.slice(0, -1)) {
          dir = await dir.getDirectoryHandle(seg, { create: false });
        }
        const fh = await dir.getFileHandle(parts.at(-1)!, { create: false });
        const file = await fh.getFile();
        if (file.size > MAX_MANUAL_BYTES) throw new Error(`操作手册不能超过 ${Math.round(MAX_MANUAL_BYTES / 1024)} KiB。`);
        return {
          relativePath: `plugins/${id}/${candidate}`,
          content: normalizeManualText(await file.text()),
        };
      } catch (error) {
        if (!isNotFoundError(error)) throw error;
      }
    }
    return null;
  }

  async function listInstalled({ requestPermission = false }: { requestPermission?: boolean } = {}): Promise<RuntimeInstalledRecord[]> {
    const extRoot = await getExtensionRoot({ requestPermission });
    try {
      const pluginsDir = await extRoot.getDirectoryHandle('plugins', { create: false });
      const index = await readInstalledIndex(pluginsDir);
      return index.plugins;
    } catch (error) {
      if (isNotFoundError(error)) return [];
      throw error;
    }
  }

  async function clearBinding(): Promise<void> {
    cached = null;
    verifiedHandle = null;
    await clearHandle();
  }

  return Object.freeze({
    info,
    choose,
    ensureWriteAccess,
    installCompiledPlugin,
    removeCompiledPlugin,
    readPluginManual,
    listInstalled,
    clearBinding,
  });
}

export type PluginRuntimeDirectory = ReturnType<typeof createPluginRuntimeDirectory>;
