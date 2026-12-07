import type { Conversation, IllustrationLayout, IllustrationPlacement, ImageAttachment, TurnRef } from '../../../types/domain.ts';
import type { ConversationRepository, TurnPair } from '../../../app/conversation-repository.ts';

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
  finish(): void;
  cancel(reason?: unknown): void;
}

interface ScopeOptions {
  repository: Pick<ConversationRepository, 'get'>;
  isCurrent?: (ref: TurnRef) => boolean;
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

export function createIllustrationScope({ repository, isCurrent = () => true, onCancel = () => {} }: ScopeOptions) {
  const jobs = new Map<string, IllustrationJob>();
  let disposed = false;
  function owned(ref: TurnRef, content?: string): TurnPair | null {
    if (disposed || !isCurrent(ref)) return null;
    const pair = repository.get(ref);
    if (!pair || pair.assistant.status !== 'complete' || pair.assistant.terminalRunId !== ref.runId
      || (content !== undefined && pair.assistant.content !== content)) return null;
    return pair;
  }
  function open(ref: TurnRef, content?: string): IllustrationJob {
    const key = illustrationKey(ref), controller = new AbortController();
    const job: IllustrationJob = { ref, signal: controller.signal,
      owned: () => owned(ref, content),
      read: () => controller.signal.aborted ? null : owned(ref, content),
      finish() { if (jobs.get(key) === job) jobs.delete(key); },
      cancel(reason) {
        if (controller.signal.aborted) return;
        try { onCancel(job); } catch { /* Cancellation must still revoke every job. */ }
        finally { controller.abort(reason); job.finish(); }
      },
    };
    jobs.set(key, job);
    return job;
  }
  function cancel(assistantId?: string, reason: unknown = new DOMException('配图已取消。', 'AbortError')) {
    let changed = false;
    for (const job of [...jobs.values()]) if (!assistantId || job.ref.assistantId === assistantId) { job.cancel(reason); changed = true; }
    return changed;
  }
  return Object.freeze({ owned, open, cancel,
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
