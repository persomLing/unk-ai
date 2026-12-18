import type { Conversation, Message } from '../types/domain.ts';
import type { ConversationDirectoryHandle } from './local-directory.ts';

import { restoreDirectoryTarget, storeDirectoryTarget } from './native-helper-client.ts';

export interface PendingConversationWrite {
  alreadyRestored?: false;
  id: string;
  revision: string;
  conversation: Conversation;
  directoryHandle: ConversationDirectoryHandle | null;
  queuedAt: string;
  error: string;
}

interface DeletionKey { id: string; token: string; deletedAt: string }
interface DeletedConversation extends DeletionKey {
  state: 'pending' | 'deleted';
  conversation: Conversation;
  directoryHandle: ConversationDirectoryHandle | null;
  revision: string | null;
  diskFingerprint: string | null;
  error: string;
  completedAt?: string;
  generation?: never;
}
function storeEntry(entry: PendingConversationWrite | DeletedConversation) {
  return { ...entry, directoryHandle: storeDirectoryTarget(entry.directoryHandle) };
}

function restoreEntry<T extends PendingConversationWrite | DeletedConversation>(
  entry: Omit<T, 'directoryHandle'> & { directoryHandle: ReturnType<typeof storeDirectoryTarget> },
): T {
  return { ...entry, directoryHandle: restoreDirectoryTarget(entry.directoryHandle) } as T;
}

interface RestoredConversation extends DeletionKey {
  state: 'restored';
  generation: string;
  restoredAt: string;
  conversation?: never;
}
type DeletionRecord = DeletedConversation | RestoredConversation;
interface AlreadyRestored { alreadyRestored: true; id: string; storageGeneration: string }

export interface StageWriteOptions {
  expectedRevision?: number;
  guarded?: boolean;
  preferencesChanged?: boolean;
  loadedTimeline?: { value: string; revision: number };
}
interface StageDeletionOptions {
  token?: string;
  diskFingerprint?: string | null;
  deletedAt?: string;
  expectedPendingRevision?: string | null;
}
type TransactionAction<T> = (tx: IDBTransaction, finish: (value: T) => void, fail: (error: unknown) => void) => void;
type LegacyRevision = number | ReturnType<typeof writeRevisionRecord> | null | undefined;

const DATABASE_NAME = 'unk-ai-conversation-sync';
const OUTBOX = 'outbox';
const TARGETS = 'targets';
const TRASH = 'trash';
const REVISIONS = 'revisions';
const localQueues = new Map<string, Promise<unknown>>();

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('浏览器本地数据库不可用，无法安全保存会话。'));
      return;
    }
    const request = indexedDB.open(DATABASE_NAME, 3);
    request.onupgradeneeded = () => {
      for (const name of [OUTBOX, TARGETS, TRASH, REVISIONS]) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error || new Error('无法打开会话同步数据库。'));
    request.onblocked = () => reject(new Error('会话同步数据库升级被其他窗口阻止，请关闭旧侧栏后重试。'));
  });
}

async function transaction<T>(stores: string[], mode: 'readonly' | 'readwrite', operation: TransactionAction<T>): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = database.transaction(stores, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
      let result: T;
      let failure: unknown;
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(failure || tx.error || new Error('会话同步数据库写入失败。'));
      tx.onabort = () => reject(failure || tx.error || new Error('会话同步数据库事务已取消。'));
      try {
        operation(tx, (value) => { result = value; }, (error) => { failure = error; tx.abort(); });
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    database.close();
  }
}

/**
 * Serialize disk access for one conversation across side panels. Browser
 * commits do not take this lock: a disconnected disk must not block the outbox.
 * A caller timing out must keep the operation (and its lock) alive until the
 * actual writer has finished, otherwise an older writer can close last.
 */
export function withConversationSyncLock<T>(operation: () => T | PromiseLike<T>, conversationId = 'legacy'): Promise<T> {
  const key = `unk-ai-conversation-sync:${conversationId}`;
  const pending = (localQueues.get(key) || Promise.resolve()).catch(() => {}).then(() => {
    const locks = globalThis.navigator?.locks;
    return locks?.request ? locks.request(key, operation) as Promise<T> : operation();
  });
  localQueues.set(key, pending);
  const cleanup = () => {
    if (localQueues.get(key) === pending) localQueues.delete(key);
  };
  pending.then(cleanup, cleanup);
  return pending;
}

function requireConversationId(conversation: Conversation): void {
  if (!conversation || typeof conversation.id !== 'string' || !conversation.id) {
    throw new TypeError('A conversation with a valid id is required.');
  }
}

function revisionNumber(record: LegacyRevision): number {
  return typeof record === 'number' ? record : record?.number || 0;
}

export function conversationTimeline(conversation: Conversation): string {
  return JSON.stringify((conversation.messages || []).map(message => [message.id, message.role, message.runId || '']));
}

// Older revision records lack this counter. Keep only the revision here, never a
// duplicate of the skill body or the image bytes in the long-lived index.
function writeRevisionRecord(conversation: Conversation, timeline: string, preferenceRevision = 0) {
  const assistants = (conversation.messages || []).filter(message => message.role === 'assistant' && message.terminalRunId === message.runId && message.runId);
  return {
    number: conversation.writeRevision,
    timelineRevision: conversation.writeTimelineRevision,
    preferenceRevision,
    timeline,
    title: conversation.title,
    autoTitle: conversation.autoTitle,
    assistants: assistants.map(message => ({
      id: message.id, runId: message.runId, status: message.status, runRevision: message.runRevision || 0,
      suggestions: message.suggestions,
      imageIds: (message.attachments || []).filter(item => item.type === 'image').map(item => item.id),
    })),
  };
}

export class ConversationMergeRequired extends Error {
  readonly revision: number;
  constructor(revision: number) {
    super('会话偏好或图片已更新，需要重新核对。');
    this.revision = revision;
  }
}

function protectCommittedResults(conversation: Conversation, previous: LegacyRevision, guarded: boolean): Conversation | null | ConversationMergeRequired {
  if (!previous || typeof previous === 'number') return conversation;
  const assistants = new Map(previous.assistants.map(item => [item.id, item]));
  let missingImage = false;
  const messages = (conversation.messages || []).map(message => {
    const saved = assistants.get(message.id);
    if (!saved || saved.runId !== message.runId) return message;
    if (guarded && (message.terminalRunId !== saved.runId || message.status !== saved.status)) return null;
    if (guarded && saved.imageIds.some(id => !message.attachments?.some(item => item.type === 'image' && item.id === id))) missingImage = true;
    if (message.terminalRunId !== saved.runId || message.status !== saved.status) return message;
    const suggestions = message.suggestions?.length ? message.suggestions : saved.suggestions;
    return { ...message, ...(suggestions?.length ? { suggestions } : {}), runRevision: Math.max(message.runRevision || 0, saved.runRevision) };
  });
  if (messages.includes(null)) return null;
  if (missingImage || (guarded && (previous.preferenceRevision ?? 0) > (conversation.writeRevision ?? 0))) {
    return new ConversationMergeRequired(revisionNumber(previous));
  }
  const newerTitle = conversation.titleSource !== 'manual' && (previous.autoTitle?.turns || 0) > (conversation.autoTitle?.turns || 0);
  return { ...conversation, messages: messages as Message[], ...(newerTitle ? { title: previous.title, autoTitle: previous.autoTitle } : {}) };
}

export function staleRevisionError() {
  const error = new Error('会话保存版本已变化，未覆盖更新的对话。请重新打开后重试。');
  (error as Error & { code: string }).code = 'CONVERSATION_REVISION_CHANGED';
  return error;
}

export function getConversationWriteRevision(id: string): Promise<number> {
  return transaction([REVISIONS], 'readonly', (tx, finish) => {
    const request = tx.objectStore(REVISIONS).get(id);
    request.onsuccess = () => finish(revisionNumber(request.result));
  });
}

export function stageConversationWrite(conversation: Conversation, selectedDirectory: ConversationDirectoryHandle | null, { expectedRevision, guarded = false, loadedTimeline, preferencesChanged }: StageWriteOptions = {}): Promise<PendingConversationWrite> {
  requireConversationId(conversation);
  return transaction([OUTBOX, TARGETS, TRASH, REVISIONS], 'readwrite', (tx, finish, fail) => {
    const targets = tx.objectStore(TARGETS);
    const lifecycle = tx.objectStore(TRASH).get(conversation.id);
    lifecycle.onsuccess = () => {
      const deleted = lifecycle.result;
      if (deleted && deleted.state !== 'restored') {
        const error = new Error('该会话已删除，迟到的保存不会重新创建它。');
        (error as Error & { code: string }).code = 'CONVERSATION_DELETED';
        fail(error);
        return;
      }
      if (deleted?.generation && conversation.storageGeneration !== deleted.generation) {
        const error = new Error('该会话的旧保存版本已失效，请重新打开恢复后的对话。');
        (error as Error & { code: string }).code = 'CONVERSATION_GENERATION_MISMATCH';
        fail(error);
        return;
      }
      const request = targets.get(conversation.id);
      request.onsuccess = () => {
        // A folder switch must never redirect an already-bound conversation.
        const directoryHandle = restoreDirectoryTarget(request.result) || selectedDirectory || null;
        const revisions = tx.objectStore(REVISIONS);
        const previous = revisions.get(conversation.id);
        previous.onsuccess = () => {
          const current = revisionNumber(previous.result);
          const timeline = conversationTimeline(conversation);
          // A CAS mutation has loaded the durable timeline before changing any fields.
          // In older files its baseline is zero until the first structural edit.
          const baseline = expectedRevision === undefined ? null : loadedTimeline;
          const priorTimeline = previous.result?.timeline ?? baseline?.value;
          const priorTimelineRevision = previous.result?.timelineRevision ?? baseline?.revision;
          const sameTimeline = Number.isSafeInteger(priorTimelineRevision) && priorTimeline === timeline;
          const staleTimeline = guarded && Number.isSafeInteger(priorTimelineRevision) && !sameTimeline
            && (conversation.writeTimelineRevision ?? 0) !== priorTimelineRevision;
          if (staleTimeline || (expectedRevision !== undefined && expectedRevision !== current)) {
            fail(staleRevisionError());
            return;
          }
          const protectedConversation = protectCommittedResults(conversation, previous.result, guarded);
          if (!protectedConversation) { fail(staleRevisionError()); return; }
          if (protectedConversation instanceof ConversationMergeRequired) {
            fail(expectedRevision === undefined ? protectedConversation : staleRevisionError());
            return;
          }
          const nextRevision = Math.max(current, Number.isSafeInteger(conversation.writeRevision) ? conversation.writeRevision! : 0) + 1;
          const writeTimelineRevision = sameTimeline ? priorTimelineRevision : nextRevision;
          const entry = {
            id: conversation.id,
            revision: globalThis.crypto.randomUUID(),
            conversation: { ...protectedConversation, writeRevision: nextRevision, writeTimelineRevision, syncDirectoryName: directoryHandle?.name || '' },
            directoryHandle,
            queuedAt: new Date().toISOString(),
            error: '',
          };
          if (directoryHandle) targets.put(storeDirectoryTarget(directoryHandle), conversation.id);
          const preferenceRevision = preferencesChanged ? nextRevision : previous.result?.preferenceRevision ?? 0;
          revisions.put(writeRevisionRecord(entry.conversation, timeline, preferenceRevision), conversation.id);
          tx.objectStore(OUTBOX).put(storeEntry(entry), conversation.id);
          finish(entry);
        };
      };
    };
  });
}

export function getConversationDeletion(id: string): Promise<DeletionRecord | null> {
  return transaction([TRASH], 'readonly', (tx, finish) => {
    const request = tx.objectStore(TRASH).get(id);
    request.onsuccess = () => finish(request.result && request.result.state !== 'restored'
      ? restoreEntry<DeletedConversation>(request.result) : request.result || null);
  });
}

export function listConversationDeletions(): Promise<DeletionRecord[]> {
  return transaction([TRASH], 'readonly', (tx, finish) => {
    const request = tx.objectStore(TRASH).getAll();
    request.onsuccess = () => finish(request.result.map(item =>
      item.state === 'restored' ? item : restoreEntry<DeletedConversation>(item)));
  });
}

/** The backup, tombstone and outbox removal commit together before touching disk. */
export function stageConversationDeletion(id: string, candidate: Conversation | null, directoryHandle: ConversationDirectoryHandle | null, { token, diskFingerprint, deletedAt, expectedPendingRevision }: StageDeletionOptions = {}): Promise<DeletedConversation> {
  if (typeof id !== 'string' || !id || !token) throw new TypeError('A conversation id and deletion token are required.');
  return transaction([OUTBOX, TARGETS, TRASH], 'readwrite', (tx, finish, fail) => {
    const trash = tx.objectStore(TRASH);
    const previous = trash.get(id);
    previous.onsuccess = () => {
      if (previous.result && previous.result.state !== 'restored') {
        if (previous.result.token === token) finish(restoreEntry<DeletedConversation>(previous.result));
        else fail(new Error('该会话已经删除，请使用原删除记录撤销。'));
        return;
      }
      const outbox = tx.objectStore(OUTBOX);
      const pending = outbox.get(id);
      pending.onsuccess = () => {
        if (expectedPendingRevision !== undefined && (pending.result?.revision || null) !== expectedPendingRevision) {
          const error = new Error('会话保存版本已变化，请重新核对后删除。');
          (error as Error & { code: string }).code = 'CONVERSATION_REVISION_CHANGED';
          fail(error);
          return;
        }
        // A new commit may arrive while the caller reads the old disk record.
        // Its complete durable revision is the only valid undo snapshot.
        const conversation = pending.result?.conversation || candidate;
        if (!conversation?.id || conversation.id !== id || conversation.storage === 'temporary') {
          fail(new Error('未找到可删除的本地会话，临时对话不能在历史列表中删除。'));
          return;
        }
        const entry: DeletedConversation = {
          id, token, state: 'pending', conversation,
          directoryHandle: directoryHandle || null,
          revision: pending.result?.revision || null,
          diskFingerprint: diskFingerprint || null,
          deletedAt: deletedAt || new Date().toISOString(),
          error: '',
        };
        trash.put(storeEntry(entry), id);
        outbox.delete(id);
        if (entry.directoryHandle) tx.objectStore(TARGETS).put(storeDirectoryTarget(entry.directoryHandle), id);
        finish(entry);
      };
    };
  });
}

export function updateConversationDeletion(id: string, token: string, patch: Partial<Pick<DeletedConversation, 'state' | 'completedAt' | 'error'>>): Promise<boolean> {
  return transaction([TRASH], 'readwrite', (tx, finish) => {
    const store = tx.objectStore(TRASH);
    const request = store.get(id);
    request.onsuccess = () => {
      const current = request.result;
      if (!current || current.token !== token || current.state === 'restored') { finish(false); return; }
      store.put({ ...current, ...patch, id, token }, id);
      finish(true);
    };
  });
}

/** Undo creates one new outbox revision and invalidates every pre-delete snapshot. */
export function restoreConversationDeletion(id: string, token: string): Promise<PendingConversationWrite | AlreadyRestored> {
  return transaction([OUTBOX, TARGETS, TRASH, REVISIONS], 'readwrite', (tx, finish, fail) => {
    const trash = tx.objectStore(TRASH);
    const request = trash.get(id);
    request.onsuccess = () => {
      const deleted = request.result;
      if (!deleted || deleted.token !== token) { fail(new Error('删除记录已变化，无法覆盖当前会话。')); return; }
      if (deleted.state === 'restored') { finish({ alreadyRestored: true, id, storageGeneration: deleted.generation }); return; }
      if (!deleted.conversation) { fail(new Error('该删除记录没有可恢复的备份。')); return; }
      const outbox = tx.objectStore(OUTBOX);
      const pending = outbox.get(id);
      pending.onsuccess = () => {
        if (pending.result) { fail(new Error('已有新的会话内容，撤销不会覆盖它。')); return; }
        const revisions = tx.objectStore(REVISIONS);
        const previous = revisions.get(id);
        previous.onsuccess = () => {
          const generation = globalThis.crypto.randomUUID();
          const directoryHandle = restoreDirectoryTarget(deleted.directoryHandle);
          const writeRevision = Math.max(revisionNumber(previous.result), deleted.conversation.writeRevision || 0) + 1;
          const entry: PendingConversationWrite = {
            id, revision: globalThis.crypto.randomUUID(),
            conversation: { ...deleted.conversation, storage: 'local', storageGeneration: generation,
              writeRevision, writeTimelineRevision: writeRevision, syncDirectoryName: directoryHandle?.name || '' },
            directoryHandle,
            queuedAt: new Date().toISOString(), error: '',
          };
          outbox.put(storeEntry(entry), id);
          revisions.put(writeRevisionRecord(entry.conversation, conversationTimeline(entry.conversation)), id);
          if (entry.directoryHandle) tx.objectStore(TARGETS).put(storeDirectoryTarget(entry.directoryHandle), id);
          // Retain only the generation fence once the full record is durable in
          // the outbox. Repeating undo cannot replay the old backup over new data.
          trash.put({ id, token, state: 'restored', generation, deletedAt: deleted.deletedAt, restoredAt: new Date().toISOString() }, id);
          finish(entry);
        };
      };
    };
  });
}

export function listPendingConversationWrites(): Promise<PendingConversationWrite[]> {
  return transaction([OUTBOX], 'readonly', (tx, finish) => {
    const request = tx.objectStore(OUTBOX).getAll();
    request.onsuccess = () => finish(request.result.map(item => restoreEntry<PendingConversationWrite>(item)));
  });
}

export function getPendingConversationWrite(id: string): Promise<PendingConversationWrite | null> {
  return transaction([OUTBOX], 'readonly', (tx, finish) => {
    const request = tx.objectStore(OUTBOX).get(id);
    request.onsuccess = () => finish(request.result ? restoreEntry<PendingConversationWrite>(request.result) : null);
  });
}

export function getConversationWriteTarget(id: string): Promise<ConversationDirectoryHandle | null> {
  return transaction([TARGETS], 'readonly', (tx, finish) => {
    const request = tx.objectStore(TARGETS).get(id);
    request.onsuccess = () => finish(restoreDirectoryTarget(request.result));
  });
}

export function bindConversationWriteTarget(id: string, directoryHandle: ConversationDirectoryHandle | null): Promise<void> {
  if (!directoryHandle) return Promise.resolve();
  return transaction([TARGETS], 'readwrite', (tx) => {
    tx.objectStore(TARGETS).put(storeDirectoryTarget(directoryHandle), id);
  });
}

export function updatePendingConversationWrite(entry: PendingConversationWrite): Promise<boolean> {
  return transaction([OUTBOX, TARGETS], 'readwrite', (tx, finish) => {
    const store = tx.objectStore(OUTBOX);
    const request = store.get(entry.id);
    request.onsuccess = () => {
      if (request.result?.revision !== entry.revision) {
        finish(false);
        return;
      }
      store.put(storeEntry(entry), entry.id);
      if (entry.directoryHandle) tx.objectStore(TARGETS).put(storeDirectoryTarget(entry.directoryHandle), entry.id);
      finish(true);
    };
  });
}

export function acknowledgeConversationWrite(id: string, revision: string): Promise<void> {
  return transaction([OUTBOX], 'readwrite', (tx) => {
    const store = tx.objectStore(OUTBOX);
    const request = store.get(id);
    request.onsuccess = () => {
      if (request.result?.revision === revision) store.delete(id);
    };
  });
}

export function forgetConversationWrite(id: string, revision?: string | null): Promise<void> {
  return transaction([OUTBOX, TARGETS], 'readwrite', (tx) => {
    const store = tx.objectStore(OUTBOX);
    const request = store.get(id);
    request.onsuccess = () => {
      // A commit made while deletion was waiting on the disk is still durable.
      if (revision !== undefined && (request.result?.revision || null) !== revision) return;
      store.delete(id);
      tx.objectStore(TARGETS).delete(id);
    };
  });
}
