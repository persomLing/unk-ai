import { library } from './user-memory.ts';
import { decodeTemplates } from './prompt-templates.ts';
import { normalizeUsageRows, normalizePrice } from './usage-ledger.ts';
import { normalizeAppearance } from './appearance-preferences.ts';
import { normalizeSkillLibrary } from '../sidepanel/features/skills/skill-library.ts';
import { decodeWelcomeTopics } from '../sidepanel/features/welcome/topic-preferences.ts';
import { readEntries as readBasket } from '../sidepanel/features/fund-mode/fund-compare-basket.ts';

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

/** A readable file is structurally damaged, not merely temporarily unavailable. */
export class LocalUserDataDamageError extends Error {}

export interface LocalUserDataSnapshot {
  version: 1;
  updatedAt: string;
  /** In-memory diagnostic only. Never write over a damaged source file. */
  invalidKeys?: LocalUserDataKey[];
  keys: Partial<Record<LocalUserDataKey, unknown>>;
}

export interface LocalUserDataFileStore {
  read(): Promise<LocalUserDataSnapshot | null>;
  write(snapshot: LocalUserDataSnapshot): Promise<boolean>;
  /** Persistent recovery fence for the bound directory, kept outside user-data.json. */
  readRecovery?(): Promise<LocalUserDataKey[]>;
  writeRecovery?(keys: LocalUserDataKey[]): Promise<void>;
}

export interface LocalUserDataSyncResult {
  invalidKeys?: LocalUserDataKey[];
  readFailed?: boolean;
  writeFailed?: boolean;
  recoveryPending?: boolean;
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
  fileStore: LocalUserDataFileStore | (<T>(task: (store: LocalUserDataFileStore) => Promise<T>) => Promise<T>);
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

function projectKey(key: LocalUserDataKey, value: unknown): unknown {
  if (!isValidKeyValue(key, value)) throw new Error('无效字段');
  const data = value as Record<string, unknown>;
  switch (key) {
    case 'userMemories': return library(value);
    case 'promptTemplates': return { version: 1, items: decodeTemplates(value) };
    case 'welcomeTopicPreferences': return { version: 1, topics: decodeWelcomeTopics(value) };
    case 'importedSkills': return normalizeSkillLibrary(value);
    case 'nextExploration': return { version: 1, enabled: data.enabled };
    case 'interfacePreferences': {
      const projected = normalizeAppearance(data);
      for (const [field, setting] of Object.entries(data)) {
        if (field === 'grain' || (field === 'accent' && ['amber','tiffany','sage'].includes(String(setting)))) continue;
        if (projected[field as keyof typeof projected] !== setting) throw new Error('外观字段无效');
      }
      return projected;
    }
    case 'messageBookmarks': {
      const ids = data.ids as unknown[];
      for (const id of ids) {
        if (typeof id !== 'string' || id.length > 1024) throw new Error('收藏标识无效');
        const pair: unknown = JSON.parse(id);
        if (!Array.isArray(pair) || pair.length !== 2 || pair.some(item => typeof item !== 'string' || !item)) throw new Error('收藏记录无效');
      }
      return { version: 1, ids: [...new Set(ids)] };
    }
    case 'fundModeCompareBasket': {
      const items = readBasket(data);
      if (items.length !== (data.items as unknown[]).length) throw new Error('对比篮子无效');
      return { version: 1, items };
    }
    case 'modelRatesV1': return Object.fromEntries(Object.entries(data).map(([id, entry]) => {
      const price = normalizePrice(entry);
      if (!price || !id) throw new Error('用量价格无效');
      return [id, price];
    }));
    case 'requestUsageV1': {
      const rows = normalizeUsageRows(value);
      if (rows.length !== (value as unknown[]).length) throw new Error('用量记录无效');
      return rows.map(({runId, requestId, at, purpose, model, status, turnId, conversationId, input, output, cached, source, price}) => {
        if ((price !== undefined && !normalizePrice(price)) || (turnId !== undefined && typeof turnId !== 'string')
          || (conversationId !== undefined && typeof conversationId !== 'string')) throw new Error('用量记录无效');
        return {runId, requestId, at, purpose, model, status, turnId, conversationId, input, output, cached, source, price:normalizePrice(price)};
      });
    }
    default: return value;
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
  const invalidKeys: LocalUserDataKey[] = [];
  for (const key of LOCAL_USER_DATA_KEYS) {
    if (!Object.hasOwn(raw.keys, key)) continue;
    try { keys[key] = projectKey(key, raw.keys[key]); }
    catch { invalidKeys.push(key); }
  }
  return {
    ...(invalidKeys.length ? { invalidKeys } : {}),
    version: LOCAL_USER_DATA_VERSION,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : '',
    keys,
  };
}

function validateRead(raw: LocalUserDataSnapshot | null) {
  if (!raw) return null;
  const snapshot = normalizeLocalUserDataSnapshot(raw);
  // Directory readers also normalize on read. Retain diagnostics for keys
  // already omitted during that pass without trusting unvalidated fields.
  const invalid = new Set([...(raw.invalidKeys ?? []), ...(snapshot.invalidKeys ?? [])]);
  if (invalid.size) snapshot.invalidKeys = [...invalid];
  return snapshot;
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

async function updateRecovery(store: LocalUserDataFileStore, previous: readonly LocalUserDataKey[], next: Iterable<LocalUserDataKey>) {
  const pending = new Set(next);
  const keys = LOCAL_USER_DATA_KEYS.filter(key => pending.has(key));
  if (JSON.stringify(keys) !== JSON.stringify(previous)) await store.writeRecovery?.(keys);
  return keys;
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
    let recovering = await fileStore.readRecovery?.() ?? [];
    const browserRaw = await storage.get([...LOCAL_USER_DATA_KEYS]) as Record<string, unknown>;
    let fileSnapshot: LocalUserDataSnapshot | null;
    try {
      fileSnapshot = validateRead(await fileStore.read());
    } catch (error) {
      if (preferFile || error instanceof LocalUserDataDamageError) {
        await updateRecovery(fileStore, recovering, LOCAL_USER_DATA_KEYS);
      }
      return { restoredKeys: [], writtenToFile: false, readFailed: true };
    }

    if (fileSnapshot === null) {
      if (recovering.length) return { restoredKeys: [], writtenToFile: false, readFailed: true, recoveryPending: true };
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
      return { restoredKeys: [], writtenToFile: written, writeFailed: !written, snapshotKeys: fullKeys };
    }

    // Persist this before restoring any fields or allowing a watcher to write.
    recovering = await updateRecovery(fileStore, recovering, [...recovering, ...(fileSnapshot.invalidKeys ?? [])]);
    const remaining = new Set(fileSnapshot.invalidKeys ?? []);
    const browserPatch: Partial<Record<LocalUserDataKey, unknown>> = {};
    const restoredKeys: LocalUserDataKey[] = [];
    const nextFileKeys: Partial<Record<LocalUserDataKey, unknown>> = {};
    let diskDirty = false;

    for (const key of LOCAL_USER_DATA_KEYS) {
      const bRaw = browserRaw[key];
      const fRaw = fileSnapshot.keys[key];
      const bValid = isValidKeyValue(key, bRaw);
      const fValid = isValidKeyValue(key, fRaw);
      const preferDisk = preferFile || recovering.includes(key);

      if (key === 'requestUsageV1') {
        if (!preferDisk && Array.isArray(bRaw) && bRaw.length === 0) {
          nextFileKeys[key] = [];
          if (!Array.isArray(fRaw) || fRaw.length) diskDirty = true;
        } else if (preferDisk && fValid) {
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
          preferDisk
          || bRaw === undefined || fRev > bRev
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

      // An explicit empty collection is a durable deletion, including when
      // the previous document closed before its mirror write finished.
      const shouldRestore = fValid && (preferDisk || bRaw === undefined);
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
      const latest = await storage.get(restoredKeys);
      for (const key of [...restoredKeys]) {
        if (JSON.stringify(latest[key]) === JSON.stringify(browserRaw[key])) continue;
        delete browserPatch[key];
        restoredKeys.splice(restoredKeys.indexOf(key), 1);
        if (preferFile || recovering.includes(key)) {
          // A new browser edit and the repaired file are both user data.
          // Leave the file untouched and retry reconciliation on the next sync.
          remaining.add(key);
          continue;
        }
        if (isValidKeyValue(key, latest[key])) {
          nextFileKeys[key] = latest[key];
          if (!preferFile) diskDirty = true;
        } else if (Object.hasOwn(fileSnapshot.keys, key)) {
          nextFileKeys[key] = fileSnapshot.keys[key];
        }
      }
      if (restoredKeys.length) await storage.set(browserPatch);
    }

    const recoveryKeys = await updateRecovery(fileStore, recovering, remaining);
    let writtenToFile = false;
    if (diskDirty && !recoveryKeys.length) {
      writtenToFile = await fileStore.write({
        version: LOCAL_USER_DATA_VERSION,
        updatedAt: now(),
        keys: nextFileKeys,
      }).catch(() => false);
    }

    return { restoredKeys, writtenToFile, invalidKeys: fileSnapshot.invalidKeys,
      recoveryPending: recoveryKeys.some(key => !fileSnapshot.invalidKeys?.includes(key)),
      writeFailed: diskDirty && !recoveryKeys.length && !writtenToFile,
      snapshotKeys: writtenToFile ? nextFileKeys : fileSnapshot.keys };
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
  const watchedKeys = new Set<string>(LOCAL_USER_DATA_KEYS);
  const removedKeys = new Set<LocalUserDataKey>();

  function bound<T>(task: (store: LocalUserDataFileStore) => Promise<T>) {
    return typeof fileStore === 'function' ? fileStore(task) : task(fileStore);
  }

  async function sync({ preferFile = false } = {}): Promise<LocalUserDataSyncResult> {
    if (disposed) return { restoredKeys: [], writtenToFile: false };
    const result = await bound(store => syncLocalUserData({ storage, locks, fileStore: store, preferFile, now }));
    removedKeys.clear();
    return { restoredKeys: result.restoredKeys, writtenToFile: result.writtenToFile,
      invalidKeys: result.invalidKeys, readFailed: result.readFailed, writeFailed: result.writeFailed,
      recoveryPending: result.recoveryPending };
  }

  async function flush(): Promise<boolean> {
    if (disposed || !storage?.get || !fileStore) return false;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    return bound(store => runWithOptionalLock(locks, async () => {
      if (disposed) return false;
      const recovering = await store.readRecovery?.() ?? [];
      let existing: LocalUserDataSnapshot | null;
      try {
        existing = validateRead(await store.read());
      } catch (error) {
        if (error instanceof LocalUserDataDamageError) {
          await updateRecovery(store, recovering, LOCAL_USER_DATA_KEYS);
        }
        return false;
      }
      if (existing?.invalidKeys?.length) {
        await updateRecovery(store, recovering, [...recovering, ...existing.invalidKeys]);
        return false;
      }
      // Only sync() may reconcile repaired fields with browser data.
      if (recovering.length) return false;
      const browserRaw = await storage.get([...LOCAL_USER_DATA_KEYS]) as Record<string, unknown>;
      const keys = collectBrowserKeys(browserRaw);
      if (existing) {
        for (const key of LOCAL_USER_DATA_KEYS) {
          if (!Object.hasOwn(keys, key) && !removedKeys.has(key) && Object.hasOwn(existing.keys, key)) {
            keys[key] = structuredClone(existing.keys[key]);
          }
        }
      }
      // A cached snapshot from another folder cannot prove this folder is up to date.
      if (existing && JSON.stringify(keys) === JSON.stringify(existing.keys)) {
        removedKeys.clear();
        return false;
      }
      if (!existing && !Object.keys(collectBrowserKeys(browserRaw, { requireMeaningful: true })).length) {
        removedKeys.clear();
        return false;
      }
      const wrote = await store.write({
        version: LOCAL_USER_DATA_VERSION,
        updatedAt: now(),
        keys,
      }).catch(() => false);
      if (wrote) removedKeys.clear();
      return wrote;
    }));
  }

  function scheduleFlush() {
    if (disposed) return;
    // Acquire the directory lock at notification time, before a folder
    // change can overtake this write. Fixed in-memory stores may debounce.
    if (typeof fileStore === 'function') {
      void flush().catch(() => {});
      return;
    }
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void flush().catch(() => {});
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
