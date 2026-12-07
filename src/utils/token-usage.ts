type WirePart = { type?: string; text?: unknown };
export type TokenMessage = {
  role?: string; content?: unknown; reasoning_content?: string; tool_calls?: readonly unknown[];
  function_call?: unknown; tool_call_id?: string; name?: string;
};
type RequestInputs = { messages?: readonly TokenMessage[]; tools?: readonly unknown[] };
type UsageInputs = RequestInputs & { contextWindow?: unknown; maxTokens?: number; additionalInputTokens?: number };
type ProviderUsage = { inputTokens: number };
type TokenEstimate = { used: number; total: number; inputBudget: number; threshold: number; breakdown: Record<string, number> };
type Calibration = { ratio: number; actualInputTokens?: number; actualOutputTokens?: number };
type CalibrationMessage = { id?: string; role?: string; status?: string; modelId?: string; model?: string; tokenUsage?: unknown };
type StoredUsage = Partial<Record<'inputTokens' | 'estimatedInputTokens' | 'outputTokens' | 'cachedInputTokens', number>>
  & { source?: string; modelId?: string; summaryThroughId?: string };

// Provider-neutral estimates, not a tokenizer or a billing meter. Keep one
// accounting path for preview, request telemetry and input budget checks.
export const DEFAULT_CONTEXT_WINDOW = 128000;
export const ESTIMATED_IMAGE_TOKENS = 765;
const MESSAGE_OVERHEAD = 4;
const REQUEST_OVERHEAD = 3;

export function estimateTextTokens(value: unknown): number {
  const text = String(value ?? '');
  let tokens = 0;
  for (const character of text) {
    if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af\u3000-\u303f\uff00-\uffef]/u.test(character)) tokens += 1;
    else if (/\s/u.test(character)) tokens += 0.18;
    else if (/[.,;:!?'"()[\]{}<>/\\|`~@#$%^&*_+=-]/u.test(character)) tokens += 0.35;
    else if (character.codePointAt(0)! > 0xffff) tokens += 2;
    else if (character.charCodeAt(0) > 0x7f) tokens += 1;
    else tokens += 0.27;
  }
  return Math.ceil(tokens);
}

/** Buckets describe the wire roles, never guess instructions from text tags.
 * Page, document and provider messages belong to messages; a history summary
 * sent in a system message belongs to system. Images/framing belong to other.
 * Binary file payloads have unknown provider-side extraction cost, not zero. */
export function estimateRequestTokens({ messages = [], tools = [] }: RequestInputs = {}) {
  const breakdown = { system: 0, tools: 0, messages: 0, other: REQUEST_OVERHEAD };
  let imageCount = 0, unestimatedParts = 0;
  for (const message of messages) {
    if (!message || typeof message !== 'object') { unestimatedParts++; continue; }
    const category = ['system', 'developer'].includes(message.role!) ? 'system'
      : ['tool', 'function'].includes(message.role!) ? 'tools' : 'messages';
    breakdown.other += MESSAGE_OVERHEAD;
    if (Array.isArray(message.content)) {
      for (const part of message.content as WirePart[]) {
        if (!part || typeof part !== 'object') { unestimatedParts++; continue; }
        if (part.type === 'text') breakdown[category] += estimateTextTokens(part.text);
        else if (part.type === 'image_url') { breakdown.other += ESTIMATED_IMAGE_TOKENS; imageCount++; }
        else unestimatedParts++;
      }
    } else breakdown[category] += estimateTextTokens(message.content);
    if (message.reasoning_content) breakdown[category] += estimateTextTokens(message.reasoning_content);
    if (message.tool_calls?.length) breakdown.tools += estimateTextTokens(JSON.stringify(message.tool_calls));
    if (message.function_call) breakdown.tools += estimateTextTokens(JSON.stringify(message.function_call));
    if (message.tool_call_id) breakdown.tools += estimateTextTokens(message.tool_call_id);
    if (message.name) breakdown.other += estimateTextTokens(message.name);
  }
  if (tools.length) breakdown.tools += estimateTextTokens(JSON.stringify(tools));
  return { method: 'heuristic-v2', estimated: true, breakdown, imageCount, unestimatedParts,
    used: Object.values(breakdown).reduce((sum, tokens) => sum + tokens, 0) };
}

export function estimateMessagesTokens(messages: readonly TokenMessage[] | null | undefined): number {
  return estimateRequestTokens({ messages: messages || [] }).used;
}

const nonnegative = (value: unknown) => Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
export function inputTokenBudget(contextWindow: unknown, reserveTokens = 0): number {
  const total = Math.max(1, nonnegative(contextWindow) || DEFAULT_CONTEXT_WINDOW);
  return Math.max(0, Math.floor(total * 0.97) - nonnegative(reserveTokens));
}

export function compressionThreshold(contextWindow: unknown, reserveTokens = 0): number {
  return Math.floor(inputTokenBudget(contextWindow, reserveTokens) * 0.9);
}

export function requestTokenUsage({ messages = [], tools = [], contextWindow, maxTokens = 0, additionalInputTokens = 0 }: UsageInputs = {}) {
  const estimate = estimateRequestTokens({ messages, tools });
  // Compression can reserve known tool/provider messages before assembling its
  // base history. This is input, and must never be confused with output reserve.
  const additional = nonnegative(additionalInputTokens);
  estimate.breakdown.other += additional;
  const used = estimate.used + additional;
  const total = Math.max(1, nonnegative(contextWindow) || DEFAULT_CONTEXT_WINDOW);
  const reservedOutputTokens = nonnegative(maxTokens);
  const inputBudget = inputTokenBudget(total, reservedOutputTokens);
  const threshold = compressionThreshold(total, reservedOutputTokens);
  return { ...estimate, used, total, inputBudget, threshold, reservedOutputTokens,
    safetyTokens: total - Math.floor(total * 0.97),
    percent: Math.min(999, Math.round(used / total * 100)),
    budgetPercent: inputBudget > 0 ? Math.min(999, Math.round(used / inputBudget * 100)) : 999,
    remainingPercent: Math.max(0, Math.round((inputBudget - used) / total * 100)),
    overBudget: used > inputBudget,
    shouldCompress: used >= threshold };
}

/** Integer shares add up to 100 even for tiny buckets and rounding ties. */
export function tokenShares(breakdown: Record<string, number>): Record<string, number> {
  const entries = Object.entries(breakdown);
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  if (!total) return Object.fromEntries(entries.map(([key]) => [key, 0]));
  const shares = entries.map(([key, count], index) => ({ key, index, value: count / total * 100,
    rounded: Math.floor(count / total * 100) }));
  let remaining = 100 - shares.reduce((sum, share) => sum + share.rounded, 0);
  for (const share of [...shares].sort((a, b) => (b.value - b.rounded) - (a.value - a.rounded) || a.index - b.index)) {
    if (remaining-- > 0) share.rounded++;
  }
  return Object.fromEntries(shares.map(({ key, rounded }) => [key, rounded]));
}

function clampCalibrationRatio(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.min(2.5, Math.max(0.4, Number(value)));
}

function scaleBreakdownToTotal(breakdown: Record<string, number> = {}, targetTotal = 0): Record<string, number> {
  const entries = Object.entries(breakdown || {}).map(([key, value]) => [key, nonnegative(value)] as const);
  const total = Math.max(0, Math.floor(Number(targetTotal) || 0));
  if (!total) return Object.fromEntries(entries.map(([key]) => [key, 0]));
  const sourceTotal = entries.reduce((sum, [, count]) => sum + count, 0);
  if (!sourceTotal) {
    return Object.fromEntries(entries.map(([key]) => [key, key === 'messages' ? total : 0]));
  }
  const scaled = entries.map(([key, count], index) => {
    const exact = count / sourceTotal * total;
    return { key, index, exact, rounded: Math.floor(exact) };
  });
  let remaining = total - scaled.reduce((sum, item) => sum + item.rounded, 0);
  for (const item of [...scaled].sort((a, b) => (b.exact - b.rounded) - (a.exact - a.rounded) || a.index - b.index)) {
    if (remaining-- > 0) item.rounded++;
  }
  return Object.fromEntries(scaled.map(({ key, rounded }) => [key, rounded]));
}

function usageMetrics(used: number, total: number, inputBudget: number, threshold: number) {
  const safeTotal = Math.max(1, nonnegative(total) || DEFAULT_CONTEXT_WINDOW);
  return {
    used,
    exactPercent: Number(((used / safeTotal) * 100).toFixed(2)),
    percent: Math.min(999, Math.round(used / safeTotal * 100)),
    budgetPercent: inputBudget > 0 ? Math.min(999, Math.round(used / inputBudget * 100)) : 999,
    remainingPercent: Math.max(0, Math.round((inputBudget - used) / safeTotal * 100)),
    overBudget: used > inputBudget,
    shouldCompress: used >= threshold,
  };
}

/** Replace heuristic totals with server-measured input tokens while keeping proportional breakdown. */
export function reconcileActualTokenUsage<T extends TokenEstimate | null | undefined, U extends ProviderUsage>(estimatedUsage: T, providerUsage: U | null | undefined) {
  if (!estimatedUsage || !providerUsage || !Number.isInteger(providerUsage.inputTokens) || providerUsage.inputTokens < 0) {
    return estimatedUsage;
  }
  const used = providerUsage.inputTokens;
  const estimatedUsed = nonnegative(estimatedUsage.used);
  const ratio = estimatedUsed > 0 && used > 0
    ? Number(clampCalibrationRatio(used / estimatedUsed).toFixed(2))
    : 1;
  const total = Math.max(1, nonnegative(estimatedUsage.total) || DEFAULT_CONTEXT_WINDOW);
  const inputBudget = nonnegative(estimatedUsage.inputBudget);
  const threshold = nonnegative(estimatedUsage.threshold);
  return {
    ...estimatedUsage,
    method: 'provider-usage',
    estimated: false,
    source: 'provider',
    estimatedUsed,
    calibrationRatio: ratio,
    breakdown: scaleBreakdownToTotal(estimatedUsage.breakdown, used),
    providerUsage: { ...providerUsage },
    ...usageMetrics(used, total, inputBudget, threshold),
  };
}

/** Scale a local forecast using the latest confirmed server-vs-estimate ratio. */
export function applyTokenCalibration<T extends TokenEstimate | null | undefined>(usage: T, calibration: Calibration | null | undefined) {
  if (!usage || !calibration || !Number.isFinite(calibration.ratio) || calibration.ratio <= 0) {
    return usage;
  }
  const ratio = clampCalibrationRatio(calibration.ratio);
  const estimatedUsed = nonnegative(usage.used);
  const used = estimatedUsed > 0 ? Math.max(1, Math.round(estimatedUsed * ratio)) : 0;
  const total = Math.max(1, nonnegative(usage.total) || DEFAULT_CONTEXT_WINDOW);
  const inputBudget = nonnegative(usage.inputBudget);
  const threshold = nonnegative(usage.threshold);
  return {
    ...usage,
    estimatedUsed,
    calibrated: true,
    calibrationRatio: Number(ratio.toFixed(2)),
    ...(Number.isFinite(calibration.actualInputTokens) ? { lastActualInputTokens: calibration.actualInputTokens } : {}),
    ...(Number.isFinite(calibration.actualOutputTokens) ? { lastActualOutputTokens: calibration.actualOutputTokens } : {}),
    breakdown: scaleBreakdownToTotal(usage.breakdown, used),
    ...usageMetrics(used, total, inputBudget, threshold),
  };
}

/** Locate the most recent completed reply with confirmed provider usage for the same model and summary boundary. */
export function calibrationFromMessage(conversation: { messages?: CalibrationMessage[]; contextSummary?: { throughMessageId?: string } | null } | null | undefined, { modelId, beforeAssistantId }: { modelId?: string; beforeAssistantId?: string } = {}) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  const boundary = beforeAssistantId ? messages.findIndex(item => item?.id === beforeAssistantId) : -1;
  const limit = boundary >= 0 ? boundary : messages.length;
  const currentSummaryId = String(conversation?.contextSummary?.throughMessageId || '');
  const requestedModel = String(modelId || '').trim();
  for (let i = limit - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message || message.role !== 'assistant' || message.status !== 'complete') continue;
    const usage = message.tokenUsage as StoredUsage | null | undefined;
    if (!usage || usage.source !== 'provider') continue;
    if (!Number.isInteger(usage.inputTokens) || usage.inputTokens! <= 0) continue;
    if (!Number.isInteger(usage.estimatedInputTokens) || usage.estimatedInputTokens! <= 0) continue;
    const recordedModel = String(usage.modelId || message.modelId || message.model || '').trim();
    if (requestedModel && recordedModel && requestedModel !== recordedModel) continue;
    if (String(usage.summaryThroughId || '') !== currentSummaryId) continue;
    return {
      ratio: Number(clampCalibrationRatio(usage.inputTokens! / usage.estimatedInputTokens!).toFixed(2)),
      actualInputTokens: usage.inputTokens,
      ...(Number.isInteger(usage.outputTokens) ? { actualOutputTokens: usage.outputTokens } : {}),
      ...(Number.isInteger(usage.cachedInputTokens) ? { cachedInputTokens: usage.cachedInputTokens } : {}),
      estimatedInputTokens: usage.estimatedInputTokens,
      assistantId: message.id,
      modelId: recordedModel,
    };
  }
  return null;
}
