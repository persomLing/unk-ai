import type { Conversation, RequestProfile } from '../types/domain.ts';
import type { createModelGateway } from './model-gateway.ts';

type ModelGateway = ReturnType<typeof createModelGateway>;
type ModelRun = ReturnType<ModelGateway['createRun']>;
type CompressionConversation = Conversation;
type CompressionPage = Parameters<typeof contextUsageFor>[2];
type CompressionState = {
  compressing?: boolean;
  compressionController?: AbortController | null;
  config?: { contextLength?: number | null } | null;
};
type CompressionOptions = {
  manual?: boolean;
  isCurrent?: () => boolean;
  signal?: AbortSignal;
  profile?: RequestProfile | null;
  modelRun?: ModelRun;
  reserveTokens?: number;
  page?: CompressionPage;
  contextWindow?: number;
};
type CompressionEvent =
  | { type: 'composer' }
  | { type: 'settled'; beforeAssistantId?: string | null }
  | { type: 'notice'; message: string; kind?: 'error'; conversationId?: string; persistence?: 'requested' };
type CompressionDependencies = {
  state: CompressionState;
  modelGateway: ModelGateway;
  profileFor: () => RequestProfile | null | undefined;
  save: (conversation: CompressionConversation) => unknown;
  onEvent?: (event: CompressionEvent) => void;
  createId?: () => string;
  now?: () => string;
  setTimer?: typeof globalThis.setTimeout;
  clearTimer?: typeof globalThis.clearTimeout;
  timeoutMs?: number;
};

import { contextUsageFor, contextWindowFor, trimTextToTokenBudget } from '../utils/context.ts';
import { applyTokenCalibration, calibrationFromMessage } from '../utils/token-usage.ts';
import { awaitWithAbort } from '../utils/abortable.ts';
import { anchoredSummary } from '../utils/summary-anchor.ts';
import { compressionSource, compressionChunks, compressionTranscript, compressionRequestBody,
  fallbackCompression, mergeContextSummary, manualCompressionPlan, summaryTokenBudget } from '../sidepanel/features/context/context-slot.ts';

/** History compression is an optional model purpose, never a reply writer.
 * A true result means the summary was applied in memory; save is a scheduling
 * port, so its return value is never treated as proof of durable storage.
 */
export function createContextService({ state, modelGateway, profileFor, save,
  onEvent = () => {}, createId = () => crypto.randomUUID(), now = () => new Date().toISOString(),
  setTimer = setTimeout, clearTimer = clearTimeout, timeoutMs = 60000 }: CompressionDependencies) {
  let requestSequence = 0;
  let disposed = false, activeController: AbortController | null = null;
  const emit = (event: CompressionEvent) => { if (!disposed) { try { onEvent(event); } catch {} } };
  async function compress(conversation: CompressionConversation | null | undefined, beforeAssistantId: string | null | undefined, { manual = false, signal, profile: suppliedProfile, modelRun,
    reserveTokens, page: requestedPage, contextWindow: suppliedWindow, isCurrent }: CompressionOptions = {}): Promise<boolean> {
    if (disposed) return false;
    signal?.throwIfAborted();
    if (state.compressing || !conversation) return false;
    let controller: AbortController | null = null, timeout: ReturnType<typeof setTimeout> | null = null, connection: ModelRun | null = null;
    const cancel = () => controller?.abort(signal?.reason);
    try {
      const profile = structuredClone(suppliedProfile || profileFor());
      if (!profile) return false;
      const contextWindow = suppliedWindow || contextWindowFor(profile, state.config);
      const rawUsage = contextUsageFor(conversation, beforeAssistantId,
        requestedPage === undefined ? conversation.pageContext as CompressionPage : requestedPage, contextWindow, {
          maxTokens: profile.maxTokens,
          imageGenerationAvailable: Boolean(profile.imageProfile?.model),
          additionalInputTokens: Math.max(0, Number(reserveTokens || 0) - Number(profile.maxTokens || 0)),
        });
      const calibration = calibrationFromMessage(conversation, { modelId: profile.model, beforeAssistantId: beforeAssistantId! });
      const usage = applyTokenCalibration(rawUsage, calibration);
      const lastRealOverThreshold = Boolean(calibration && calibration.actualInputTokens! >= usage.threshold);
      if (!manual && !usage.shouldCompress && !lastRealOverThreshold) return false;
      const source = manual && !beforeAssistantId ? manualCompressionPlan(conversation, contextWindow)?.source || []
        : compressionSource(conversation, beforeAssistantId, contextWindow, profile.maxTokens);
      if (!source.length) {
        if (manual) emit({ type: 'notice', message: '没有可整理的较早记录；当前单条内容过长时请减少输入。' });
        return false;
      }
      controller = new AbortController();
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
      state.compressing = true;
      state.compressionController = controller;
      activeController = controller;
      timeout = setTimer(() => controller!.abort(new DOMException('历史整理超时。', 'TimeoutError')), timeoutMs);
      emit({ type: 'composer' });
      const timeline = conversation.messages.map(item => item.id);
      const previous = anchoredSummary(conversation, beforeAssistantId)?.summary;
      const assertOwner = () => {
        signal?.throwIfAborted();
        controller!.signal.throwIfAborted();
        if (state.compressionController !== controller) throw new DOMException('本次整理已被替换。', 'AbortError');
        if ((isCurrent && !isCurrent()) || timeline.length !== conversation.messages.length || timeline.some((id, i) => conversation.messages[i]?.id !== id)
          || previous !== anchoredSummary(conversation, beforeAssistantId)?.summary) {
          throw new DOMException('会话记录已变化，未应用摘要。', 'AbortError');
        }
      };
      assertOwner();
      connection = modelRun || modelGateway.createRun({ runId: `compression-${createId()}`, profile, signal: controller.signal,
        diagnosticContext: { conversationId: conversation.id } });
      const summaryBudget = summaryTokenBudget(contextWindow);
      const chunkBudget = Math.min(24000, Math.max(1000, Math.floor(contextWindow * 0.5)));
      const summaryProfile = { ...profile, maxTokens: Math.min(profile.maxTokens || summaryBudget, summaryBudget) };
      let text = trimTextToTokenBudget(previous?.text || '', summaryBudget);
      for (const chunk of compressionChunks(source, chunkBudget)) {
        assertOwner();
        const transcript = trimTextToTokenBudget(compressionTranscript(chunk), chunkBudget);
        const body = compressionRequestBody(summaryProfile,
          (text ? `已确认的旧摘要（保留页面来源）：\n${text}\n\n` : '') + `新增历史（合并后仍需保留每条事实的来源）：\n${transcript}`);
        text = await awaitWithAbort(connection.request({ requestId: `compression-${++requestSequence}`, purpose: 'compression',
          messages: body.messages, maxTokens: body.max_tokens, signal: controller.signal, timeoutMs: 30000 }), controller.signal);
        assertOwner();
        if (manual && !text?.trim()) throw new Error('模型没有返回可用的摘要，已保留原记录。');
        text = trimTextToTokenBudget(text, summaryBudget);
      }
      assertOwner();
      conversation.contextSummary = { ...mergeContextSummary(previous, source, usage, now()),
        text: trimTextToTokenBudget(text || fallbackCompression(source), summaryBudget) };
      const saveFailed = (error: { message?: string } | null | undefined) => emit({ type: 'notice', kind: 'error', conversationId: conversation.id,
        message: `摘要已用于本次对话，但保存未完成：${error?.message || '保存调度失败。'}` });
      try {
        // A scheduled timer or unresolved promise is not a durable-save receipt.
        // Saving remains independent from the main answer and failures are observed.
        const scheduled = save(conversation);
        Promise.resolve(scheduled).catch(saveFailed);
        emit({ type: 'notice', persistence: 'requested', conversationId: conversation.id,
          message: `${manual ? '会话记录已在本次对话中整理。' : '已整理较早记录，保留本轮页面和问题。'}保存已请求。` });
      } catch (error) { saveFailed(error as Parameters<typeof saveFailed>[0]); }
      return true;
    } catch (error) {
      signal?.throwIfAborted();
      if ((error as Error | null | undefined)?.name !== 'AbortError') emit({ type: 'notice', kind: 'error',
        message: `${manual ? '整理失败，原记录未变' : '整理失败，将按容量限制保留近期消息'}：${(error as Error | null | undefined)?.message || error}` });
      return false;
    } finally {
      if (timeout !== null) clearTimer(timeout);
      signal?.removeEventListener('abort', cancel);
      if (!modelRun && connection) {
        try { Promise.resolve(connection.dispose()).catch(() => {}); } catch { /* Cleanup cannot block the answer. */ }
      }
      if (activeController === controller) activeController = null;
      if (controller && state.compressionController === controller) {
        state.compressionController = null;
        state.compressing = false;
        emit({ type: 'settled', beforeAssistantId });
      }
    }
  }
  return Object.freeze({ compress, cancel: () => activeController?.abort(),
    dispose() { disposed = true; activeController?.abort(); } });
}
