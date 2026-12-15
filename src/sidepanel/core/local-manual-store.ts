import { awaitWithTimeout } from '../../utils/abortable.ts';
import { MAX_MANUAL_BYTES, normalizeManualText } from './manual-preview.ts';

export interface LocalManualFileHandle {
  readonly kind?: 'file';
  readonly name: string;
  queryPermission?(options: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'read' }): Promise<PermissionState>;
  getFile(): Promise<Pick<File, 'name' | 'size' | 'text'>>;
}

export interface LinkedManualRecord {
  key: string;
  fileName: string;
  handle?: LocalManualFileHandle;
  fallbackContent?: string;
  updatedAt: string;
}

export interface LinkedManualInfo {
  fileName: string;
  kind: 'handle' | 'snapshot';
}

interface LocalManualStoreOptions {
  readRecord?: (key: string) => Promise<LinkedManualRecord | null>;
  writeRecord?: (record: LinkedManualRecord) => Promise<void>;
  deleteRecord?: (key: string) => Promise<void>;
  pickFile?: () => Promise<LocalManualFileHandle>;
  supported?: () => boolean;
  now?: () => string;
}

const DB_NAME = 'unk-ai-local-manuals';
const DB_VERSION = 1;
const STORE_NAME = 'manuals';
const FILE_READ_TIMEOUT_MS = 5000;

type FilePickerGlobal = typeof globalThis & {
  showOpenFilePicker?: (options: {
    id: string;
    multiple: boolean;
    types: Array<{ description: string; accept: Record<string, string[]> }>;
  }) => Promise<LocalManualFileHandle[]>;
};

function indexedDbAvailable(): boolean {
  return typeof globalThis.indexedDB !== 'undefined';
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!indexedDbAvailable()) {
      reject(new Error('当前浏览器不支持保存本地操作手册句柄。'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开本地操作手册存储。'));
  });
}

async function defaultReadRecord(key: string): Promise<LinkedManualRecord | null> {
  if (!indexedDbAvailable()) return null;
  const db = await openDatabase();
  try {
    return await new Promise<LinkedManualRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve((req.result as LinkedManualRecord | undefined) ?? null);
      req.onerror = () => reject(req.error || new Error('无法读取已关联的本地手册。'));
    });
  } finally {
    db.close();
  }
}

async function defaultWriteRecord(record: LinkedManualRecord): Promise<void> {
  if (!indexedDbAvailable()) return;
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('保存本地手册关联已取消。'));
      tx.onerror = () => reject(tx.error || new Error('保存本地手册关联失败。'));
    });
  } finally {
    db.close();
  }
}

async function defaultDeleteRecord(key: string): Promise<void> {
  if (!indexedDbAvailable()) return;
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('解绑本地手册失败。'));
      tx.onerror = () => reject(tx.error || new Error('解绑本地手册失败。'));
    });
  } finally {
    db.close();
  }
}

function defaultSupported(): boolean {
  return typeof (globalThis as FilePickerGlobal).showOpenFilePicker === 'function';
}

async function defaultPickFile(): Promise<LocalManualFileHandle> {
  if (!defaultSupported()) {
    throw new Error('当前浏览器不支持选择本地文件句柄，请直接导入 .md 文件。');
  }
  const handles = await (globalThis as FilePickerGlobal).showOpenFilePicker!({
    id: 'unk-ai-local-manual',
    multiple: false,
    types: [{ description: 'Markdown 操作手册', accept: { 'text/markdown': ['.md', '.markdown'] } }],
  });
  const handle = handles?.[0];
  if (!handle) throw new DOMException('未选择操作手册文件。', 'AbortError');
  return handle;
}

async function readBoundedMarkdownFile(
  file: Pick<File, 'name' | 'size' | 'text'> | null | undefined,
  signal?: AbortSignal,
): Promise<{ fileName: string; content: string }> {
  if (!file || typeof file.text !== 'function' || typeof file.name !== 'string' || !/\.(?:md|markdown)$/i.test(file.name)) {
    throw new Error('请选择 Markdown 格式的操作手册（.md）。');
  }
  if (!Number.isFinite(file.size) || file.size < 1 || file.size > MAX_MANUAL_BYTES) {
    throw new Error(`操作手册必须非空且不超过 ${Math.round(MAX_MANUAL_BYTES / 1024)} KiB。`);
  }
  signal?.throwIfAborted();
  const raw = await awaitWithTimeout(Promise.resolve().then(() => {
    signal?.throwIfAborted();
    return file.text();
  }), { signal, timeoutMs: FILE_READ_TIMEOUT_MS, message: '读取操作手册超时，请重新选择文件。' });
  signal?.throwIfAborted();
  const content = normalizeManualText(raw);
  const fileName = file.name.split(/[\\/]/).at(-1) || file.name;
  return { fileName, content };
}

async function readPermissionFor(handle: LocalManualFileHandle, request = false): Promise<PermissionState> {
  if (typeof handle.queryPermission !== 'function') return 'granted';
  try {
    let state = await handle.queryPermission({ mode: 'read' });
    if (state === 'prompt' && request && typeof handle.requestPermission === 'function') {
      state = await handle.requestPermission({ mode: 'read' });
    }
    return state;
  } catch {
    return 'denied';
  }
}

/** Store persistent local Markdown manual references (file handle or bounded text snapshot) by item key. */
export function createLocalManualStore({
  readRecord = defaultReadRecord,
  writeRecord = defaultWriteRecord,
  deleteRecord = defaultDeleteRecord,
  pickFile = defaultPickFile,
  supported = defaultSupported,
  now = () => new Date().toISOString(),
}: LocalManualStoreOptions = {}) {
  const memoryCache = new Map<string, LinkedManualRecord>();

  async function loadRecord(key: string): Promise<LinkedManualRecord | null> {
    const stored = await readRecord(key).catch(() => null);
    if (stored) {
      memoryCache.set(key, stored);
      return stored;
    }
    return memoryCache.get(key) ?? null;
  }

  async function saveRecord(record: LinkedManualRecord): Promise<void> {
    memoryCache.set(record.key, record);
    await writeRecord(record);
  }

  return Object.freeze({
    supportsFilePicker(): boolean {
      return supported();
    },

    async getInfo(key: string): Promise<LinkedManualInfo | null> {
      const record = await loadRecord(key);
      if (!record) return null;
      return {
        fileName: record.fileName,
        kind: record.handle ? 'handle' : 'snapshot',
      };
    },

    async linkViaPicker(key: string, signal?: AbortSignal): Promise<{ fileName: string; content: string }> {
      signal?.throwIfAborted();
      const handle = await pickFile();
      signal?.throwIfAborted();
      const perm = await readPermissionFor(handle, true);
      if (perm !== 'granted') throw new Error('未获得操作手册文件的读取权限。');
      const file = await awaitWithTimeout(handle.getFile(), {
        signal,
        timeoutMs: FILE_READ_TIMEOUT_MS,
        message: '读取操作手册失败，请重试。',
      });
      const result = await readBoundedMarkdownFile(file, signal);
      await saveRecord({
        key,
        fileName: result.fileName,
        handle,
        updatedAt: now(),
      });
      return result;
    },

    async linkFromFile(
      key: string,
      file: Pick<File, 'name' | 'size' | 'text'> | null | undefined,
      signal?: AbortSignal,
    ): Promise<{ fileName: string; content: string }> {
      const result = await readBoundedMarkdownFile(file, signal);
      await saveRecord({
        key,
        fileName: result.fileName,
        fallbackContent: result.content,
        updatedAt: now(),
      });
      return result;
    },

    async readContent(
      key: string,
      { requestPermission = false, signal }: { requestPermission?: boolean; signal?: AbortSignal } = {},
    ): Promise<{ fileName: string; content: string } | null> {
      signal?.throwIfAborted();
      const record = await loadRecord(key);
      if (!record) return null;
      if (record.handle) {
        const perm = await readPermissionFor(record.handle, requestPermission);
        if (perm !== 'granted') {
          throw new Error(`需要授权读取本地操作手册「${record.fileName}」，请点击「更换手册」或重新授权。`);
        }
        const file = await awaitWithTimeout(record.handle.getFile(), {
          signal,
          timeoutMs: FILE_READ_TIMEOUT_MS,
          message: '读取操作手册超时，请重试。',
        });
        return readBoundedMarkdownFile(file, signal);
      }
      if (typeof record.fallbackContent === 'string') {
        return {
          fileName: record.fileName,
          content: normalizeManualText(record.fallbackContent),
        };
      }
      return null;
    },

    async unlink(key: string): Promise<void> {
      memoryCache.delete(key);
      await deleteRecord(key);
    },
  });
}

export type LocalManualStore = ReturnType<typeof createLocalManualStore>;
