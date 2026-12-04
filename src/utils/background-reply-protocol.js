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
]);

/** Verify that a runtime port connection originates from the extension's sidepanel. */
export function isTrustedSidepanelSender(api, sender) {
  if (!api?.runtime?.id || sender?.id !== api.runtime.id || sender.tab) return false;
  try {
    const url = new URL(sender.url);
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
export function safeAssistantSnapshot(assistant) {
  if (!assistant || typeof assistant !== 'object') return null;
  const snapshot = {};
  if (typeof assistant.id === 'string') snapshot.id = assistant.id;
  if (typeof assistant.role === 'string') snapshot.role = assistant.role;
  if (typeof assistant.createdAt === 'string') snapshot.createdAt = assistant.createdAt;
  for (const field of ASSISTANT_SYNC_FIELDS) {
    if (!Object.hasOwn(assistant, field) || assistant[field] === undefined) continue;
    try {
      snapshot[field] = structuredClone(assistant[field]);
    } catch {
      // Skip any non-cloneable transient field.
    }
  }
  return snapshot;
}
