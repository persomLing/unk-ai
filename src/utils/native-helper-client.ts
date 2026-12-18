import type { ConversationDirectoryHandle, IterableDirectoryHandle } from './local-directory.ts';

export const NATIVE_HELPER_HOST_NAME = 'com.unkai.helper';

const PROBE_TIMEOUT_MS = 2500;
const REQUEST_TIMEOUT_MS = 15000;
const NEGATIVE_CACHE_TTL_MS = 5000;
const READ_CHUNK_BYTES = 512 * 1024;
const SMALL_WRITE_LIMIT = 384 * 1024;
const BASE64_SLICE_BYTES = 32 * 1024;

export interface NativeHelperStatus {
  connected: true;
  helperVersion: string;
  installRoot: string;
  extensionDir: string;
  dataDir: string;
  installedVersion: string | null;
}

export type NativeHelperScope = 'data' | 'extension';

export interface NativeHelperPort {
  postMessage(message: unknown): void;
  disconnect?(): void;
  onMessage: {
    addListener(cb: (message: unknown) => void): void;
    removeListener(cb: (message: unknown) => void): void;
  };
  onDisconnect: {
    addListener(cb: () => void): void;
    removeListener(cb: () => void): void;
  };
}

export interface NativeHelperTransport {
  connect(hostName: string): NativeHelperPort | null;
  lastErrorMessage?(): string | undefined;
}

export interface NativeHelperClient {
  probe(options?: { force?: boolean }): Promise<NativeHelperStatus | null>;
  request<T = unknown>(payload: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  openFolder(scope: NativeHelperScope | 'root'): Promise<void>;
  disconnect(): void;
}

interface NativeRpcSuccess {
  id: number | string;
  ok: true;
  data: unknown;
}

interface NativeRpcFailure {
  id: number | string;
  ok: false;
  error?: { code?: string; message?: string };
}

type NativeRpcResponse = NativeRpcSuccess | NativeRpcFailure;

interface PendingCall {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const HELPER_ENTRY_TAG = Symbol('unkAiNativeHelperEntry');

interface HelperEntryIdentity {
  root: string;
  scope: NativeHelperScope;
  path: string;
  kind: 'file' | 'directory';
}

class NativeHelperRpcError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'NativeHelperRpcError';
    this.code = code;
  }
}

function mapNativeError(error: unknown): Error {
  if (error instanceof NativeHelperRpcError) {
    if (error.code === 'NOT_FOUND') return new DOMException(error.message, 'NotFoundError');
    if (error.code === 'PERMISSION') return new DOMException(error.message, 'NotAllowedError');
    return new Error(error.message);
  }
  return error instanceof Error ? error : new Error(String(error));
}

function encodeBase64(bytes: Uint8Array): string {
  if (!bytes.byteLength) return '';
  let binary = '';
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_SLICE_BYTES) {
    const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + BASE64_SLICE_BYTES));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  if (!base64) return new Uint8Array(new ArrayBuffer(0));
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function toBytes(data: FileSystemWriteChunkType): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof data === 'string') {
    const encoded = new TextEncoder().encode(data);
    const buffer = new ArrayBuffer(encoded.byteLength);
    const out = new Uint8Array(buffer);
    out.set(encoded);
    return out;
  }
  if (data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer());
  }
  if (data instanceof ArrayBuffer) {
    const buffer = new ArrayBuffer(data.byteLength);
    const out = new Uint8Array(buffer);
    out.set(new Uint8Array(data));
    return out;
  }
  if (ArrayBuffer.isView(data)) {
    const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const buffer = new ArrayBuffer(view.byteLength);
    const out = new Uint8Array(buffer);
    out.set(view);
    return out;
  }
  if (data && typeof data === 'object' && 'type' in data && data.type === 'write' && 'data' in data && data.data !== undefined && data.data !== null) {
    return toBytes(data.data);
  }
  throw new Error('不支持的文件写入数据类型。');
}

function defaultTransport(): NativeHelperTransport {
  return {
    connect(hostName: string): NativeHelperPort | null {
      const connectNative = globalThis.chrome?.runtime?.connectNative;
      if (typeof connectNative !== 'function') return null;
      try {
        return connectNative(hostName) as unknown as NativeHelperPort;
      } catch {
        return null;
      }
    },
    lastErrorMessage(): string | undefined {
      return globalThis.chrome?.runtime?.lastError?.message;
    },
  };
}

/** Create a Native Messaging client backed by chrome.runtime.connectNative or a custom transport. */
export function createNativeHelperClient(
  transport: NativeHelperTransport = defaultTransport(),
): NativeHelperClient {
  let port: NativeHelperPort | null = null;
  let nextId = 1;
  const pending = new Map<string, PendingCall>();
  let cachedStatus: NativeHelperStatus | null = null;
  let negativeUntil = 0;
  let probing: Promise<NativeHelperStatus | null> | null = null;

  function cleanupPort(reason = '本机助手连接已断开。') {
    const active = port;
    port = null;
    if (active) {
      active.onMessage.removeListener(onMessage);
      active.onDisconnect.removeListener(onDisconnect);
      try { active.disconnect?.(); } catch { /* ignore */ }
    }
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pending.delete(id);
    }
  }

  function onMessage(raw: unknown) {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Partial<NativeRpcResponse>;
    const key = String(msg.id ?? '');
    const entry = pending.get(key);
    if (!entry) return;
    pending.delete(key);
    clearTimeout(entry.timer);
    if (msg.ok) {
      entry.resolve((msg as NativeRpcSuccess).data);
    } else {
      const err = (msg as NativeRpcFailure).error;
      entry.reject(new NativeHelperRpcError(err?.code || 'IO', err?.message || '本机助手执行失败。'));
    }
  }

  function onDisconnect() {
    const lastErr = transport.lastErrorMessage?.();
    cachedStatus = null;
    cleanupPort(lastErr || '本机助手未安装或已退出。');
  }

  function ensurePort(): NativeHelperPort {
    if (port) return port;
    const nextPort = transport.connect(NATIVE_HELPER_HOST_NAME);
    if (!nextPort) {
      throw new Error('当前环境不支持连接本机助手。');
    }
    nextPort.onMessage.addListener(onMessage);
    nextPort.onDisconnect.addListener(onDisconnect);
    port = nextPort;
    return nextPort;
  }

  function request<T = unknown>(payload: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    let activePort: NativeHelperPort;
    try {
      activePort = ensurePort();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const id = nextId++;
    const key = String(id);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(new DOMException('等待本机助手响应超时。', 'TimeoutError'));
      }, timeoutMs);
      pending.set(key, {
        resolve: value => resolve(value as T),
        reject,
        timer,
      });
      try {
        activePort.postMessage({ ...payload, id });
      } catch (error) {
        pending.delete(key);
        clearTimeout(timer);
        cleanupPort();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async function probe({ force = false }: { force?: boolean } = {}): Promise<NativeHelperStatus | null> {
    if (!force) {
      if (cachedStatus) return cachedStatus;
      if (Date.now() < negativeUntil) return null;
      if (probing) return probing;
    }
    const run = (async () => {
      try {
        const res = await request<NativeHelperStatus>({ action: 'status' }, PROBE_TIMEOUT_MS);
        if (res && res.connected && res.extensionDir && res.dataDir) {
          cachedStatus = res;
          negativeUntil = 0;
          return res;
        }
      } catch {
        /* Helper is absent or not yet configured; callers fall back to browser directory handles. */
      }
      cachedStatus = null;
      negativeUntil = Date.now() + NEGATIVE_CACHE_TTL_MS;
      return null;
    })();
    probing = run;
    try {
      return await run;
    } finally {
      if (probing === run) probing = null;
    }
  }

  async function openFolder(scope: NativeHelperScope | 'root'): Promise<void> {
    await request({ action: 'openFolder', scope });
  }

  function disconnect(): void {
    cachedStatus = null;
    negativeUntil = 0;
    cleanupPort('本机助手连接已关闭。');
  }

  return {
    probe,
    request,
    openFolder,
    disconnect,
  };
}

let activeClient: NativeHelperClient = createNativeHelperClient();

export function setNativeHelperClientForTests(client: NativeHelperClient | null): void {
  activeClient.disconnect();
  activeClient = client ?? createNativeHelperClient();
}

export function resetNativeHelperCacheForTests(): void {
  activeClient.disconnect();
}

export function probeNativeHelper(options?: { force?: boolean }): Promise<NativeHelperStatus | null> {
  return activeClient.probe(options);
}

export function openNativeHelperFolder(scope: NativeHelperScope | 'root'): Promise<void> {
  return activeClient.openFolder(scope);
}

function joinPath(base: string, child: string): string {
  if (!child || child.includes('/') || child.includes('\\') || child === '.' || child === '..') {
    throw new DOMException('路径名无效。', 'TypeError');
  }
  return base ? `${base}/${child}` : child;
}

function entryTagOf(value: unknown): HelperEntryIdentity | null {
  if (!value || typeof value !== 'object') return null;
  return (value as { [HELPER_ENTRY_TAG]?: HelperEntryIdentity })[HELPER_ENTRY_TAG] ?? null;
}

// Browser directory handles already support structured cloning. Native RPC
// proxies must cross IndexedDB as data only and stay bound to their original root.
interface NativeDataTarget { kind: 'unk-native-data'; version: 1; root: string }
type StoredDirectory = NativeDataTarget | ConversationDirectoryHandle | null;

export function storeDirectoryTarget(handle: ConversationDirectoryHandle | null): StoredDirectory {
  const tag = entryTagOf(handle);
  if (!tag) return handle;
  if (tag.scope !== 'data' || tag.kind !== 'directory' || tag.path || !tag.root) throw new Error('无效的会话目录。');
  return { kind: 'unk-native-data', version: 1, root: tag.root };
}

export function restoreDirectoryTarget(value: StoredDirectory | undefined): ConversationDirectoryHandle | null {
  if (!value || value.kind !== 'unk-native-data') return value ?? null;
  if (value.version !== 1 || typeof value.root !== 'string' || !value.root) throw new Error('无法识别原会话目录。');
  return createNativeDirectoryHandle('data', value.root);
}

function createNativeFileHandle(
  client: NativeHelperClient,
  root: string,
  scope: NativeHelperScope,
  relPath: string,
  name: string,
): FileSystemFileHandle {
  const identity: HelperEntryIdentity = { root, scope, path: relPath, kind: 'file' };

  async function readAllBytes(): Promise<Uint8Array<ArrayBuffer>> {
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let offset = 0;
    let total = 0;
    while (true) {
      const part = await client.request<{ size: number; dataBase64: string; eof: boolean }>({
        action: 'fs.readChunk',
        scope,
        path: relPath,
        offset,
        length: READ_CHUNK_BYTES,
      }).catch(err => { throw mapNativeError(err); });
      const bytes = decodeBase64(part.dataBase64 || '');
      chunks.push(bytes);
      total += bytes.byteLength;
      offset += bytes.byteLength;
      if (part.eof || bytes.byteLength === 0) break;
    }
    const merged = new Uint8Array(new ArrayBuffer(total));
    let cursor = 0;
    for (const chunk of chunks) {
      merged.set(chunk, cursor);
      cursor += chunk.byteLength;
    }
    return merged;
  }

  const handle = {
    kind: 'file' as const,
    name,
    [HELPER_ENTRY_TAG]: identity,
    async isSameEntry(other: FileSystemHandle): Promise<boolean> {
      const otherTag = entryTagOf(other);
      return Boolean(otherTag && otherTag.root === identity.root && otherTag.kind === identity.kind && otherTag.scope === identity.scope && otherTag.path === identity.path);
    },
    async queryPermission(): Promise<PermissionState> {
      return 'granted';
    },
    async requestPermission(): Promise<PermissionState> {
      return 'granted';
    },
    async getFile(): Promise<File> {
      const bytes = await readAllBytes();
      const textDecoder = new TextDecoder();
      return {
        name,
        size: bytes.byteLength,
        type: '',
        lastModified: Date.now(),
        async text() {
          return textDecoder.decode(bytes);
        },
        async arrayBuffer() {
          return bytes.buffer.slice(0);
        },
        slice(start?: number, end?: number, contentType?: string) {
          return new Blob([bytes], { type: contentType }).slice(start, end, contentType);
        },
        stream() {
          return new Blob([bytes]).stream();
        },
        bytes() {
          return Promise.resolve(new Uint8Array(bytes));
        },
      } as unknown as File;
    },
    async createWritable(_options?: FileSystemCreateWritableOptions): Promise<FileSystemWritableFileStream> {
      const buffered: Uint8Array<ArrayBuffer>[] = [];
      let totalSize = 0;
      let writeId: string | null = null;
      let closed = false;

      async function flushBufferedAsSession() {
        const started = await client.request<{ writeId: string }>({
          action: 'fs.writeBegin',
          scope,
          path: relPath,
        }).catch(err => { throw mapNativeError(err); });
        writeId = started.writeId;
        for (const chunk of buffered.splice(0, buffered.length)) {
          await client.request({
            action: 'fs.writeChunk',
            writeId,
            dataBase64: encodeBase64(chunk),
          }).catch(err => { throw mapNativeError(err); });
        }
      }

      return {
        locked: false,
        async write(data: FileSystemWriteChunkType) {
          if (closed) throw new Error('写入流已关闭。');
          const bytes = await toBytes(data);
          totalSize += bytes.byteLength;
          if (!writeId && totalSize <= SMALL_WRITE_LIMIT) {
            buffered.push(bytes);
            return;
          }
          if (!writeId) {
            await flushBufferedAsSession();
          }
          for (let offset = 0; offset < bytes.byteLength; offset += READ_CHUNK_BYTES) {
            const part = bytes.subarray(offset, Math.min(bytes.byteLength, offset + READ_CHUNK_BYTES));
            await client.request({
              action: 'fs.writeChunk',
              writeId,
              dataBase64: encodeBase64(part),
            }).catch(err => { throw mapNativeError(err); });
          }
        },
        async close() {
          if (closed) return;
          closed = true;
          if (writeId) {
            const activeWriteId = writeId;
            writeId = null;
            await client.request({
              action: 'fs.writeCommit',
              writeId: activeWriteId,
            }).catch(err => { throw mapNativeError(err); });
            return;
          }
          const merged = new Uint8Array(new ArrayBuffer(totalSize));
          let cursor = 0;
          for (const part of buffered) {
            merged.set(part, cursor);
            cursor += part.byteLength;
          }
          await client.request({
            action: 'fs.writeAll',
            scope,
            path: relPath,
            dataBase64: encodeBase64(merged),
          }).catch(err => { throw mapNativeError(err); });
        },
        async abort() {
          if (closed) return;
          closed = true;
          buffered.length = 0;
          if (writeId) {
            const activeWriteId = writeId;
            writeId = null;
            await client.request({ action: 'fs.writeAbort', writeId: activeWriteId }).catch(() => {});
          }
        },
        async seek() {},
        async truncate() {},
        getWriter() {
          throw new Error('Unsupported');
        },
      } as unknown as FileSystemWritableFileStream;
    },
  };

  return handle as unknown as FileSystemFileHandle;
}

/** Build a virtual FileSystemDirectoryHandle proxied to the verified local helper sandbox. */
export function createNativeDirectoryHandle(
  scope: NativeHelperScope,
  displayName: string,
  client: NativeHelperClient = activeClient,
  relPath = '',
  name = displayName,
): ConversationDirectoryHandle & IterableDirectoryHandle {
  const identity: HelperEntryIdentity = { root: displayName, scope, path: relPath, kind: 'directory' };
  const transport = client;
  async function permission(): Promise<PermissionState> {
    const status = await transport.probe();
    return status && (scope === 'data' ? status.dataDir : status.extensionDir) === displayName ? 'granted' : 'denied';
  }
  if (!relPath) {
    // Descendants share the guard, including an open writer after a reconnect.
    client = { ...transport, async request<T>(payload: Record<string, unknown>, timeoutMs?: number) {
      if (await permission() !== 'granted') throw new DOMException('本机助手目录已变化，请恢复原目录。', 'NotAllowedError');
      return transport.request<T>(payload, timeoutMs);
    } };
  }

  const handle = {
    kind: 'directory' as const,
    name,
    [HELPER_ENTRY_TAG]: identity,
    async isSameEntry(other: FileSystemHandle): Promise<boolean> {
      const otherTag = entryTagOf(other);
      return Boolean(otherTag && otherTag.root === identity.root && otherTag.kind === identity.kind && otherTag.scope === identity.scope && otherTag.path === identity.path);
    },
    queryPermission: permission,
    requestPermission: permission,
    async getDirectoryHandle(childName: string, options?: FileSystemGetDirectoryOptions): Promise<FileSystemDirectoryHandle> {
      const nextPath = joinPath(relPath, childName);
      const st = await client.request<{ exists: boolean; kind: string | null }>({
        action: 'fs.stat',
        scope,
        path: nextPath,
      }).catch(err => { throw mapNativeError(err); });
      if (st.exists) {
        if (st.kind !== 'directory') throw new DOMException(`${childName} 不是目录。`, 'TypeMismatchError');
        return createNativeDirectoryHandle(scope, displayName, client, nextPath, childName);
      }
      if (!options?.create) {
        throw new DOMException(`${childName} 不存在。`, 'NotFoundError');
      }
      await client.request({
        action: 'fs.mkdir',
        scope,
        path: nextPath,
      }).catch(err => { throw mapNativeError(err); });
      return createNativeDirectoryHandle(scope, displayName, client, nextPath, childName);
    },
    async getFileHandle(childName: string, options?: FileSystemGetFileOptions): Promise<FileSystemFileHandle> {
      const nextPath = joinPath(relPath, childName);
      const st = await client.request<{ exists: boolean; kind: string | null }>({
        action: 'fs.stat',
        scope,
        path: nextPath,
      }).catch(err => { throw mapNativeError(err); });
      if (st.exists) {
        if (st.kind !== 'file') throw new DOMException(`${childName} 不是文件。`, 'TypeMismatchError');
        return createNativeFileHandle(client, displayName, scope, nextPath, childName);
      }
      if (!options?.create) {
        throw new DOMException(`${childName} 不存在。`, 'NotFoundError');
      }
      await client.request({
        action: 'fs.writeAll',
        scope,
        path: nextPath,
        dataBase64: '',
      }).catch(err => { throw mapNativeError(err); });
      return createNativeFileHandle(client, displayName, scope, nextPath, childName);
    },
    async removeEntry(childName: string, options?: FileSystemRemoveOptions): Promise<void> {
      const nextPath = joinPath(relPath, childName);
      await client.request({
        action: 'fs.remove',
        scope,
        path: nextPath,
        recursive: Boolean(options?.recursive),
      }).catch(err => { throw mapNativeError(err); });
    },
    async *entries(): AsyncIterable<[string, FileSystemHandle]> {
      const res = await client.request<{ entries: Array<{ name: string; kind: 'file' | 'directory' }> }>({
        action: 'fs.list',
        scope,
        path: relPath,
      }).catch(err => { throw mapNativeError(err); });
      for (const item of res.entries || []) {
        const nextPath = joinPath(relPath, item.name);
        if (item.kind === 'directory') {
          yield [item.name, createNativeDirectoryHandle(scope, displayName, client, nextPath, item.name)];
        } else {
          yield [item.name, createNativeFileHandle(client, displayName, scope, nextPath, item.name)];
        }
      }
    },
  };

  return handle as unknown as ConversationDirectoryHandle & IterableDirectoryHandle;
}
