import type { Attachment, Conversation, PageSource, PageTarget, RequestProfile } from '../../../types/domain.ts';
import type { ContextBlock } from '../../../types/slots.ts';
import type { ModelEvent } from '../../../app/model-gateway.ts';
import type { TurnRun } from '../../../app/turn-runner.ts';
import type { ProviderUsage } from '../../../utils/llm-client.ts';
import type { Selection } from '../../../utils/selection.ts';

type ContextArgs = Parameters<typeof contextUsageFor>;
type PreviewPage = NonNullable<ContextArgs[2]> & NonNullable<Conversation['pageContext']>;
type PreviewProfile = Partial<Omit<RequestProfile, 'contextLength'>> & { name?: string; contextLength?: number | null };
type PreviewTarget = PageTarget & { id?: number; title?: string };
type PreviewOptions = {
  conversation?: ContextArgs[0];
  beforeAssistantId?: string;
  draft?: string;
  attachments?: Attachment[];
  selection?: Selection | null;
  page?: PreviewPage | null;
  target?: PreviewTarget | null;
  pageEnabled?: boolean;
  independent?: boolean;
  profile?: PreviewProfile;
  config?: Parameters<typeof contextWindowFor>[1];
  now?: number;
};
type PreviewProvider = {
  id: string;
  trust: 'user' | 'configured-skill' | 'external-data';
  collect(input: { attachments: Attachment[] }, run: { mode: 'chat' }): ContextBlock[];
};
type RecordedUsage = ProviderUsage & { inputTokens: number; source: string; contextWindow?: number; estimatedInputTokens?: number };
type UsageData = NonNullable<ModelEvent['inputUsage']> & { source?: string };
type UsageSnapshot = { conversationId: string; assistantId: string; turnId: string; runId: string; requestId: string; usage: UsageData; at: number };
type TrackerOptions = { getActiveRun(): TurnRun | null | undefined; onChange?: (conversationId: string) => void; limit?: number };

import { contextUsageFor, contextWindowFor } from '../../../utils/context.ts';
import { applyTokenCalibration, calibrationFromMessage, reconcileActualTokenUsage, requestTokenUsage } from '../../../utils/token-usage.ts';
import { messageWithSelection } from '../../../utils/selection.ts';
import { readingPolicyForTurn } from '../../../utils/reading-plan.ts';
import { pageSourceFor, sourceMatchesPage } from '../../../utils/turn-source.ts';
import { providerContextMessage } from '../../../app/context-request.ts';
import { createSkillContextProvider } from '../skills/skill-context.ts';
import { createVideoContextProvider } from '../video-notes/transcript-context.ts';
import { initialResearchContext } from '../web-research/research-answer-loop.ts';

const previewProviders = [createSkillContextProvider(), createVideoContextProvider()] as PreviewProvider[];

/** Read-only forecast of a normal submission. It never fetches a page, invokes
 * arbitrary providers or changes saved messages. Only the built-in, pure
 * attachment serializers run here; the actual request is measured separately. */
export function estimateDraftContext({ conversation = { messages: [] }, beforeAssistantId,
  draft = '', attachments = [], selection = null, page = null, target = null,
  pageEnabled = false, independent = false, profile = {}, config, now = Date.now() }: PreviewOptions = {}) {
  const readingPolicy = readingPolicyForTurn({ question: draft, pageContextEnabled: pageEnabled,
    directModelRequest: independent, selection: independent ? null : selection, attachments, mode: 'chat', pageTitle: target?.title });
  const canUsePage = pageEnabled && !independent && readingPolicy.scope !== 'none';
  const sameTarget = Boolean(target?.url && sourceMatchesPage(target as PageSource, page)
    && (!(target.tabId ?? target.id) || (target.tabId ?? target.id) === page?.tabId));
  const requestPage = canUsePage && sameTarget ? page : null;
  const selected = independent ? null : selection;
  const pendingUser: NonNullable<NonNullable<ContextArgs[4]>['pendingUser']> & { attachments: Attachment[] } = { role: 'user', content: messageWithSelection(draft, selected), displayContent: draft,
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
        const source = Object.fromEntries(Object.entries(block.source).filter(([, value]) => Boolean(value))) as ContextBlock['source'];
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
  delete (rawUsage as Partial<typeof rawUsage>).messages;
  const calibration = calibrationFromMessage(conversation, { modelId: profile.model, beforeAssistantId });
  const usage = applyTokenCalibration(rawUsage, calibration);
  return { ...usage, scope: 'preview' as const, modelName: profile.name || profile.model || '',
    pendingContext: incomplete || (canUsePage && !requestPage) || Boolean((selected as Extract<Selection, { source?: 'page' }> | null)?.visuals?.length) };
}

/** Reconstruct a persisted server-measured usage snapshot from the latest completed reply. */
export function persistedProviderUsage(conversation: Pick<Conversation, 'messages'> | null | undefined, profile: PreviewProfile = {}, config?: Parameters<typeof contextWindowFor>[1]) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message || message.role !== 'assistant' || message.status !== 'complete') continue;
    const saved = message.tokenUsage as RecordedUsage | null | undefined;
    if (!saved || saved.source !== 'provider' || !Number.isInteger(saved.inputTokens) || saved.inputTokens! < 0) continue;
    const contextWindow = saved.contextWindow || contextWindowFor(profile, config);
    const maxTokens = profile.maxTokens;
    const base = requestTokenUsage({ messages: [], contextWindow, maxTokens });
    const reconciled = reconcileActualTokenUsage({ ...base, used: saved.estimatedInputTokens || saved.inputTokens!,
      breakdown: { system: 0, tools: 0, messages: saved.inputTokens!, other: 0 } }, saved);
    return {
      ...reconciled,
      scope: 'request' as const,
      modelName: message.modelId || message.model || profile.name || profile.model || '',
      assistantId: message.id,
    };
  }
  return null;
}

/** Ephemeral numeric snapshots, bound to the exact answer run. Auxiliary model
 * requests and late events can never replace this meter. Nothing is persisted. */
export function createContextUsageTracker({ getActiveRun, onChange = () => {}, limit = 30 }: TrackerOptions = {} as TrackerOptions) {
  const snapshots = new Map<string, UsageSnapshot>();
  let disposed = false;
  return Object.freeze({
    observe(event: ModelEvent | null | undefined) {
      if (disposed || !['model.request.started', 'model.request.completed'].includes(event?.type!)
        || event!.purpose !== 'answer' || !event!.inputUsage) return false;
      if (event!.type === 'model.request.completed' && (event!.inputUsage as UsageData).source !== 'provider') return false;
      const run = getActiveRun();
      if (!run?.ref || run.runId !== event!.runId || run.signal?.aborted) return false;
      try { run.assertCurrent(); } catch { return false; }
      const { conversationId, assistantId, turnId } = run.ref;
      const snapshot = { conversationId, assistantId, turnId, runId: run.runId, requestId: event!.requestId,
        usage: structuredClone(event!.inputUsage!), at: event!.at };
      snapshots.delete(conversationId);
      snapshots.set(conversationId, snapshot);
      while (snapshots.size > limit) snapshots.delete(snapshots.keys().next().value!);
      try { onChange(conversationId); } catch { /* Presentation never blocks a request. */ }
      return true;
    },
    get(conversation: Pick<Conversation, 'id' | 'messages'> | null | undefined) {
      const snapshot = snapshots.get(conversation?.id!);
      if (!snapshot) return null;
      const message = conversation?.messages?.find(item => item.id === snapshot?.assistantId && item.runId === snapshot?.runId);
      if (!message || message.role !== 'assistant') return null;
      return { ...structuredClone(snapshot.usage), scope: 'request' as const, modelName: message.modelId || message.model || '',
        requestId: snapshot.requestId, assistantId: snapshot.assistantId };
    },
    dispose() { disposed = true; snapshots.clear(); },
  });
}
