import type { PluginManifest, PluginPermission, PluginStorageUsage } from '../../../types/plugin-sdk.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { validPluginId } from './plugin-context.ts';
import { createPluginRecordStore, PLUGIN_RECORD_LIMIT } from './plugin-record-store.ts';

export type PluginSettings = {
  version: 1;
  enabled: boolean;
  grants: PluginPermission[];
  removed?: boolean;
  removedAt?: number;
};
type Storage = Pick<chrome.storage.StorageArea, 'get' | 'set' | 'remove'>;
type StoredData = { version?: number; values?: Record<string, unknown> };
export const PLUGIN_DATA_LIMIT_BYTES = 65536;
export const PLUGIN_RESTORE_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
export const settingsKey = (id: string) => 'unkPluginSettings:' + id;
export const dataKey = (id: string) => 'unkPluginData:' + id;
const encoder = new TextEncoder();

export function isRestorableRemoved(settings: Pick<PluginSettings, 'removed' | 'removedAt'> | null | undefined, now = Date.now()): boolean {
  if (!settings?.removed || typeof settings.removedAt !== 'number' || !Number.isFinite(settings.removedAt) || settings.removedAt <= 0) {
    return false;
  }
  return now >= settings.removedAt && now - settings.removedAt < PLUGIN_RESTORE_WINDOW_MS;
}

export function formatRemainingRestoreTime(removedAt: number, now = Date.now()): string {
  const remainingMs = Math.max(0, PLUGIN_RESTORE_WINDOW_MS - (now - removedAt));
  if (remainingMs < 60 * 60 * 1000) return '不足 1 小时';
  return `${Math.ceil(remainingMs / (60 * 60 * 1000))} 小时`;
}

function validStoredData(raw: unknown): Record<string, unknown> | undefined {
  if (raw === undefined) return {};
  const record = raw as StoredData | null;
  if (record?.version !== 1 || !record.values || typeof record.values !== 'object' || Array.isArray(record.values)) {
    return undefined;
  }
  return record.values;
}

function summarizeStoredData(raw: unknown): PluginStorageUsage {
  if (raw === undefined) {
    return { usedBytes: 0, maxBytes: PLUGIN_DATA_LIMIT_BYTES, draftCount: 0, preferenceCount: 0 };
  }
  const values = validStoredData(raw);
  const usedBytes = encoder.encode(JSON.stringify(raw)).length;
  if (!values) {
    return { usedBytes, maxBytes: PLUGIN_DATA_LIMIT_BYTES, draftCount: 0, preferenceCount: 0, corrupted: true };
  }
  let draftCount = 0;
  let preferenceCount = 0;
  for (const key of Object.keys(values)) {
    if (key.startsWith('draft:')) draftCount++;
    else preferenceCount++;
  }
  return { usedBytes, maxBytes: PLUGIN_DATA_LIMIT_BYTES, draftCount, preferenceCount };
}
export function readPluginSettings(m: PluginManifest, raw: unknown): PluginSettings {
  if (raw === undefined) return { version: 1, enabled: true, grants: [...m.permissions] };
  const record = raw as Partial<PluginSettings> | null;
  if (record?.version !== 1 || typeof record.enabled !== 'boolean' || !Array.isArray(record.grants)
    || (record.removed !== undefined && typeof record.removed !== 'boolean')
    || (record.removedAt !== undefined && (typeof record.removedAt !== 'number' || !Number.isFinite(record.removedAt) || record.removedAt < 0))) {
    throw new Error('插件配置版本不兼容，已保留原数据。');
  }
  if (record.removed) {
    return {
      version: 1,
      enabled: false,
      grants: [],
      removed: true,
      ...(record.removedAt !== undefined ? { removedAt: record.removedAt } : {}),
    };
  }
  return { version: 1, enabled: record.enabled, grants: m.permissions.filter(p => record.grants!.includes(p)) };
}

export function createPluginStore(storage: Storage, locks?: Pick<LockManager, 'request'>) {
  const records = createPluginRecordStore();
  const bound = <T>(pending: Promise<T>, signal?: AbortSignal) =>
    awaitWithTimeout(pending, { timeoutMs: 5000, signal, message: '插件存储超时，请重新核对。' });
  const queues = new Map<string, Promise<unknown>>();
  function serial<T>(name: string, signal: AbortSignal, operation: () => Promise<T>) {
    const perform = () => { signal.throwIfAborted(); return operation(); };
    const pending = (queues.get(name) ?? Promise.resolve()).catch(() => {}).then(() =>
      locks ? locks.request(name, { signal }, perform) : perform());
    queues.set(name, pending);
    const release = () => { if (queues.get(name) === pending) queues.delete(name); };
    void pending.then(release, release);
    return bound(pending, signal);
  }
  async function settings(manifest: PluginManifest) {
    const key = settingsKey(manifest.id);
    return readPluginSettings(manifest, (await bound(storage.get(key)))[key]);
  }
  function configure(manifest: PluginManifest, change: (value: PluginSettings) => void) {
    const name = settingsKey(manifest.id);
    const signal = AbortSignal.timeout(5000);
    return serial(name, signal, async () => {
      const value = await settings(manifest);
      change(value);
      signal.throwIfAborted();
      await storage.set({ [name]: readPluginSettings(manifest, value) });
    });
  }
  async function markRemoved(id: string, removedAt = Date.now()): Promise<void> {
    if (!validPluginId(id)) throw new Error('插件标识无效。');
    if (typeof removedAt !== 'number' || !Number.isFinite(removedAt) || removedAt < 0) {
      throw new Error('移除时间无效。');
    }
    const name = settingsKey(id);
    const signal = AbortSignal.timeout(5000);
    await serial(name, signal, async () => {
      signal.throwIfAborted();
      await storage.set({ [name]: { version: 1, enabled: false, grants: [], removed: true, removedAt } satisfies PluginSettings });
    });
  }
  // Read inside the same lock as the write. An old dialog cannot act on a
  // later deletion of this plugin, or undo a purge from another window.
  function resolveRemoval(manifest: PluginManifest, removedAt: number, action: 'restore-bundled' | 'purge-removed',
    now: () => number, owner: AbortSignal): Promise<boolean> {
    const name = settingsKey(manifest.id);
    const signal = AbortSignal.any([owner, AbortSignal.timeout(5000)]);
    return serial(name, signal, async () => {
      const current = readPluginSettings(manifest, (await storage.get(name))[name]);
      signal.throwIfAborted();
      if (current.removedAt !== removedAt || !isRestorableRemoved(current, now())) return false;
      if (action === 'restore-bundled') await storage.remove(name);
      else await storage.set({ [name]: { ...current, removedAt: 0 } });
      return true;
    });
  }
  async function removeSettings(id: string): Promise<void> {
    if (!validPluginId(id)) throw new Error('插件标识无效。');
    const name = settingsKey(id);
    const signal = AbortSignal.timeout(5000);
    await serial(name, signal, async () => {
      signal.throwIfAborted();
      await storage.remove(name);
    });
  }
  async function inspect(id: string): Promise<PluginStorageUsage> {
    if (!validPluginId(id)) throw new Error('插件标识无效。');
    const name = dataKey(id);
    const raw = (await bound(storage.get(name)))[name];
    const usage = summarizeStoredData(raw);
    const recordBytes = await records.bytes(id, AbortSignal.timeout(5000));
    return recordBytes ? { ...usage, recordBytes, recordMaxBytes: PLUGIN_RECORD_LIMIT } : usage;
  }
  function scoped(id: string, owner: AbortSignal) {
    if (!validPluginId(id)) throw new Error('插件标识无效。');
    const name = dataKey(id);
    function clear(includeRecords: boolean) {
      const signal = AbortSignal.any([owner, AbortSignal.timeout(5000)]);
      return serial(name, signal, async () => {
        await storage.remove(name);
        if (includeRecords) await records.clear(id, signal);
      });
    }
    function access(key: string, action: 'read' | 'set' | 'remove', value?: unknown, verifyDraft?: () => void,
      condition?: { expected: unknown }) {
      if (!verifyDraft && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(key)) throw new Error('插件存储键无效。');
      const signal = AbortSignal.any([owner, AbortSignal.timeout(5000)]);
      return serial(name, signal, async () => {
        verifyDraft?.();
        const raw = (await storage.get(name))[name];
        signal.throwIfAborted();
        verifyDraft?.();
        const stored = validStoredData(raw);
        if (!stored) throw new Error('插件数据版本不兼容，已保留原数据。');
        const values = { ...stored };
        if (action === 'read') return Object.hasOwn(values, key) ? structuredClone(values[key]) : undefined;
        // Recheck the preview while holding the plugin's Web Lock, including the first write.
        if (condition && JSON.stringify(values[key]) !== JSON.stringify(condition.expected)) {
          throw new Error('本机草稿已变化，请重新查看。');
        }
        if (action === 'remove') delete values[key];
        else values[key] = value;
        const serialized = JSON.stringify({ version: 1, values });
        if (encoder.encode(serialized).length > PLUGIN_DATA_LIMIT_BYTES) throw new Error('插件偏好和草稿合计上限为 64 KiB，请精简或移除不用的草稿。');
        await storage.set({ [name]: JSON.parse(serialized) });
        verifyDraft?.();
      });
    }
    return {
      // The colon separates host-managed drafts from all legal preference keys.
      draft: (ownerKey: string, verify: () => void, action: 'read' | 'set' | 'remove', value?: unknown, condition?: { expected: unknown }) =>
        access('draft:' + ownerKey, action, structuredClone(value), verify, structuredClone(condition)),
      get: (key: string) => access(key, 'read'),
      loadRecords: (signal: AbortSignal) => records.load(id, AbortSignal.any([owner, signal])),
      saveRecords: (expected: string | null, value: unknown, signal: AbortSignal) =>
        serial(name, signal, async () => records.save(id, expected, value, AbortSignal.any([owner, signal]))),
      async set(key: string, value: unknown) { await access(key, 'set', structuredClone(value)); },
      async remove(key: string) { await access(key, 'remove'); },
      clearPreferences: () => clear(false),
      clear: () => clear(true),
      usage: (): Promise<PluginStorageUsage> => {
        const signal = AbortSignal.any([owner, AbortSignal.timeout(5000)]);
        return serial(name, signal, async () => summarizeStoredData((await storage.get(name))[name]));
      },
      listKeys: (): Promise<string[]> => {
        const signal = AbortSignal.any([owner, AbortSignal.timeout(5000)]);
        return serial(name, signal, async () => {
          const stored = validStoredData((await storage.get(name))[name]);
          if (!stored) throw new Error('插件数据版本不兼容，已保留原数据。');
          return Object.keys(stored).filter(key => !key.startsWith('draft:'));
        });
      },
    };
  }
  return { settings, configure, markRemoved, resolveRemoval, removeSettings, inspect, scoped };
}
export type PluginStore = ReturnType<typeof createPluginStore>;
