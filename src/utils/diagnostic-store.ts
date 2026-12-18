import type { DiagnosticErrorDetails, StoredDiagnostic } from './diagnostic-schema.ts';
import type { ConversationDirectoryHandle } from './local-directory.ts';

export interface DiagnosticEntry {
  id: string;
  date: string;
  record: StoredDiagnostic;
  bytes: number;
  directoryHandle: ConversationDirectoryHandle | null;
  batchId: string | null;
}
export interface DiagnosticBatch { id: string; date: string; directoryHandle: ConversationDirectoryHandle; content: string }
export interface DiagnosticState {
  version: 1;
  salt: string;
  ownerId: string;
  startedAt: string | null;
  links: { kind: string; id: string; conversationId: string; at: string }[];
  entries: DiagnosticEntry[];
  batches: DiagnosticBatch[];
  dropped: { overflow: number; expired: number; unavailable: number; associations: number };
  lastWriteAt: string | null;
  lastError: DiagnosticErrorDetails | null | undefined;
}

export interface DiagnosticStore {
  read(): Promise<DiagnosticState>;
  update<T>(mutator: (state: DiagnosticState) => T): Promise<T>;
}

import { DIAGNOSTIC_VERSION, diagnosticError } from './diagnostic-schema.ts';
import { restoreDirectoryTarget, storeDirectoryTarget } from './native-helper-client.ts';

type StoredTarget = ReturnType<typeof storeDirectoryTarget>;
type PersistedDiagnosticState = Omit<DiagnosticState, 'entries' | 'batches'> & {
  entries: (Omit<DiagnosticEntry, 'directoryHandle'> & { directoryHandle: StoredTarget })[];
  batches: (Omit<DiagnosticBatch, 'directoryHandle'> & { directoryHandle: NonNullable<StoredTarget> })[];
};

// File System Access handles remain cloneable as-is. Native helper handles are
// RPC proxies containing functions; persist their root identity, not the proxy.
// Old v1 records containing browser handles still deserialize unchanged.
function persistState(state: DiagnosticState): PersistedDiagnosticState {
  return {
    ...state,
    entries: state.entries.map(entry => ({ ...entry, directoryHandle: storeDirectoryTarget(entry.directoryHandle) })),
    batches: state.batches.map(batch => {
      const directoryHandle = storeDirectoryTarget(batch.directoryHandle);
      if (!directoryHandle) throw diagnosticError('ERR_DIAGNOSTIC_DIRECTORY', 'invalid-data');
      return { ...batch, directoryHandle };
    }),
  };
}

function restoreState(state: PersistedDiagnosticState): DiagnosticState {
  return {
    ...state,
    entries: state.entries.map(entry => ({ ...entry, directoryHandle: restoreDirectoryTarget(entry.directoryHandle) })),
    batches: state.batches.map(batch => {
      const directoryHandle = restoreDirectoryTarget(batch.directoryHandle);
      if (!directoryHandle) throw diagnosticError('ERR_DIAGNOSTIC_DIRECTORY', 'invalid-data');
      return { ...batch, directoryHandle };
    }),
  };
}


export function emptyDiagnosticState(): DiagnosticState {
  return { version: DIAGNOSTIC_VERSION, salt: '', ownerId: '', startedAt: null, links: [], entries: [], batches: [], dropped: { overflow: 0, expired: 0, unavailable: 0, associations: 0 }, lastWriteAt: null, lastError: null };
}

/** One atomic state transaction makes append/claims/counters safe across extension contexts. */
export function createDiagnosticStore({ indexedDB, timeoutMs = 1000 }: { indexedDB?: IDBFactory; timeoutMs?: number } = {}): DiagnosticStore {
  function open() {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const databaseApi = indexedDB || globalThis.indexedDB;
      if (!databaseApi) { reject(diagnosticError('ERR_DIAGNOSTIC_DATABASE', 'storage-unavailable')); return; }
      let ended = false;
      const timer = setTimeout(() => { ended = true; reject(diagnosticError('ERR_DIAGNOSTIC_TIMEOUT', 'timeout', 'TimeoutError')); }, timeoutMs);
      let request;
      try { request = databaseApi.open('unk-ai-diagnostics', 1); }
      catch (error) { clearTimeout(timer); reject(error); return; }
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('state')) request.result.createObjectStore('state');
      };
      request.onsuccess = () => {
        if (ended) { request.result.close(); return; }
        ended = true; clearTimeout(timer);
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      const fail = () => { if (!ended) { ended = true; clearTimeout(timer); reject(request.error || diagnosticError('ERR_DIAGNOSTIC_DATABASE', 'storage-unavailable')); } };
      request.onerror = fail;
      request.onblocked = fail;
    });
  }

  async function transaction<T = DiagnosticState>(mutator?: (state: DiagnosticState) => T): Promise<T> {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction('state', mutator ? 'readwrite' : 'readonly');
        let result: T;
        let failure: unknown;
        const timer = setTimeout(() => {
          failure = diagnosticError('ERR_DIAGNOSTIC_TIMEOUT', 'timeout', 'TimeoutError');
          try { tx.abort(); } catch { reject(failure); }
        }, timeoutMs);
        tx.oncomplete = () => { clearTimeout(timer); resolve(result); };
        tx.onerror = tx.onabort = () => { clearTimeout(timer); reject(failure || tx.error || diagnosticError('ERR_DIAGNOSTIC_DATABASE', 'storage-failed')); };
        const store = tx.objectStore('state');
        const request = store.get('current');
        request.onsuccess = () => {
          try {
            const stored: PersistedDiagnosticState | undefined = request.result;
            if (stored && stored.version !== DIAGNOSTIC_VERSION) throw diagnosticError('ERR_DIAGNOSTIC_VERSION', 'database-version');
            const state = stored ? restoreState(stored) : emptyDiagnosticState();
            if (mutator) {
              result = mutator(state);
              if ((result as { then?: unknown })?.then) throw diagnosticError('ERR_DIAGNOSTIC_ASYNC_MUTATION', 'invalid-data');
              store.put(persistState(state), 'current');
            } else result = state as T;
          } catch (error) { failure = error; tx.abort(); }
        };
      });
    } finally { db.close(); }
  }
  return { read: () => transaction(), update: mutator => transaction(mutator) };
}
