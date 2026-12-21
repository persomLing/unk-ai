import { awaitWithAbort } from '../../../utils/abortable.ts';

export const PLUGIN_RECORD_LIMIT = 4 * 1024 * 1024;
type Entry = { revision: string; bytes: number; json: string };
type Command = { kind: 'load' | 'clear' } | { kind: 'save'; expected: string | null; entry: Entry };

export function createPluginRecordStore(factory = globalThis.indexedDB) {
  async function transact<T>(id: string, owner: AbortSignal, command: Command, read: (entry?: Entry) => T): Promise<T> {
    const signal = AbortSignal.any([owner, AbortSignal.timeout(5000)]);
    signal.throwIfAborted();
    if (!factory) {
      if (command.kind !== 'save') return read();
      throw new Error('本机数据库不可用。');
    }
    const opened = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open('unk-plugin-records', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('records');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        if (signal.aborted) request.result.close();
        resolve(request.result);
      };
    });
    const db = await awaitWithAbort(opened, signal);
    try {
      signal.throwIfAborted();
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction('records', command.kind === 'load' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('records');
        let result: T;
        let error: unknown;
        const cancel = () => { try { tx.abort(); } catch { /* Transaction already completed. */ } };
        const finish = () => signal.removeEventListener('abort', cancel);
        tx.oncomplete = () => { finish(); resolve(result); };
        tx.onabort = () => { finish(); reject(error ?? tx.error ?? signal.reason ?? new Error('数据库事务未完成。')); };
        signal.addEventListener('abort', cancel, { once: true });
        if (command.kind === 'clear') {
          result = read();
          store.delete(id);
          return;
        }
        const request = store.get(id);
        request.onsuccess = () => {
          try {
            signal.throwIfAborted();
            const existing = request.result as Entry | undefined;
            if (command.kind === 'save') {
              if ((existing?.revision ?? null) !== command.expected) {
                throw new Error('本机数据已在另一窗口修改，请重新打开工作台。');
              }
              store.put(command.entry, id);
            }
            result = read(existing);
          } catch (cause) { error = cause; cancel(); }
        };
      });
    } finally { db.close(); }
  }
  return {
    load: (id: string, signal: AbortSignal) => transact(id, signal, { kind: 'load' },
      entry => entry ? { revision: entry.revision, value: JSON.parse(entry.json) as unknown } : null),
    bytes: (id: string, signal: AbortSignal) => transact(id, signal, { kind: 'load' }, entry => entry?.bytes ?? 0),
    clear: (id: string, signal: AbortSignal) => transact(id, signal, { kind: 'clear' }, () => undefined),
    async save(id: string, expected: string | null, value: unknown, signal: AbortSignal) {
      signal.throwIfAborted();
      const json = JSON.stringify(value);
      if (json === undefined) throw new Error('工作台数据必须可保存为 JSON。');
      const bytes = new TextEncoder().encode(json).length;
      if (bytes > PLUGIN_RECORD_LIMIT) throw new Error('工作台数据超过 4 MiB，请先导出并清理历史记录。');
      const entry = { revision: crypto.randomUUID(), bytes, json };
      return transact(id, signal, { kind: 'save', expected, entry }, () => entry.revision);
    },
  };
}
