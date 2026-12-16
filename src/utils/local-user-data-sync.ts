export const LOCAL_USER_DATA_FILENAME = 'user-data.json';
export const LOCAL_USER_DATA_VERSION = 1;
export const LOCAL_USER_DATA_LOCK = 'unk-ai-local-user-data';

export const LOCAL_USER_DATA_KEYS = [
  'messageBookmarks',
  'userMemories',
  'promptTemplates',
  'welcomeTopicPreferences',
  'importedSkills',
  'interfacePreferences',
  'theme',
  'nextExploration',
  'fundModeCompareBasket',
  'modelRatesV1',
  'requestUsageV1',
  'releaseMirrorSource',
] as const;

export type LocalUserDataKey = (typeof LOCAL_USER_DATA_KEYS)[number];

export interface LocalUserDataSnapshot {
  version: 1;
  updatedAt: string;
  keys: Partial<Record<LocalUserDataKey, unknown>>;
}

export interface LocalUserDataFileStore {
  read(): Promise<LocalUserDataSnapshot | null>;
  write(snapshot: LocalUserDataSnapshot): Promise<boolean>;
}

export interface LocalUserDataSyncResult {
  restoredKeys: LocalUserDataKey[];
  writtenToFile: boolean;
}

type StorageLike = Pick<chrome.storage.StorageArea, 'get' | 'set'>;
type StorageChangesLike = Pick<typeof chrome.storage.onChanged, 'addListener' | 'removeListener'>;

interface SyncOptions {
  storage?: StorageLike;
  locks?: Pick<LockManager, 'request'>;
  fileStore: LocalUserDataFileStore;
  preferFile?: boolean;
  now?: () => string;
}

interface WatcherOptions {
  storage?: StorageLike;
  storageChanges?: StorageChangesLike;
  locks?: Pick<LockManager, 'request'>;
  fileStore: LocalUserDataFileStore;
  debounceMs?: number;
  now?: () => string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidKeyValue(key: LocalUserDataKey, value: unknown): boolean {
  if (value === undefined) return false;
  switch (key) {
    case 'messageBookmarks':
      return isPlainObject(value) && value.version === 1 && Array.isArray(value.ids);
    case 'userMemories':
      return isPlainObject(value) && value.version === 1 && typeof value.enabled === 'boolean' && Array.isArray(value.items);
    case 'promptTemplates':
      return isPlainObject(value) && value.version === 1 && Array.isArray(value.items);
    case 'welcomeTopicPreferences':
      return isPlainObject(value) && value.version === 1 && Array.isArray(value.topics);
    case 'importedSkills':
      return isPlainObject(value) && value.schemaVersion === 1 && Number.isSafeInteger(value.revision) && (value.revision as number) >= 0 && Array.isArray(value.records);
    case 'interfacePreferences':
      return isPlainObject(value) && value.version === 1;
    case 'theme':
      return value === 'light' || value === 'dark';
    case 'nextExploration':
      return isPlainObject(value) && value.version === 1 && typeof value.enabled === 'boolean';
    case 'fundModeCompareBasket':
      return isPlainObject(value) && value.version === 1 && Array.isArray(value.items);
    case 'modelRatesV1':
      return isPlainObject(value);
    case 'requestUsageV1':
      return Array.isArray(value);
    case 'releaseMirrorSource':
      return value === 'gitee' || value === 'github';
  }
}

export function hasLocalUserDataKeyValue(key: LocalUserDataKey, value: unknown): boolean {
  if (!isValidKeyValue(key, value)) return false;
  const obj = isPlainObject(value) ? value : null;
  switch (key) {
    case 'messageBookmarks':
      return Array.isArray(obj?.ids) && obj.ids.length > 0;
    case 'userMemories':
      return Boolean(obj?.enabled) || (Array.isArray(obj?.items) && obj.items.length > 0);
    case 'promptTemplates':
      return Array.isArray(obj?.items) && obj.items.length > 0;
    case 'welcomeTopicPreferences':
      return Array.isArray(obj?.topics) && obj.topics.length > 0;
    case 'importedSkills':
      return Array.isArray(obj?.records) && obj.records.length > 0;
    case 'interfacePreferences':
      return isPlainObject(value) && value.version === 1;
    case 'theme':
      return value === 'light' || value === 'dark';
    case 'nextExploration':
      return isPlainObject(value) && value.version === 1 && typeof value.enabled === 'boolean';
    case 'fundModeCompareBasket':
      return Array.isArray(obj?.items) && obj.items.length > 0;
    case 'modelRatesV1':
      return isPlainObject(value) && Object.keys(value).length > 0;
    case 'requestUsageV1':
      return Array.isArray(value) && value.length > 0;
    case 'releaseMirrorSource':
      return value === 'gitee' || value === 'github';
  }
}

export function normalizeLocalUserDataSnapshot(raw: unknown): LocalUserDataSnapshot {
  if (!isPlainObject(raw)) {
    throw new Error('本机用户数据文件格式无效。');
  }
  if (raw.version !== LOCAL_USER_DATA_VERSION) {
    throw new Error('本机用户数据文件版本不受支持。');
  }
  if (!isPlainObject(raw.keys)) {
    throw new Error('本机用户数据缺少 keys 字段。');
  }
  const keys: Partial<Record<LocalUserDataKey, unknown>> = {};
  for (const key of LOCAL_USER_DATA_KEYS) {
    if (!Object.hasOwn(raw.keys, key)) continue;
    const candidate = raw.keys[key];
    if (isValidKeyValue(key, candidate)) {
      keys[key] = structuredClone(candidate);
    }
  }
  return {
    version: LOCAL_USER_DATA_VERSION,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : '',
    keys,
  };
}

interface UsageRowLike {
  runId: string;
  requestId: string;
  at: number;
}

function isUsageRowLike(value: unknown): value is UsageRowLike {
  if (!isPlainObject(value)) return false;
  return typeof value.runId === 'string'
    && typeof value.requestId === 'string'
    && typeof value.at === 'number'
    && Number.isFinite(value.at);
}

function mergeUsageLedgerRows(browserValue: unknown, fileValue: unknown): unknown[] {
  const seen = new Map<string, UsageRowLike>();
  for (const source of [browserValue, fileValue]) {
    if (!Array.isArray(source)) continue;
    for (const row of source) {
      if (!isUsageRowLike(row)) continue;
      const dedupeKey = `${row.runId}\0${row.requestId}`;
      if (!seen.has(dedupeKey)) {
        seen.set(dedupeKey, structuredClone(row));
      }
    }
  }
  return [...seen.values()]
    .sort((a, b) => b.at - a.at)
    .slice(0, 1500);
}

function readSkillRevision(value: unknown): number {
  if (!isPlainObject(value) || typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < 0) {
    return 0;
  }
  return value.revision;
}

function collectBrowserKeys(raw: Record<string, unknown>, { requireMeaningful = false } = {}): Partial<Record<LocalUserDataKey, unknown>> {
  const keys: Partial<Record<LocalUserDataKey, unknown>> = {};
  for (const key of LOCAL_USER_DATA_KEYS) {
    const val = raw[key];
    if (requireMeaningful ? hasLocalUserDataKeyValue(key, val) : isValidKeyValue(key, val)) {
      keys[key] = structuredClone(val);
    }
  }
  return keys;
}

function runWithOptionalLock<T>(locks: Pick<LockManager, 'request'> | undefined, fn: () => Promise<T>): Promise<T> {
  return locks?.request ? locks.request(LOCAL_USER_DATA_LOCK, fn) as Promise<T> : fn();
}

export async function syncLocalUserData({
  storage = globalThis.chrome?.storage?.local,
  locks = globalThis.navigator?.locks,
  fileStore,
  preferFile = false,
  now = () => new Date().toISOString(),
}: SyncOptions): Promise<LocalUserDataSyncResult & { snapshotKeys?: Partial<Record<LocalUserDataKey, unknown>> }> {
  if (!storage?.get || !storage?.set || !fileStore) {
    return { restoredKeys: [], writtenToFile: false };
  }

  return runWithOptionalLock(locks, async () => {
    const browserRaw = await storage.get([...LOCAL_USER_DATA_KEYS]) as Record<string, unknown>;
    let fileSnapshot: LocalUserDataSnapshot | null;
    try {
      fileSnapshot = await fileStore.read();
    } catch {
      return { restoredKeys: [], writtenToFile: false };
    }

    if (fileSnapshot === null) {
      const keys = collectBrowserKeys(browserRaw, { requireMeaningful: true });
      if (!Object.keys(keys).length) {
        return { restoredKeys: [], writtenToFile: false, snapshotKeys: collectBrowserKeys(browserRaw) };
      }
      const fullKeys = collectBrowserKeys(browserRaw);
      const written = await fileStore.write({
        version: LOCAL_USER_DATA_VERSION,
        updatedAt: now(),
        keys: fullKeys,
      }).catch(() => false);
      return { restoredKeys: [], writtenToFile: written, snapshotKeys: fullKeys };
    }

    const browserPatch: Partial<Record<LocalUserDataKey, unknown>> = {};
    const restoredKeys: LocalUserDataKey[] = [];
    const nextFileKeys: Partial<Record<LocalUserDataKey, unknown>> = {};
    let diskDirty = false;

    for (const key of LOCAL_USER_DATA_KEYS) {
      const bRaw = browserRaw[key];
      const fRaw = fileSnapshot.keys[key];
      const bValid = isValidKeyValue(key, bRaw);
      const fValid = isValidKeyValue(key, fRaw);

      if (key === 'requestUsageV1') {
        if (preferFile && fValid) {
          const restored = structuredClone(fRaw);
          if (JSON.stringify(bRaw) !== JSON.stringify(restored)) {
            browserPatch[key] = restored;
            restoredKeys.push(key);
          }
          nextFileKeys[key] = restored;
        } else if (bValid || fValid) {
          const merged = mergeUsageLedgerRows(bValid ? bRaw : [], fValid ? fRaw : []);
          if (merged.length > 0 || fValid) {
            nextFileKeys[key] = merged;
            if (JSON.stringify(merged) !== JSON.stringify(bRaw) && merged.length > 0) {
              browserPatch[key] = merged;
              restoredKeys.push(key);
            }
            if (!fValid || JSON.stringify(merged) !== JSON.stringify(fRaw)) {
              diskDirty = true;
            }
          }
        }
        continue;
      }

      if (key === 'importedSkills') {
        const bRev = bValid ? readSkillRevision(bRaw) : 0;
        const fRev = fValid ? readSkillRevision(fRaw) : 0;
        const shouldRestore = fValid && (
          preferFile
          || (!hasLocalUserDataKeyValue(key, bRaw) && hasLocalUserDataKeyValue(key, fRaw))
          || fRev > bRev
        );
        if (shouldRestore) {
          const nextRev = fRev > bRev ? fRev : Math.min(Number.MAX_SAFE_INTEGER, bRev + 1);
          const restored = structuredClone({ ...(fRaw as Record<string, unknown>), revision: nextRev });
          browserPatch[key] = restored;
          restoredKeys.push(key);
          nextFileKeys[key] = restored;
          if (nextRev !== fRev) diskDirty = true;
        } else if (bValid) {
          nextFileKeys[key] = structuredClone(bRaw);
          if (!fValid || JSON.stringify(bRaw) !== JSON.stringify(fRaw)) {
            diskDirty = true;
          }
        }
        continue;
      }

      const shouldRestore = fValid && (
        preferFile
        || (!hasLocalUserDataKeyValue(key, bRaw) && hasLocalUserDataKeyValue(key, fRaw))
      );
      if (shouldRestore) {
        const restored = structuredClone(fRaw);
        if (JSON.stringify(bRaw) !== JSON.stringify(restored)) {
          browserPatch[key] = restored;
          restoredKeys.push(key);
        }
        nextFileKeys[key] = restored;
      } else if (bValid) {
        nextFileKeys[key] = structuredClone(bRaw);
        if (!fValid || JSON.stringify(bRaw) !== JSON.stringify(fRaw)) {
          diskDirty = true;
        }
      } else if (fValid) {
        nextFileKeys[key] = structuredClone(fRaw);
      }
    }

    if (restoredKeys.length > 0) {
      await storage.set(browserPatch);
    }

    let writtenToFile = false;
    if (diskDirty) {
      writtenToFile = await fileStore.write({
        version: LOCAL_USER_DATA_VERSION,
        updatedAt: now(),
        keys: nextFileKeys,
      }).catch(() => false);
    }

    return { restoredKeys, writtenToFile, snapshotKeys: nextFileKeys };
  });
}

export function installLocalUserDataWatcher({
  storage = globalThis.chrome?.storage?.local,
  storageChanges = globalThis.chrome?.storage?.onChanged,
  locks = globalThis.navigator?.locks,
  fileStore,
  debounceMs = 200,
  now = () => new Date().toISOString(),
}: WatcherOptions) {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSyncedKeysJson = '';
  const watchedKeys = new Set<string>(LOCAL_USER_DATA_KEYS);
  const removedKeys = new Set<LocalUserDataKey>();

  async function sync({ preferFile = false } = {}): Promise<LocalUserDataSyncResult> {
    if (disposed) return { restoredKeys: [], writtenToFile: false };
    const result = await syncLocalUserData({ storage, locks, fileStore, preferFile, now });
    if (result.snapshotKeys) {
      lastSyncedKeysJson = JSON.stringify(result.snapshotKeys);
    }
    removedKeys.clear();
    return { restoredKeys: result.restoredKeys, writtenToFile: result.writtenToFile };
  }

  async function flush(): Promise<boolean> {
    if (disposed || !storage?.get || !fileStore) return false;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    return runWithOptionalLock(locks, async () => {
      if (disposed) return false;
      let existing: LocalUserDataSnapshot | null;
      try {
        existing = await fileStore.read();
      } catch {
        return false;
      }
      const browserRaw = await storage.get([...LOCAL_USER_DATA_KEYS]) as Record<string, unknown>;
      const keys = collectBrowserKeys(browserRaw);
      const encoded = JSON.stringify(keys);
      if (encoded === lastSyncedKeysJson && removedKeys.size === 0) return false;
      if (existing) {
        for (const key of LOCAL_USER_DATA_KEYS) {
          if (!Object.hasOwn(keys, key) && !removedKeys.has(key) && Object.hasOwn(existing.keys, key)) {
            keys[key] = structuredClone(existing.keys[key]);
          }
        }
      }
      const nextEncoded = JSON.stringify(keys);
      if (nextEncoded === lastSyncedKeysJson) {
        removedKeys.clear();
        return false;
      }
      if (!existing && !Object.keys(collectBrowserKeys(browserRaw, { requireMeaningful: true })).length) {
        removedKeys.clear();
        return false;
      }
      const wrote = await fileStore.write({
        version: LOCAL_USER_DATA_VERSION,
        updatedAt: now(),
        keys,
      }).catch(() => false);
      if (wrote) {
        lastSyncedKeysJson = nextEncoded;
        removedKeys.clear();
      }
      return wrote;
    });
  }

  function scheduleFlush() {
    if (disposed) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, Math.max(0, debounceMs));
  }

  const onStorageChange = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
    if (disposed || areaName !== 'local' || !changes) return;
    let relevant = false;
    for (const [key, change] of Object.entries(changes)) {
      if (!watchedKeys.has(key)) continue;
      relevant = true;
      const typedKey = key as LocalUserDataKey;
      if (change?.newValue === undefined) removedKeys.add(typedKey);
      else removedKeys.delete(typedKey);
    }
    if (relevant) {
      scheduleFlush();
    }
  };

  storageChanges?.addListener?.(onStorageChange);

  return {
    sync,
    flush,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      storageChanges?.removeListener?.(onStorageChange);
    },
  };
}
