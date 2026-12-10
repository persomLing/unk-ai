import type { BackgroundAssistantSnapshot } from '../types/domain.ts';
import { normalizeVisualContextSummary } from './page-visual-context.ts';

interface SidepanelRuntime {
  runtime?: Pick<typeof chrome.runtime, 'id' | 'getURL'>;
}

export const BACKGROUND_REPLY_PORT = 'unk-ai-background-reply';
export const BACKGROUND_REPLY_KEEPALIVE_MS = 20000;
export const BACKGROUND_REPLY_RECENT_TTL_MS = 5 * 60 * 1000;
export const BACKGROUND_REPLY_RECENT_LIMIT = 16;

export const ASSISTANT_SYNC_FIELDS = Object.freeze([
  'content',
  'reasoning',
  'reasoningStartedAt',
  'reasoningFinishedAt',
  'reasoningSeconds',
  'requestPhase',
  'requestPhaseDetail',
  'phaseStartedAt',
  'replyTiming',
  'model',
  'modelId',
  'reasoningEffort',
  'sources',
  'pageSource',
  'suggestions',
  'selectionUsed',
  'includeVisual',
  'visualContextSummary',
  'errorMessage',
  'errorDetail',
  'errorCode',
  'contextIssues',
  'tokenUsage',
  'videoNotesVersion',
  'videoNotesOutcome',
  'videoNotesContext',
  'videoFrameOffer',
  'attachments',
  'illustration',
  'videoIllustration',
  'fundMode',
  'fundSkillId',
  'fundSources',
  'fundCharts',
  'status',
  'turnId',
  'runId',
  'runRevision',
  'terminalRunId',
] as const);

/** Verify that a runtime port connection originates from the extension's sidepanel. */
export function isTrustedSidepanelSender(api: SidepanelRuntime | null | undefined, sender: chrome.runtime.MessageSender | null | undefined): boolean {
  if (!api?.runtime?.id || sender?.id !== api.runtime.id || sender.tab) return false;
  try {
    const url = new URL(sender.url!);
    const expected = new URL(api.runtime.getURL('src/sidepanel/index.html'));
    return url.origin === expected.origin
      && url.protocol === expected.protocol
      && url.host === expected.host
      && url.pathname === expected.pathname;
  } catch {
    return false;
  }
}

/** Build a structured-clone-safe assistant snapshot without secrets or non-serializable values. */
export function safeAssistantSnapshot(assistant: BackgroundAssistantSnapshot | null | undefined): BackgroundAssistantSnapshot | null {
  if (!assistant || typeof assistant !== 'object') return null;
  const snapshot: BackgroundAssistantSnapshot = {};
  if (typeof assistant.id === 'string') snapshot.id = assistant.id;
  if (typeof assistant.role === 'string') snapshot.role = assistant.role;
  if (typeof assistant.createdAt === 'string') snapshot.createdAt = assistant.createdAt;
  for (const field of ASSISTANT_SYNC_FIELDS) {
    if (!Object.hasOwn(assistant, field) || assistant[field] === undefined) continue;
    if (field === 'visualContextSummary') {
      const summary = normalizeVisualContextSummary(assistant.visualContextSummary);
      if (summary) snapshot.visualContextSummary = summary;
      continue;
    }
    try {
      (snapshot as Record<string, unknown>)[field] = structuredClone(assistant[field]);
    } catch {
      // Skip any non-cloneable transient field.
    }
  }
  return snapshot;
}
