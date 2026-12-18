import { awaitWithAbort } from '../../../utils/abortable.ts';

export const FUND_COMPARE_BASKET_STORAGE_KEY = 'fundModeCompareBasket';
export const MIN_FUND_COMPARE_ITEMS = 2;
export const MAX_FUND_COMPARE_ITEMS = 5;
const BASKET_VERSION = 1;
const BASKET_WAIT_MS = 5000;

export interface FundCompareBasketItem { code: string; name?: string; addedAt: number }
type BasketStorage = Pick<chrome.storage.StorageArea, 'get' | 'set'>;
export type FundBasketChange = {
  status: 'added' | 'removed' | 'cleared' | 'duplicate' | 'missing' | 'full' | 'invalid';
  items: FundCompareBasketItem[];
};
interface BasketOptions {
  storage?: BasketStorage;
  locks?: LockManager | null;
  now?: () => number;
  signal?: AbortSignal;
}

const writes = new WeakMap<BasketStorage, Promise<unknown>>();

export function normalizeFundCode(value: unknown): string | null {
  const code = typeof value === 'string' ? value.trim() : '';
  return /^\d{6}$/.test(code) ? code : null;
}

export function normalizeFundName(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 80) : '';
}

export function appendFundBasketCodes(visibleDraft: string, codes: readonly string[], fullDraft = visibleDraft): string {
  const present = new Set(fullDraft.match(/(?<!\d)\d{6}(?!\d)/g) ?? []);
  const missing = [...new Set(codes)].filter(code => normalizeFundCode(code) === code && !present.has(code));
  if (!missing.length) return visibleDraft;
  const separator = visibleDraft.trim() && !visibleDraft.endsWith('\n') ? '\n' : '';
  return `${visibleDraft}${separator}基金代码：${missing.join('、')}`;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeAddedAt(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function readEntries(value: unknown): FundCompareBasketItem[] {
  if (value === undefined) return [];
  if (!object(value) || value.version !== BASKET_VERSION || !Array.isArray(value.items)) {
    throw new Error('无法读取此版本的本机对比篮子。');
  }
  const entries = new Map<string, FundCompareBasketItem>();
  for (const item of value.items as unknown[]) {
    if (!object(item)) continue;
    const code = normalizeFundCode(item.code);
    if (!code || entries.has(code)) continue;
    const name = normalizeFundName(item.name);
    entries.set(code, { code, ...(name ? { name } : {}), addedAt: normalizeAddedAt(item.addedAt) });
    if (entries.size === MAX_FUND_COMPARE_ITEMS) break;
  }
  return [...entries.values()];
}

export function createFundCompareBasket({
  storage = globalThis.chrome?.storage?.local,
  locks = globalThis.navigator?.locks,
  now = Date.now,
  signal,
}: BasketOptions = {}) {
  function waitSignal() {
    const deadline = AbortSignal.timeout(BASKET_WAIT_MS);
    return signal ? AbortSignal.any([signal, deadline]) : deadline;
  }

  async function read(port: BasketStorage, wait: AbortSignal) {
    wait.throwIfAborted();
    const data = await awaitWithAbort(port.get(FUND_COMPARE_BASKET_STORAGE_KEY), wait);
    return readEntries(data[FUND_COMPARE_BASKET_STORAGE_KEY]);
  }

  async function load(): Promise<FundCompareBasketItem[]> {
    return storage ? read(storage, waitSignal()) : [];
  }

  async function change(action: 'add' | 'remove' | 'clear', rawCode?: string, rawName?: string): Promise<FundBasketChange> {
    const port = storage;
    if (!port) throw new Error('浏览器本地存储不可用。');
    const wait = waitSignal();
    const commit = async (): Promise<FundBasketChange> => {
      const items = await read(port, wait);
      let status: FundBasketChange['status'];
      if (action === 'clear') {
        if (!items.length) return { status: 'missing', items };
        items.length = 0;
        status = 'cleared';
      } else {
        const code = normalizeFundCode(rawCode);
        if (!code) return { status: 'invalid', items };
        const existing = items.findIndex(item => item.code === code);
        if (action === 'add') {
          if (existing !== -1) return { status: 'duplicate', items };
          if (items.length === MAX_FUND_COMPARE_ITEMS) return { status: 'full', items };
          const name = normalizeFundName(rawName);
          items.push({ code, ...(name ? { name } : {}), addedAt: normalizeAddedAt(now()) });
          status = 'added';
        } else {
          if (existing === -1) return { status: 'missing', items };
          items.splice(existing, 1);
          status = 'removed';
        }
      }
      wait.throwIfAborted();
      // Keep the lock until the actual write settles, including after a UI timeout.
      await port.set({ [FUND_COMPARE_BASKET_STORAGE_KEY]: { version: BASKET_VERSION, items } });
      return { status, items };
    };
    const pending = (writes.get(port) ?? Promise.resolve()).then(() => {
      wait.throwIfAborted();
      return locks ? locks.request(FUND_COMPARE_BASKET_STORAGE_KEY, { signal: wait }, commit) : commit();
    });
    writes.set(port, pending.catch(() => {}));
    return awaitWithAbort(pending, wait);
  }

  return Object.freeze({ load,
    add: (code: string, name?: string) => change('add', code, name),
    remove: (code: string) => change('remove', code),
    clear: () => change('clear'),
  });
}
