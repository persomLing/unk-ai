import { contextUsageFor, contextWindowFor } from '../../../utils/context.js';
import { applyTokenCalibration, calibrationFromMessage, reconcileActualTokenUsage, requestTokenUsage } from '../../../utils/token-usage.js';
import { messageWithSelection } from '../../../utils/selection.js';
import { readingPolicyForTurn } from '../../../utils/reading-plan.js';
import { pageSourceFor, sourceMatchesPage } from '../../../utils/turn-source.js';
import { providerContextMessage } from '../../../app/context-request.js';
import { createSkillContextProvider } from '../skills/skill-context.js';
import { createVideoContextProvider } from '../video-notes/transcript-context.js';
import { initialResearchContext } from '../web-research/research-answer-loop.js';

const previewProviders = [createSkillContextProvider(), createVideoContextProvider()];

/** Read-only forecast of a normal submission. It never fetches a page, invokes
 * arbitrary providers or changes saved messages. Only the built-in, pure
 * attachment serializers run here; the actual request is measured separately. */
export function estimateDraftContext({ conversation = { messages: [] }, beforeAssistantId,
  draft = '', attachments = [], selection = null, page = null, target = null,
  pageEnabled = false, independent = false, profile = {}, config, now = Date.now() } = {}) {
  const readingPolicy = readingPolicyForTurn({ question: draft, pageContextEnabled: pageEnabled,
    directModelRequest: independent, selection: independent ? null : selection, attachments, mode: 'chat', pageTitle: target?.title });
  const canUsePage = pageEnabled && !independent && readingPolicy.scope !== 'none';
  const sameTarget = Boolean(target?.url && sourceMatchesPage(target, page)
    && (!(target.tabId ?? target.id) || (target.tabId ?? target.id) === page?.tabId));
  const requestPage = canUsePage && sameTarget ? page : null;
  const selected = independent ? null : selection;
  const pendingUser = { role: 'user', content: messageWithSelection(draft, selected), displayContent: draft,
    attachments: [...attachments.filter(item => item?.type !== 'skill').slice(0, 6), ...attachments.filter(item => item?.type === 'skill').slice(0, 1)],
    selection: selected, includeVisual: profile.supportsVision === true,
    pageContextEnabled: Boolean(requestPage), pageSource: pageSourceFor(requestPage), readingPolicy };
  const extraMessages = [];
  let incomplete = false;
  for (const provider of previewProviders) {
    try {
      for (const block of provider.collect({ attachments: pendingUser.attachments }, { mode: 'chat' })) {
        // These built-ins already validate their sizes and source fields. Match
        // the assembler's omission of empty optional provenance fields.
        const source = Object.fromEntries(Object.entries(block.source).filter(([, value]) => Boolean(value)));
        extraMessages.push(providerContextMessage({ ...block, source, providerId: provider.id, trust: provider.trust, truncated: false }));
      }
    } catch { incomplete = true; } // An invalid draft is labelled, never submitted here.
  }
  const research = profile.webSearchEnabled === false ? { tools: [], messages: [] }
    : initialResearchContext({ fetchEnabled: profile.webFetchEnabled !== false, now });
  const rawUsage = contextUsageFor(conversation || { messages: [] }, beforeAssistantId, requestPage,
    contextWindowFor(profile, config), { pendingUser, extraMessages: [...extraMessages, ...research.messages],
      tools: research.tools, maxTokens: profile.maxTokens, imageGenerationAvailable: Boolean(profile.imageProfile?.model) });
  // Do not retain prompt bodies in the meter's state.
  delete rawUsage.messages;
  const calibration = calibrationFromMessage(conversation, { modelId: profile.model, beforeAssistantId });
  const usage = applyTokenCalibration(rawUsage, calibration);
  return { ...usage, scope: 'preview', modelName: profile.name || profile.model || '',
    pendingContext: incomplete || (canUsePage && !requestPage) || Boolean(selected?.visuals?.length) };
}

/** Reconstruct a persisted server-measured usage snapshot from the latest completed reply. */
export function persistedProviderUsage(conversation, profile = {}, config) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message || message.role !== 'assistant' || message.status !== 'complete') continue;
    const saved = message.tokenUsage;
    if (!saved || saved.source !== 'provider' || !Number.isInteger(saved.inputTokens) || saved.inputTokens < 0) continue;
    const contextWindow = saved.contextWindow || contextWindowFor(profile, config);
    const maxTokens = profile.maxTokens;
    const base = requestTokenUsage({ messages: [], contextWindow, maxTokens });
    const reconciled = reconcileActualTokenUsage({ ...base, used: saved.estimatedInputTokens || saved.inputTokens,
      breakdown: { system: 0, tools: 0, messages: saved.inputTokens, other: 0 } }, saved);
    return {
      ...reconciled,
      scope: 'request',
      modelName: message.modelId || message.model || profile.name || profile.model || '',
      assistantId: message.id,
    };
  }
  return null;
}

/** Ephemeral numeric snapshots, bound to the exact answer run. Auxiliary model
 * requests and late events can never replace this meter. Nothing is persisted. */
export function createContextUsageTracker({ getActiveRun, onChange = () => {}, limit = 30 } = {}) {
  const snapshots = new Map();
  let disposed = false;
  return Object.freeze({
    observe(event) {
      if (disposed || !['model.request.started', 'model.request.completed'].includes(event?.type)
        || event.purpose !== 'answer' || !event.inputUsage) return false;
      if (event.type === 'model.request.completed' && event.inputUsage.source !== 'provider') return false;
      const run = getActiveRun();
      if (!run?.ref || run.runId !== event.runId || run.signal?.aborted) return false;
      try { run.assertCurrent(); } catch { return false; }
      const { conversationId, assistantId, turnId } = run.ref;
      const snapshot = { conversationId, assistantId, turnId, runId: run.runId, requestId: event.requestId,
        usage: structuredClone(event.inputUsage), at: event.at };
      snapshots.delete(conversationId);
      snapshots.set(conversationId, snapshot);
      while (snapshots.size > limit) snapshots.delete(snapshots.keys().next().value);
      try { onChange(conversationId); } catch { /* Presentation never blocks a request. */ }
      return true;
    },
    get(conversation) {
      const snapshot = snapshots.get(conversation?.id);
      if (!snapshot) return null;
      const message = conversation?.messages?.find(item => item.id === snapshot?.assistantId && item.runId === snapshot?.runId);
      if (!message || message.role !== 'assistant') return null;
      return { ...structuredClone(snapshot.usage), scope: 'request', modelName: message.modelId || message.model || '',
        requestId: snapshot.requestId, assistantId: snapshot.assistantId };
    },
    dispose() { disposed = true; snapshots.clear(); },
  });
}
