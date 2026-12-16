import { awaitWithTimeout } from './abortable.ts';

export const EXTENSION_DIRECTORY_DB_NAME = 'unk-ai-plugin-install-directory';
export const EXTENSION_DIRECTORY_DB_VERSION = 1;
export const EXTENSION_DIRECTORY_STORE_NAME = 'handles';
export const EXTENSION_DIRECTORY_HANDLE_KEY = 'extension-root';
export const EXTENSION_DIRECTORY_PICKER_ID = 'unk-ai-extension-install-root';
export const EXTENSION_DIRECTORY_CHANGED_EVENT = 'unk-ai-extension-directory-changed';

const DB_TIMEOUT = { timeoutMs: 8000, message: '读取或保存扩展目录绑定超时。' };

export type ExtensionDirectoryPickerHost = {
  showDirectoryPicker?: (options: { id: string; mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
};

export interface ExtensionDirectoryStore {
  readHandle(): Promise<FileSystemDirectoryHandle | null>;
  writeHandle(handle: FileSystemDirectoryHandle): Promise<void>;
  clearHandle(): Promise<void>;
  queryPermission(handle: FileSystemDirectoryHandle | null, request?: boolean): Promise<PermissionState>;
}

type PermissionCapableHandle = FileSystemDirectoryHandle & {
  queryPermission?(options: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
};

function indexedDbAvailable(): boolean {
  return typeof globalThis.indexedDB !== 'undefined';
}

function notifyDirectoryChanged(): void {
  if (typeof Event === 'function' && typeof globalThis.dispatchEvent === 'function') {
    globalThis.dispatchEvent(new Event(EXTENSION_DIRECTORY_CHANGED_EVENT));
  }
}

function openDatabase(): Promise<IDBDatabase> {
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    if (!indexedDbAvailable()) {
      reject(new Error('当前浏览器不支持保存扩展目录句柄。'));
      return;
    }
    const request = indexedDB.open(EXTENSION_DIRECTORY_DB_NAME, EXTENSION_DIRECTORY_DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(EXTENSION_DIRECTORY_STORE_NAME)) {
        request.result.createObjectStore(EXTENSION_DIRECTORY_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开扩展目录存储。'));
  });
  return awaitWithTimeout(pending, DB_TIMEOUT);
}

/** Check whether the host provides a directory picker for read-write access. */
export function isExtensionDirectoryPickerSupported(
  host: ExtensionDirectoryPickerHost = globalThis as ExtensionDirectoryPickerHost,
): boolean {
  return typeof host.showDirectoryPicker === 'function';
}

/** Prompt the user to select the Chrome-loaded extension directory. */
export function pickExtensionDirectory(
  host: ExtensionDirectoryPickerHost = globalThis as ExtensionDirectoryPickerHost,
): Promise<FileSystemDirectoryHandle> {
  if (!isExtensionDirectoryPickerSupported(host)) {
    throw new Error('当前浏览器不支持选择本地文件夹，请使用最新版 Chrome。');
  }
  return host.showDirectoryPicker!({
    id: EXTENSION_DIRECTORY_PICKER_ID,
    mode: 'readwrite',
  });
}

/** Query and optionally request read-write permission on a saved directory handle. */
export async function queryExtensionDirectoryPermission(
  handle: FileSystemDirectoryHandle | null,
  request = false,
): Promise<PermissionState> {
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

/** Read the persisted extension root directory handle from IndexedDB. */
export async function readExtensionDirectoryHandle(): Promise<FileSystemDirectoryHandle | null> {
  if (!indexedDbAvailable()) return null;
  const db = await openDatabase();
  try {
    const pending = new Promise<FileSystemDirectoryHandle | null>((resolve, reject) => {
      const tx = db.transaction(EXTENSION_DIRECTORY_STORE_NAME, 'readonly');
      const req = tx.objectStore(EXTENSION_DIRECTORY_STORE_NAME).get(EXTENSION_DIRECTORY_HANDLE_KEY);
      req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle | undefined) ?? null);
      req.onerror = () => reject(req.error || new Error('无法读取已绑定的扩展目录。'));
    });
    return await awaitWithTimeout(pending, DB_TIMEOUT);
  } finally {
    db.close();
  }
}

/** Persist the verified extension root directory handle to IndexedDB. */
export async function writeExtensionDirectoryHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  const db = await openDatabase();
  try {
    const pending = new Promise<void>((resolve, reject) => {
      const tx = db.transaction(EXTENSION_DIRECTORY_STORE_NAME, 'readwrite');
      tx.objectStore(EXTENSION_DIRECTORY_STORE_NAME).put(handle, EXTENSION_DIRECTORY_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('保存扩展目录权限已取消。'));
      tx.onerror = () => reject(tx.error || new Error('无法保存扩展目录权限。'));
    });
    await awaitWithTimeout(pending, DB_TIMEOUT);
    notifyDirectoryChanged();
  } finally {
    db.close();
  }
}

/** Clear the persisted extension root directory handle from IndexedDB. */
export async function clearExtensionDirectoryHandle(): Promise<void> {
  if (!indexedDbAvailable()) return;
  const db = await openDatabase();
  try {
    const pending = new Promise<void>((resolve, reject) => {
      const tx = db.transaction(EXTENSION_DIRECTORY_STORE_NAME, 'readwrite');
      tx.objectStore(EXTENSION_DIRECTORY_STORE_NAME).delete(EXTENSION_DIRECTORY_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('清除扩展目录绑定失败。'));
      tx.onerror = () => reject(tx.error || new Error('清除扩展目录绑定失败。'));
    });
    await awaitWithTimeout(pending, DB_TIMEOUT);
    notifyDirectoryChanged();
  } finally {
    db.close();
  }
}

/** Create the default IndexedDB-backed extension directory store. */
export function createDefaultExtensionDirectoryStore(): ExtensionDirectoryStore {
  return {
    readHandle: readExtensionDirectoryHandle,
    writeHandle: writeExtensionDirectoryHandle,
    clearHandle: clearExtensionDirectoryHandle,
    queryPermission: queryExtensionDirectoryPermission,
  };
}
