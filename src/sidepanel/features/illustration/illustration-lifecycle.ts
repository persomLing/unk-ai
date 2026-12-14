import type { Conversation, IllustrationLayout, IllustrationPlacement, ImageAttachment, Message, TurnRef } from '../../../types/domain.ts';
import type { AssistantPatch, ConversationRepository, TurnPair } from '../../../app/conversation-repository.ts';

export interface IllustrationItem {
  id: string;
  name?: string;
  placement?: IllustrationPlacement | null;
  layout?: IllustrationLayout | null;
  status?: string;
  phase?: string;
  kind?: string;
  reason?: string;
  time?: number;
  videoFrame?: ImageAttachment['videoFrame'];
  videoGenerated?: boolean;
}

export interface IllustrationInfo {
  version?: number;
  status?: string;
  mode?: string;
  phase?: string;
  items?: IllustrationItem[];
  skipped?: { reason?: string; httpStatus?: number }[];
  warnings?: unknown[];
  embedded?: number;
  reason?: string;
  httpStatus?: number;
}

export interface IllustrationJob {
  ref: TurnRef;
  signal: AbortSignal;
  owned(): TurnPair | null;
  read(): TurnPair | null;
  commit(patch: IllustrationPatch): boolean;
  finish(): void;
  cancel(reason?: unknown): void;
}

export type IllustrationPatch = Pick<AssistantPatch, 'attachments' | 'illustration' | 'videoIllustration'>;
export type IllustrationPersistence = (update: { ref: TurnRef; content: Message['content']; runRevision: number;
  patch: IllustrationPatch; isLatest(): boolean }) => void;

interface ScopeOptions {
  repository: Pick<ConversationRepository, 'get' | 'decorate' | 'schedule'> & Partial<Pick<ConversationRepository, 'hold'>>;
  isCurrent?: (ref: TurnRef) => boolean;
  persist?: IllustrationPersistence;
  onCancel?: (job: IllustrationJob) => void;
}

type StageOptions = { signal?: AbortSignal; timeoutMs?: number; message?: string };
type FailureInput = { name?: string; message?: string; code?: string; status?: number };
type FailureProfile = { apiKey?: string | null; imageProfile?: { apiKey?: string | null; model?: string } | null };
export type IllustrationFailure = {
  version: 1; status: 'unavailable'; reason: string; httpStatus?: number; message?: string;
};

import { awaitWithAbort } from '../../../utils/abortable.ts';

export const illustrationKey = (ref: TurnRef) => JSON.stringify([ref.conversationId, ref.turnId, ref.runId, ref.assistantId, ref.userId]);

/** Illustration patches carry only the newly accepted attachments. */
export function mergeIllustrationPatch(assistant: Pick<Message, 'attachments'>, patch: IllustrationPatch): IllustrationPatch {
  if (!patch.attachments?.length) return patch;
  const existing = assistant.attachments || [];
  const ids = new Set(existing.map(item => item.id));
  return { ...patch, attachments: [...existing, ...patch.attachments.filter(item => !ids.has(item.id))] };
}

export function createIllustrationScope({ repository, isCurrent = () => true, persist, onCancel = () => {} }: ScopeOptions) {
  const jobs = new Map<string, IllustrationJob>();
  let disposed = false;
  const complete = (pair: TurnPair | null, ref: TurnRef): pair is TurnPair => Boolean(pair
    && pair.assistant.status === 'complete' && pair.assistant.terminalRunId === ref.runId);
  function owned(ref: TurnRef): TurnPair | null {
    if (disposed || !isCurrent(ref)) return null;
    const pair = repository.get(ref);
    return complete(pair, ref) ? pair : null;
  }
  function open(ref: TurnRef, initial: TurnPair): IllustrationJob {
    const key = illustrationKey(ref), controller = new AbortController();
    const releaseHold = repository.hold?.(ref) || (() => {});
    const content = initial.assistant.content;
    const snapshot = { ...initial, assistant: { ...initial.assistant } };
    let publication = 0;
    function lookup() {
      const current = isCurrent(ref);
      if (disposed || (!current && !persist)) return null;
      const live = repository.get(ref);
      if (live && (!complete(live, ref) || live.assistant.content !== content)) return null;
      // A detached repository copy must not gain revisions before storage accepts the patch.
      return current ? live && { pair: live, visible: true } : { pair: snapshot, visible: false };
    }
    const job: IllustrationJob = { ref, signal: controller.signal,
      owned: () => lookup()?.pair ?? null,
      read: () => controller.signal.aborted ? null : job.owned(),
      commit(patch) {
        const target = lookup();
        if (!target || controller.signal.aborted) return false;
        const decoration = mergeIllustrationPatch(target.pair.assistant, patch);
        if (target.visible) {
          if (!repository.decorate(ref, decoration)) return true;
          if (!persist) { repository.schedule(ref); return true; }
          snapshot.assistant = { ...target.pair.assistant,
            runRevision: Math.max(target.pair.assistant.runRevision || 0, (snapshot.assistant.runRevision || 0) + 1) };
        } else {
          Object.assign(snapshot.assistant, structuredClone(decoration));
          snapshot.assistant.runRevision = (snapshot.assistant.runRevision || 0) + 1;
        }
        const published = ++publication;
        persist?.({ ref, content, runRevision: snapshot.assistant.runRevision || 0, patch: structuredClone(patch),
          isLatest: () => published === publication });
        return true;
      },
      finish() {
        if (jobs.get(key) === job) jobs.delete(key);
        releaseHold();
      },
      cancel(reason) {
        if (controller.signal.aborted) return;
        try { onCancel(job); } catch { /* Cancellation must still revoke every job. */ }
        finally { controller.abort(reason); job.finish(); }
      },
    };
    jobs.set(key, job);
    return job;
  }
  function cancelWhere(matches: (ref: TurnRef) => boolean, reason: unknown = new DOMException('配图已取消。', 'AbortError')) {
    let changed = false;
    for (const job of [...jobs.values()]) if (matches(job.ref)) { job.cancel(reason); changed = true; }
    return changed;
  }
  const cancel = (assistantId?: string, reason?: unknown) => cancelWhere(ref => !assistantId || ref.assistantId === assistantId, reason);
  return Object.freeze({ owned, open, cancel, cancelConversation: (id: string) => cancelWhere(ref => ref.conversationId === id),
    active: (conversationId: string, assistantId: string) => [...jobs.values()].some(job => job.ref.conversationId === conversationId
      && job.ref.assistantId === assistantId && Boolean(job.read())),
    dispose() { cancel(); disposed = true; },
  });
}

/** Revoke the underlying port or request when preparation times out. */
export async function illustrationStage<T>(operation: (signal: AbortSignal) => T, { signal, timeoutMs, message }: StageOptions): Promise<Awaited<T>> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(signal!.reason);
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException(message, 'TimeoutError')), timeoutMs);
  try {
    if (signal?.aborted) cancel();
    controller.signal.throwIfAborted();
    return await awaitWithAbort(Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return operation(controller.signal);
    }), controller.signal);
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
}

export function illustrationFailure(error: FailureInput | null | undefined, phase: string, profile?: FailureProfile | null): IllustrationFailure {
  const status = Number.isInteger(error?.status) && error!.status! >= 400 && error!.status! <= 599 ? error!.status : undefined;
  const reason = error?.code === 'ILLUSTRATION_PROMPT_INVALID' ? 'prompt-invalid'
    : error?.code === 'ILLUSTRATION_PLAN_INVALID' ? 'plan-invalid'
    : error?.code === 'ERR_IMAGE_MODEL_MISSING' ? 'no-image-model'
    : error?.name === 'TimeoutError' ? (phase === 'generate' ? 'generate-timeout' : 'timeout')
      : status === 429 ? 'rate-limit' : status === 401 || status === 403 ? 'access-denied'
        : phase === 'plan' ? 'plan-failed' : phase === 'save' ? 'save-failed' : phase === 'verify' ? 'verify-failed' : 'generate-failed';
  let message = String(error?.message || '').replace(/bearer\s+\S+/gi, 'Bearer [redacted]');
  for (const key of [profile?.apiKey, profile?.imageProfile?.apiKey]) {
    if (typeof key === 'string' && key.trim()) message = message.split(key).join('[redacted]').split(key.trim()).join('[redacted]');
  }
  return { version: 1, status: 'unavailable', reason, ...(status ? { httpStatus: status } : {}),
    ...(message ? { message: message.slice(0, 300) } : {}) };
}

/** Saved loading boxes cannot resume a charged request after a reload. */
export function settleInterruptedIllustrations(conversation: Pick<Conversation, "messages"> | null | undefined, isActive: (id: string) => boolean = () => false): boolean {
  let changed = false;
  for (const message of conversation?.messages || []) {
    if (message.role !== 'assistant') continue;
    if (isActive(message.id)) continue;
    for (const field of ['illustration', 'videoIllustration'] as const) {
      const info = message[field] as IllustrationInfo | null | undefined;
      if (!info || info.status !== 'generating') continue;
      message[field] = { ...info, status: 'unavailable', reason: 'interrupted',
        items: (Array.isArray(info.items) ? info.items : []).map(item => item.status === 'loading' ? { ...item, status: 'unavailable', reason: 'interrupted' } : item) };
      changed = true;
    }
  }
  return changed;
}
