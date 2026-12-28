import type { Conversation, ProviderConfig } from '../types/domain.ts';

interface ConversationIndexEntry {
  id: string;
  title?: string;
  updatedAt?: string;
  messageCount?: number;
}

import { normalizeProviderConfig } from './profiles.ts';
import { stripAutoVisualFromConversation } from './attachments.ts';

const PROVIDER_CONFIG_KEY = 'providerConfig';
const CONVERSATION_INDEX_KEY = 'conversationIndex';
const CONVERSATION_PREFIX = 'conversation:';
const TEMPORARY_CONVERSATION_KEY = 'temporaryConversation';
const TEMPORARY_LOCAL_STORAGE_BYTES = 4 * 1024 * 1024;
const TEMPORARY_DB_NAME = 'unk-ai-temporary-conversation';
const TEMPORARY_STORE = 'temporary';
const TEMPORARY_RECORD_KEY = 'current';

function localStorageArea() {
  const area = globalThis.chrome?.storage?.local;
  if (!area) throw new Error('chrome.storage.local is unavailable.');
  return area;
}

function clone<T>(value: T): T {
  if (value === undefined) return undefined as T;
  return JSON.parse(JSON.stringify(value));
}

function id() {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (typeof randomUUID !== 'function') {
    throw new Error('crypto.randomUUID is unavailable.');
  }
  return randomUUID.call(globalThis.crypto);
}

function now() {
  return new Date().toISOString();
}

async function read(keys: string | null) {
  return localStorageArea().get(keys === null ? null : keys);
}

async function requestPersistentStorage(): Promise<void> {
  // Persistence protects origin storage from eviction; it is not permission
  // to use chrome.storage.local. A denied hint must not discard the draft.
  await (globalThis.navigator?.storage as (StorageManager & { persist?: () => Promise<boolean> }) | undefined)?.persist?.().catch(() => {});
}

function openTemporaryDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('浏览器本地数据库不可用。'));
      return;
    }
    const request = indexedDB.open(TEMPORARY_DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(TEMPORARY_STORE)) {
        request.result.createObjectStore(TEMPORARY_STORE);
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error || new Error('无法打开临时会话数据库。'));
    request.onblocked = () => reject(new Error('临时会话数据库被其他窗口阻止，请关闭旧侧栏后重试。'));
  });
}

async function temporaryTransaction<T>(
  mode: 'readonly' | 'readwrite',
  operation: (store: IDBObjectStore, finish: (value: T) => void) => void,
): Promise<T> {
  const database = await openTemporaryDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = database.transaction([TEMPORARY_STORE], mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
      let result!: T;
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error('临时会话数据库读写失败。'));
      tx.onabort = () => reject(tx.error || new Error('临时会话数据库事务已取消。'));
      try {
        operation(tx.objectStore(TEMPORARY_STORE), (value) => { result = value; });
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    database.close();
  }
}

async function readTemporaryFromIdb(): Promise<Conversation | null> {
  if (!globalThis.indexedDB) return null;
  return temporaryTransaction<Conversation | null>('readonly', (store, finish) => {
    const request = store.get(TEMPORARY_RECORD_KEY);
    request.onsuccess = () => finish((request.result as Conversation | undefined) || null);
  });
}

async function writeTemporaryToIdb(conversation: Conversation): Promise<void> {
  await requestPersistentStorage();
  await temporaryTransaction<void>('readwrite', (store, finish) => {
    const request = store.put(conversation, TEMPORARY_RECORD_KEY);
    request.onsuccess = () => finish(undefined);
  });
}

async function clearTemporaryInIdb(): Promise<void> {
  if (!globalThis.indexedDB) return;
  const existing = await readTemporaryFromIdb();
  if (!existing) return;
  await temporaryTransaction<void>('readwrite', (store, finish) => {
    const request = store.delete(TEMPORARY_RECORD_KEY);
    request.onsuccess = () => finish(undefined);
  });
}

async function write(items: Record<string, unknown>): Promise<void> {
  const bytes = new Blob([JSON.stringify(items)]).size;
  if (bytes > 1024 * 1024) await requestPersistentStorage();
  await localStorageArea().set(items);
}

function validIndex(index: unknown): ConversationIndexEntry[] {
  return Array.isArray(index) ? index.filter((entry) => entry && typeof entry.id === 'string') : [];
}

function compareUpdatedAt(left: ConversationIndexEntry, right: ConversationIndexEntry): number {
  const difference = String(right.updatedAt).localeCompare(String(left.updatedAt));
  return difference || String(left.id).localeCompare(String(right.id));
}

function indexEntry(conversation: Conversation): ConversationIndexEntry {
  return {
    id: conversation.id,
    title: conversation.title,
    updatedAt: conversation.updatedAt,
    messageCount: Array.isArray(conversation.messages) ? conversation.messages.length : 0,
  };
}

function normalizeConversation(conversation: Conversation): Conversation {
  const normalized = clone(stripAutoVisualFromConversation(conversation));
  if (!Array.isArray(normalized.messages)) normalized.messages = [];
  for (const message of normalized.messages) {
    if (message?.status === 'streaming') {
      message.status = 'stopped';
      delete message.reasoningStartedAt;
      delete message.reasoningFinishedAt;
    }
  }
  return normalized;
}

/** Return the local provider configuration, or null when it has not been set. */
export async function getProviderConfig(): Promise<ProviderConfig | null> {
  const result = await read(PROVIDER_CONFIG_KEY);
  return normalizeProviderConfig(result[PROVIDER_CONFIG_KEY] as Parameters<typeof normalizeProviderConfig>[0]);
}

/** Save a versioned provider configuration without writing it anywhere else. */
export async function saveProviderConfig(config: Parameters<typeof normalizeProviderConfig>[0]): Promise<ProviderConfig> {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('Provider configuration must be an object.');
  }
  const saved: ProviderConfig = { ...normalizeProviderConfig(config)!, version: 4 };
  await write({ [PROVIDER_CONFIG_KEY]: saved });
  return clone(saved);
}

export async function listConversations(): Promise<ConversationIndexEntry[]> {
  const result = await read(CONVERSATION_INDEX_KEY);
  return validIndex(result[CONVERSATION_INDEX_KEY])
    .map(clone)
    .sort(compareUpdatedAt);
}

export async function getConversation(conversationId: string): Promise<Conversation | null> {
  if (typeof conversationId !== 'string' || !conversationId) return null;
  const key = `${CONVERSATION_PREFIX}${conversationId}`;
  const result = await read(key);
  return result[key] ? normalizeConversation(result[key] as Conversation) : null;
}

/** Persist the complete record before updating its index entry. */
export async function saveConversation(conversation: Conversation): Promise<Conversation> {
  if (!conversation || typeof conversation.id !== 'string' || !conversation.id) {
    throw new TypeError('A conversation with a valid id is required.');
  }

  const saved = normalizeConversation(conversation);
  saved.version = 1;
  await write({ [`${CONVERSATION_PREFIX}${saved.id}`]: saved });

  const result = await read(CONVERSATION_INDEX_KEY);
  const index = validIndex(result[CONVERSATION_INDEX_KEY])
    .filter((entry) => entry.id !== saved.id);
  index.push(indexEntry(saved));
  index.sort(compareUpdatedAt);
  await write({ [CONVERSATION_INDEX_KEY]: index });
  return clone(saved);
}

export async function createConversation(title = 'New conversation'): Promise<Conversation> {
  const timestamp = now();
  const conversation: Conversation = {
    version: 1,
    id: id(),
    title,
    createdAt: timestamp,
    updatedAt: timestamp,
    messages: [],
  };
  await saveConversation(conversation);
  return conversation;
}

export async function deleteConversation(conversationId: string): Promise<boolean> {
  if (typeof conversationId !== 'string' || !conversationId) return false;
  const key = `${CONVERSATION_PREFIX}${conversationId}`;
  const existing = await read(key);
  if (!existing[key]) return false;

  await localStorageArea().remove(key);
  const result = await read(CONVERSATION_INDEX_KEY);
  const index = validIndex(result[CONVERSATION_INDEX_KEY])
    .filter((entry) => entry.id !== conversationId);
  await write({ [CONVERSATION_INDEX_KEY]: index });
  return true;
}

/** There is deliberately only one temporary conversation key. */
export async function getTemporaryConversation(): Promise<Conversation | null> {
  const result = await read(TEMPORARY_CONVERSATION_KEY) as Partial<Record<typeof TEMPORARY_CONVERSATION_KEY, Conversation>>;
  if (result[TEMPORARY_CONVERSATION_KEY]) {
    return normalizeConversation({ ...result[TEMPORARY_CONVERSATION_KEY], storage: 'temporary' });
  }
  const overflow = await readTemporaryFromIdb().catch(() => null);
  return overflow ? normalizeConversation({ ...overflow, storage: 'temporary' }) : null;
}

export async function saveTemporaryConversation(conversation: Conversation): Promise<Conversation> {
  if (!conversation || typeof conversation.id !== 'string' || !conversation.id) {
    throw new TypeError('A conversation with a valid id is required.');
  }
  const saved = normalizeConversation({ ...conversation, storage: 'temporary' });
  saved.version = 2;
  const bytes = new Blob([JSON.stringify({ [TEMPORARY_CONVERSATION_KEY]: saved })]).size;
  if (bytes > TEMPORARY_LOCAL_STORAGE_BYTES && globalThis.indexedDB) {
    await writeTemporaryToIdb(saved);
    await localStorageArea().remove(TEMPORARY_CONVERSATION_KEY);
    return clone(saved);
  }
  try {
    await write({ [TEMPORARY_CONVERSATION_KEY]: saved });
  } catch (error) {
    if (globalThis.indexedDB && /quota|QUOTA_BYTES/i.test(String((error as Error)?.message || ''))) {
      await writeTemporaryToIdb(saved);
      await localStorageArea().remove(TEMPORARY_CONVERSATION_KEY).catch(() => {});
      return clone(saved);
    }
    throw error;
  }
  await clearTemporaryInIdb().catch(() => {});
  return clone(saved);
}

export async function clearTemporaryConversation() {
  await localStorageArea().remove(TEMPORARY_CONVERSATION_KEY);
  await clearTemporaryInIdb().catch(() => {});
}

/** Read older records that were stored entirely in chrome.storage.local. */
export async function listLegacyConversationRecords(): Promise<Conversation[]> {
  const result = await read(null) as Record<string, Conversation>;
  return Object.entries(result)
    .filter(([key, value]) => key.startsWith(CONVERSATION_PREFIX) && value?.id && Array.isArray(value.messages))
    .map(([, value]) => normalizeConversation({ ...value, storage: 'legacy' }));
}

export async function removeLegacyConversationRecords(ids: readonly string[]): Promise<void> {
  const keys = [...new Set((ids || []).map((id) => `${CONVERSATION_PREFIX}${id}`))];
  if (keys.length) await localStorageArea().remove(keys);
}
