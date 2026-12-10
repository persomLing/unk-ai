import { awaitWithAbort, awaitWithTimeout } from '../../../utils/abortable.ts';

type FundCacheStorage = Pick<chrome.storage.StorageArea, 'get' | 'set' | 'remove'> | null;
interface FundCacheOptions { storage?: FundCacheStorage; now?: () => number }
interface DailyFundCacheStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}
interface DailyFundToolCacheOptions { storage?: DailyFundCacheStorage | null; now?: () => number }
interface StoredUsage { date: string; count: number }
interface FundQuota { used?: number | null; limit?: number | null; remaining?: number | null }
interface StoredQuota extends FundQuota { date: string }
export interface FundUsage {
  date: string;
  count: number;
  limit: number | null;
  remaining: number | null;
  source: 'local' | 'remote';
}

export interface MarketTemperatureSnapshot {
  updatedOn: string;
  calDate: string;
  gauges: { name: string; value: number; level: string; tone: string }[];
  indices: { name: string; changeText: string; dir: string; valuation: string }[];
  hasData: boolean;
}
export interface FundTopic { title: string; summary: string }
export interface PopularFund { code: string; name: string }
export interface FundBondAlert { code: string; name: string; reason: string; date: string; alertCount?: number }
export type FundFeedTab = 'topics' | 'popular' | 'bond-alerts';
type FeedTabMeta = { cycleKey?: string; fetchedAt?: number; empty?: boolean };
export interface FundDailyFeed {
  topics?: FundTopic[];
  popular?: PopularFund[];
  'bond-alerts'?: FundBondAlert[];
  meta?: Partial<Record<FundFeedTab, FeedTabMeta>>;
  cycleKey?: string;
}
interface StoredFundFeed {
  feed?: Pick<FundDailyFeed, FundFeedTab>;
  date?: string;
  meta?: FundDailyFeed['meta'];
  cycleKey?: string;
}

export const FUND_USAGE_STORAGE_KEY = 'fundModeDailyUsage';
export const FUND_REMOTE_QUOTA_STORAGE_KEY = 'fundModeRemoteQuota';
export const FUND_MARKET_TEMP_STORAGE_KEY = 'fundModeDailyMarketTemp';
export const FUND_DAILY_FEED_STORAGE_KEY = 'fundModeDailyFeed';
export const FUND_DAILY_TOOL_CACHE_STORAGE_KEY = 'fundModeDailyToolCache';
export const FUND_DAILY_TOOL_CACHE_VERSION = 1;
export const FUND_DAILY_TOOL_CACHE_LIMITS = Object.freeze({ maxItemBytes: 64 * 1024, maxEntries: 64, maxTotalBytes: 256 * 1024 });
export const FUND_FEED_MORNING_HOUR_CST = 9;
const DEFAULT_MAX_ENTRIES = 120;
const STORAGE_TIMEOUT_MS = 1000;
const MAX_DAILY_TOOL_KEY_CHARS = 8192;
const FUND_FEED_TABS: readonly FundFeedTab[] = ['topics', 'popular', 'bond-alerts'];
const DAILY_METADATA_TOOLS = new Set([
  'batchgetfundsdetail',
  'batchgetfundtraderules',
  'getfundbenchmarkinfo',
  'getfundmanagerinfo',
  'batchgetfundmanagerinfo',
  'getfundmanagerdetail',
  'batchgetfundmanagerdetail',
  'getstrategybenchmark',
  'getadvisorchargefeemodel',
  'getpomodeltraderule',
  'getbondfundwithalertrecord',
]);
const CREDENTIAL_FIELD = /^(?:authorization|proxyauthorization|cookie|setcookie|x?apikey|accesskey|(?:access|refresh|auth|api|bearer|session|id)?token|(?:mcp)?sessionid|credentials?|(?:client|api)?secret(?:key)?|password|passwd|pwd|csrf|xsrf)$/i;
const CREDENTIAL_ASSIGNMENT = /\b(?:authorization|cookie|(?:x[-_])?api[-_ ]?key|(?:access|refresh|auth|api|session)[-_ ]?token|token|session[-_ ]?id|password|client[-_ ]?secret|signature)\s*["']?\s*[:=]\s*["']?[^\s"'&,;}]+/i;
const CREDENTIAL_TEXT = /\bBearer\s+[a-z\d+/_.=-]+|\beyJ[a-z\d_-]+\.[a-z\d_-]+\.[a-z\d_-]+\b|https?:\/\/[^\s/?#]+@/i;
const cacheWrites = new WeakMap<DailyFundCacheStorage, Map<string, Promise<unknown>>>();
const encoder = new TextEncoder();

type DailyToolEntry = { key: string; value: string; bytes: number };

export function isDailyFundMetadataTool(name: unknown): boolean {
  return typeof name === 'string' && DAILY_METADATA_TOOLS.has(name.trim().toLowerCase());
}

/** Return current Beijing date key (YYYY-MM-DD), aligned with Yingmi 00:00 CST quota reset. */
export function beijingDateKey(timestampMs = Date.now()) {
  const shifted = new Date(Number(timestampMs) + 8 * 60 * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Return the daily auto-refresh cycle key anchored at a fixed Beijing morning hour (default 09:00 CST).
 * Before 09:00 CST, belongs to the previous day's cycle; at/after 09:00 CST, advances to today's cycle.
 */
export function beijingMorningCycleKey(timestampMs = Date.now(), anchorHour = FUND_FEED_MORNING_HOUR_CST) {
  const shifted = new Date(Number(timestampMs) + (8 - anchorHour) * 60 * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}@${String(anchorHour).padStart(2, '0')}:00`;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) sorted[key] = stableSortValue(entry);
    }
    return sorted;
  }
  return value;
}

export function canonicalToolKey(endpoint: string, toolName: string, args: unknown = {}) {
  return `${String(endpoint || '').trim()}::${String(toolName || '').trim()}::${JSON.stringify(stableSortValue(args || {}))}`;
}

/** Bounded in-memory LRU cache with per-entry TTL for read-only fund MCP tool calls. */
export function createFundToolCache<Value = unknown>({ maxEntries = DEFAULT_MAX_ENTRIES, now = Date.now } = {}) {
  const map = new Map<string, { value: Value; expiresAt: number; cachedAt: number }>();

  function get(key: string) {
    const entry = map.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now()) {
      map.delete(key);
      return null;
    }
    // Refresh LRU order.
    map.delete(key);
    map.set(key, entry);
    return structuredClone(entry.value);
  }

  function set(key: string, value: Value, ttlMs: number) {
    const ttl = Number(ttlMs);
    if (!Number.isFinite(ttl) || ttl <= 0) return;
    if (map.has(key)) map.delete(key);
    while (map.size >= maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
    map.set(key, {
      value: structuredClone(value),
      expiresAt: now() + ttl,
      cachedAt: now(),
    });
  }

  function clear() {
    map.clear();
  }

  function size() {
    const current = now();
    for (const [key, entry] of map.entries()) {
      if (entry.expiresAt <= current) map.delete(key);
    }
    return map.size;
  }

  return Object.freeze({ get, set, clear, size });
}

function defaultStorage() {
  return globalThis.chrome?.storage?.local || null;
}

function readStoredCache(storage: Pick<DailyFundCacheStorage, 'get'>, key: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const pending = storage.get(key);
  return signal ? awaitWithAbort(pending, signal) : awaitWithTimeout(pending, { timeoutMs: STORAGE_TIMEOUT_MS });
}

async function writeFundCache<T>(storage: DailyFundCacheStorage, key: string, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(new DOMException('基金缓存存储超时。', 'TimeoutError')), STORAGE_TIMEOUT_MS);
  const commit = () => {
    signal.throwIfAborted();
    return operation(signal);
  };
  try {
    const locks = storage === defaultStorage() ? globalThis.navigator?.locks : undefined;
    if (locks) return await awaitWithAbort(locks.request(key, { signal }, commit), signal);

    const writes = cacheWrites.get(storage) ?? new Map<string, Promise<unknown>>();
    cacheWrites.set(storage, writes);
    let previous = writes.get(key);
    while (previous) {
      await awaitWithAbort(previous, signal).catch(() => signal.throwIfAborted());
      previous = writes.get(key);
    }
    const pending = Promise.resolve().then(commit);
    writes.set(key, pending);
    const release = () => writes.delete(key);
    // Storage writes can still settle after the caller times out. Release on actual completion.
    void pending.then(release, release);
    return await awaitWithAbort(pending, signal);
  } finally {
    clearTimeout(timer);
  }
}

function dailyToolKey(key: string): string | null {
  if (typeof key !== 'string' || !key || key.length > MAX_DAILY_TOOL_KEY_CHARS) return null;
  // FNV-1a gives synchronous lookup without storing the endpoint or arguments.
  let hash = 0xcbf29ce484222325n;
  for (const byte of encoder.encode(key)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
}

function checkDailyToolValue(key: string, value: unknown) {
  if (CREDENTIAL_FIELD.test(key.replace(/[\s_-]/g, '')) || CREDENTIAL_TEXT.test(key) || CREDENTIAL_ASSIGNMENT.test(key)
    || (typeof value === 'string' && (CREDENTIAL_TEXT.test(value) || CREDENTIAL_ASSIGNMENT.test(value)))) {
    throw new TypeError('基金元数据包含凭据信息。');
  }
  return value;
}

function dailyToolEntry(key: string, value: unknown): DailyToolEntry | null {
  if (typeof value !== 'string' || value.length > FUND_DAILY_TOOL_CACHE_LIMITS.maxItemBytes) return null;
  const bytes = encoder.encode(JSON.stringify({ key, value })).byteLength;
  return bytes <= FUND_DAILY_TOOL_CACHE_LIMITS.maxItemBytes ? { key, value, bytes } : null;
}

function dailyToolBytesBudget(cycleKey: string) {
  const emptyRecord = { version: FUND_DAILY_TOOL_CACHE_VERSION, cycleKey, entries: [] };
  const overhead = encoder.encode(FUND_DAILY_TOOL_CACHE_STORAGE_KEY + JSON.stringify(emptyRecord)).byteLength;
  return FUND_DAILY_TOOL_CACHE_LIMITS.maxTotalBytes - overhead;
}

function dailyToolRecordEntries(saved: unknown, cycleKey: string): Map<string, DailyToolEntry> | null {
  if (!isRecord(saved) || saved.version !== FUND_DAILY_TOOL_CACHE_VERSION || saved.cycleKey !== cycleKey
    || !Array.isArray(saved.entries) || saved.entries.length > FUND_DAILY_TOOL_CACHE_LIMITS.maxEntries) return null;

  const entries = new Map<string, DailyToolEntry>();
  let remainingBytes = dailyToolBytesBudget(cycleKey);
  for (const row of saved.entries as unknown[]) {
    if (!isRecord(row) || typeof row.key !== 'string' || !/^[a-f0-9]{16}$/.test(row.key) || entries.has(row.key)) return null;
    const entry = dailyToolEntry(row.key, row.value);
    if (!entry || (remainingBytes -= entry.bytes + 1) < 0) return null;
    if (JSON.parse(entry.value, checkDailyToolValue) === null) return null;
    entries.set(entry.key, entry);
  }
  return entries;
}

function readDailyToolEntries(saved: unknown, cycleKey: string) {
  try { return dailyToolRecordEntries(saved, cycleKey) ?? new Map<string, DailyToolEntry>(); }
  catch { return new Map<string, DailyToolEntry>(); }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function putDailyToolEntry(entries: Map<string, DailyToolEntry>, entry: DailyToolEntry, cycleKey: string) {
  entries.delete(entry.key);
  entries.set(entry.key, entry);
  let bytes = 0;
  for (const item of entries.values()) bytes += item.bytes + 1;
  const budget = dailyToolBytesBudget(cycleKey);
  for (const [key, item] of entries) {
    if (entries.size <= FUND_DAILY_TOOL_CACHE_LIMITS.maxEntries && bytes <= budget) break;
    entries.delete(key);
    bytes -= item.bytes + 1;
  }
}

/** Browser-local cache for JSON metadata within the current 09:00 Beijing cycle. */
export async function createDailyFundToolCache<Value = unknown>({ storage = defaultStorage(), now = Date.now }: DailyFundToolCacheOptions = {}) {
  let saved: unknown;
  if (storage?.get) {
    try { saved = (await readStoredCache(storage, FUND_DAILY_TOOL_CACHE_STORAGE_KEY))?.[FUND_DAILY_TOOL_CACHE_STORAGE_KEY]; }
    catch { /* Missing or unavailable storage behaves as a cold cache. */ }
  }
  let cycleKey = beijingMorningCycleKey(now());
  const entries = readDailyToolEntries(saved, cycleKey);

  function refreshCycle() {
    const currentCycle = beijingMorningCycleKey(now());
    if (currentCycle !== cycleKey) {
      entries.clear();
      cycleKey = currentCycle;
    }
    return currentCycle;
  }

  function get(key: string): Value | null {
    refreshCycle();
    const id = dailyToolKey(key);
    const entry = id ? entries.get(id) : undefined;
    return entry ? JSON.parse(entry.value) as Value : null;
  }

  async function set(key: string, value: Value): Promise<void> {
    const id = dailyToolKey(key);
    if (!id || value === null) return;
    try {
      const serialized = JSON.stringify(value, checkDailyToolValue);
      if (serialized === 'null') return;
      const entry = dailyToolEntry(id, serialized);
      if (!entry) return;
      const writtenCycle = refreshCycle();
      putDailyToolEntry(entries, entry, writtenCycle);
      if (!storage?.get || !storage?.set) return;

      await writeFundCache(storage, FUND_DAILY_TOOL_CACHE_STORAGE_KEY, async signal => {
        const data = await readStoredCache(storage, FUND_DAILY_TOOL_CACHE_STORAGE_KEY, signal);
        if (writtenCycle !== beijingMorningCycleKey(now())) return;
        const latest = readDailyToolEntries(data?.[FUND_DAILY_TOOL_CACHE_STORAGE_KEY], writtenCycle);
        putDailyToolEntry(latest, entry, writtenCycle);
        signal.throwIfAborted();
        await storage.set({ [FUND_DAILY_TOOL_CACHE_STORAGE_KEY]: {
          version: FUND_DAILY_TOOL_CACHE_VERSION,
          cycleKey: writtenCycle,
          entries: [...latest.values()].map(({ key, value }) => ({ key, value })),
        } });
      });
    } catch {
      // Persistence is optional. Unsupported values or unavailable storage do not fail a tool call.
    }
  }

  return Object.freeze({ get, set });
}

export async function loadDailyFundUsage({ storage = defaultStorage(), now = Date.now }: FundCacheOptions = {}): Promise<FundUsage> {
  const today = beijingDateKey(now());
  if (!storage?.get) return { date: today, count: 0, limit: null, remaining: null, source: 'local' };
  try {
    const data = await storage.get([FUND_USAGE_STORAGE_KEY, FUND_REMOTE_QUOTA_STORAGE_KEY]);
    const remote = data?.[FUND_REMOTE_QUOTA_STORAGE_KEY] as StoredQuota | undefined;
    const saved = data?.[FUND_USAGE_STORAGE_KEY] as StoredUsage | undefined;
    const localCount = saved && saved.date === today && Number.isInteger(saved.count) && saved.count >= 0 ? saved.count : 0;
    if (remote && remote.date === today && (Number.isFinite(remote.used) || Number.isFinite(remote.limit))) {
      return {
        date: today,
        count: Number.isFinite(remote.used) ? remote.used! : localCount,
        limit: Number.isFinite(remote.limit) ? remote.limit! : null,
        remaining: Number.isFinite(remote.remaining) ? remote.remaining! : null,
        source: 'remote',
      };
    }
    return { date: today, count: localCount, limit: null, remaining: null, source: 'local' };
  } catch {
    return { date: today, count: 0, limit: null, remaining: null, source: 'local' };
  }
}

export async function saveRemoteFundQuota(quota: FundQuota | null | undefined, { storage = defaultStorage(), now = Date.now }: FundCacheOptions = {}): Promise<FundUsage | null> {
  if (!quota || typeof quota !== 'object') return null;
  const today = beijingDateKey(now());
  const record = {
    date: today,
    used: Number.isFinite(quota.used) ? Math.max(0, Math.round(quota.used!)) : null,
    limit: Number.isFinite(quota.limit) && quota.limit! > 0 ? Math.round(quota.limit!) : null,
    remaining: Number.isFinite(quota.remaining) ? Math.max(0, Math.round(quota.remaining!)) : null,
    updatedAt: now(),
  };
  if (record.used === null && record.limit === null) return null;
  if (storage?.set) {
    try {
      await storage.set({ [FUND_REMOTE_QUOTA_STORAGE_KEY]: record });
    } catch {
      // Non-fatal quota write failure.
    }
  }
  return {
    date: today,
    count: record.used ?? 0,
    limit: record.limit,
    remaining: record.remaining,
    source: 'remote',
  };
}

export async function incrementDailyFundUsage(delta = 1, { storage = defaultStorage(), now = Date.now }: FundCacheOptions = {}) {
  const today = beijingDateKey(now());
  let localCount = 0;
  if (storage?.get) {
    try {
      const data = await storage.get(FUND_USAGE_STORAGE_KEY);
      const saved = data?.[FUND_USAGE_STORAGE_KEY] as StoredUsage | undefined;
      if (saved && saved.date === today && Number.isInteger(saved.count) && saved.count >= 0) {
        localCount = saved.count;
      }
    } catch {}
  }
  const nextCount = Math.max(0, localCount + Math.max(0, Number(delta) || 0));
  if (storage?.set) {
    try {
      await storage.set({ [FUND_USAGE_STORAGE_KEY]: { date: today, count: nextCount } });
    } catch {
      // Non-fatal usage counter write failure.
    }
  }
  return loadDailyFundUsage({ storage, now });
}

export async function loadDailyMarketTemperature({ storage = defaultStorage(), now = Date.now }: FundCacheOptions = {}): Promise<MarketTemperatureSnapshot | null> {
  const today = beijingDateKey(now());
  if (!storage?.get) return null;
  try {
    const data = await storage.get(FUND_MARKET_TEMP_STORAGE_KEY);
    const saved = data?.[FUND_MARKET_TEMP_STORAGE_KEY] as { date?: string; snapshot?: MarketTemperatureSnapshot } | undefined;
    if (saved && saved.date === today && saved.snapshot && typeof saved.snapshot === 'object') {
      return saved.snapshot;
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveDailyMarketTemperature(snapshot: MarketTemperatureSnapshot, { storage = defaultStorage(), now = Date.now }: FundCacheOptions = {}) {
  const today = beijingDateKey(now());
  if (!storage?.set || !snapshot || typeof snapshot !== 'object') return snapshot;
  try {
    await storage.set({
      [FUND_MARKET_TEMP_STORAGE_KEY]: {
        version: 1,
        date: today,
        savedAt: now(),
        snapshot,
      },
    });
  } catch {
    // Non-fatal cache write failure.
  }
  return snapshot;
}

export async function clearDailyMarketTemperature({ storage = defaultStorage() }: FundCacheOptions = {}) {
  if (!storage?.remove) return;
  await Promise.allSettled([
    Promise.resolve().then(() => awaitWithTimeout(storage.remove(FUND_MARKET_TEMP_STORAGE_KEY), { timeoutMs: STORAGE_TIMEOUT_MS })),
    writeFundCache(storage, FUND_DAILY_FEED_STORAGE_KEY, () => storage.remove(FUND_DAILY_FEED_STORAGE_KEY)),
  ]);
}

function feedForCycle(feed: FundDailyFeed, cycleKey: string): FundDailyFeed {
  const current = { ...feed, meta: { ...feed.meta }, cycleKey };
  for (const tab of FUND_FEED_TABS) {
    const tabCycle = current.meta[tab]?.cycleKey;
    if (tabCycle && tabCycle !== cycleKey) {
      delete current[tab];
      delete current.meta[tab];
    }
  }
  return current;
}

function readDailyFundFeed(saved: StoredFundFeed | undefined, timestamp: number): FundDailyFeed | null {
  if (!isRecord(saved?.feed)) return null;
  const cycleKey = beijingMorningCycleKey(timestamp);
  if (saved?.cycleKey ? saved.cycleKey !== cycleKey : saved?.date !== beijingDateKey(timestamp)) return null;
  return feedForCycle({ ...saved.feed, meta: isRecord(saved.meta) ? saved.meta : {} }, cycleKey);
}

export async function loadDailyFundFeed({ storage = defaultStorage(), now = Date.now }: FundCacheOptions = {}): Promise<FundDailyFeed | null> {
  if (!storage?.get) return null;
  try {
    const data = await readStoredCache(storage, FUND_DAILY_FEED_STORAGE_KEY);
    return readDailyFundFeed(data?.[FUND_DAILY_FEED_STORAGE_KEY] as StoredFundFeed | undefined, now());
  } catch {
    return null;
  }
}

export async function saveDailyFundFeed(patch: FundDailyFeed | undefined, { storage = defaultStorage(), now = Date.now }: FundCacheOptions = {}) {
  const timestamp = now();
  const cycleKey = beijingMorningCycleKey(timestamp);
  const matchingPatch = !patch?.cycleKey || patch.cycleKey === cycleKey ? patch : undefined;
  const { meta: patchMeta, cycleKey: _ignoredCycle, ...feedPatch } = feedForCycle(matchingPatch || {}, cycleKey);
  let nextFeed = feedPatch;
  let nextMeta = patchMeta || {};
  if (storage?.get && storage?.set) {
    try {
      await writeFundCache(storage, FUND_DAILY_FEED_STORAGE_KEY, async signal => {
        const data = await readStoredCache(storage, FUND_DAILY_FEED_STORAGE_KEY, signal);
        signal.throwIfAborted();
        const savedAt = now();
        if (cycleKey !== beijingMorningCycleKey(savedAt)) return;
        const current = readDailyFundFeed(data?.[FUND_DAILY_FEED_STORAGE_KEY] as StoredFundFeed | undefined, savedAt);
        const { meta: currentMeta, cycleKey: _currentCycle, ...currentFeed } = current || {};
        nextFeed = { ...currentFeed, ...feedPatch };
        nextMeta = { ...currentMeta, ...patchMeta };
        await storage.set({
          [FUND_DAILY_FEED_STORAGE_KEY]: { version: 2, date: beijingDateKey(savedAt), cycleKey, savedAt, feed: nextFeed, meta: nextMeta },
        });
      });
    } catch {
      // Non-fatal feed cache write failure.
    }
  }
  return { ...nextFeed, meta: nextMeta, cycleKey };
}
