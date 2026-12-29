import type { RequestProfile } from '../types/domain.ts';
import type { ProviderUsage } from '../utils/llm-client.ts';
import type { UsageRow } from '../utils/usage-ledger.ts';
import type { TokenMessage } from '../utils/token-usage.ts';

export type ModelPurpose = typeof MODEL_PURPOSES[number];
type Timer = ReturnType<typeof setTimeout>;
type ToolDefinition = Record<string, unknown>;
type TimedUsage = ReturnType<typeof requestTokenUsage>;
type AnswerUsage = TimedUsage & {
  source?: 'provider';
  estimatedUsed?: number;
  calibrationRatio?: number;
  providerUsage?: ProviderUsage & { inputTokens: number };
};
type ToolCompletion = Awaited<ReturnType<typeof streamChatToolCompletion>>;
type StreamOptions = NonNullable<Parameters<typeof streamChatCompletion>[0]>;

export interface ModelRequestOptions {
  requestId: string;
  purpose: ModelPurpose;
  signal?: AbortSignal;
  deadlineAt?: number;
  timeoutMs?: number;
  maxTokens?: number;
  temperature?: number | null;
  reasoningEffort?: string;
  messages?: readonly TokenMessage[];
  tools?: readonly ToolDefinition[];
  toolChoice?: 'auto' | 'none';
  onDelta?: StreamOptions['onDelta'];
  onAssistDelta?: (delta: string) => void;
  onReasoning?: StreamOptions['onReasoning'];
  query?: string;
  maxResults?: number;
  url?: string;
  prompt?: string;
  size?: string;
  referenceImage?: unknown;
  retried?: boolean;
}

type TransportRequest = Omit<Partial<ModelRequestOptions>, 'requestId' | 'purpose' | 'onDelta' | 'onAssistDelta' | 'onReasoning' | 'retried'> & {
  reasoningEnabled?: boolean;
};
type RunProfile = Partial<Pick<RequestProfile, typeof PROFILE_FIELDS[number]>>;

interface TransportInput {
  purpose: ModelPurpose;
  profile: RunProfile;
  request: TransportRequest;
  signal: AbortSignal;
  onDelta?: StreamOptions['onDelta'];
  onReasoning?: StreamOptions['onReasoning'];
  onUsage?: StreamOptions['onUsage'];
  onDiagnostic?: StreamOptions['onDiagnostic'];
  onStreamActivity?: StreamOptions['onStreamActivity'];
}

type PurposeResult<P extends ModelPurpose> =
  P extends 'answer' ? string | ToolCompletion
  : P extends 'agent-decision' ? Awaited<ReturnType<typeof requestAgentDecision>>
  : P extends 'image-generation' ? Awaited<ReturnType<typeof requestImageGeneration>>
  : P extends 'web-search' ? Awaited<ReturnType<typeof requestGatewayWebSearch>>
  : P extends 'web-fetch' ? Awaited<ReturnType<typeof requestGatewayWebFetch>>
  : string;

export type ModelRequestResult<O extends ModelRequestOptions> =
  O extends { purpose: 'answer'; tools: readonly ToolDefinition[] } ? ToolCompletion
  : O extends { purpose: 'answer' } ? 'tools' extends keyof O ? string | ToolCompletion : string
  : PurposeResult<O['purpose']>;

type TransportResult = PurposeResult<ModelPurpose>;
type ModelTransport = (input: TransportInput) => TransportResult | PromiseLike<TransportResult>;

type TransportTelemetry = Partial<Record<typeof DIAGNOSTIC_NUMBERS[number], number>> & {
  status?: number;
  reason?: string;
  contentType?: string;
  durationMs?: number;
  type?: string;
};
type Diagnostics = Omit<TransportTelemetry, 'durationMs' | 'type'> & {
  transportDurationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  retried?: true;
};

export interface ModelEvent extends Diagnostics {
  type: string;
  conversationId?: string;
  turnId?: string;
  runId: string;
  requestId: string;
  purpose: ModelPurpose;
  at: number;
  durationMs: number;
  errorCode?: string;
  inputUsage?: TimedUsage | AnswerUsage;
  providerUsage?: Readonly<ProviderUsage>;
}

type ModelObserver = (event: Readonly<ModelEvent>) => unknown;

interface GatewayOptions {
  onAccount?: (row:UsageRow)=>unknown;
  transport?: ModelTransport;
  clock?: { now?: () => number; setTimeout?: (callback: () => void, delay: number) => Timer; clearTimeout?: (timer: Timer) => void };
  onEvent?: ModelObserver;
}

interface ModelRunOptions {
  runId?: string;
  profile?: RequestProfile | Partial<RequestProfile> | null;
  signal?: AbortSignal;
  deadlineAt?: number;
  onEvent?: ModelObserver;
  diagnosticContext?: { conversationId?: string; turnId?: string } | null;
}

interface FailureDetails {
  name?: string;
  message?: string;
  status?: number;
  networkFailure?: boolean;
  retryAfterMs?: number;
}

interface RequestEntry {
  id: string;
  purpose: ModelPurpose;
  fingerprint: string;
  startedAt: number;
  settled: boolean;
  timer: Timer | null;
  promise: Promise<TransportResult | undefined> | null;
  inputUsage: TimedUsage | null;
  providerUsage: ProviderUsage | null;
  diagnostics: Diagnostics;
  firstSignals: Set<string>;
}

import {
  IMAGE_SIZES,
  requestAgentDecision,
  requestGatewayWebFetch,
  requestGatewayWebSearch,
  requestImageGeneration,
  requestTextCompletion,
  streamChatCompletion,
  streamChatToolCompletion,
} from '../utils/llm-client.ts';
import { requestTokenUsage, reconcileActualTokenUsage, estimateTextTokens } from '../utils/token-usage.ts';
import { IMAGE_PROMPT_LIMIT, IMAGE_TURN_TIMEOUT_MS, imageReferenceData } from '../utils/image-generation-command.ts';
import { ANSWER_IDLE_TIMEOUT_MS, ANSWER_TIMEOUT_MS, WEB_RESEARCH_BUDGET_MS } from './model-timeouts.ts';

export const MODEL_PURPOSES = Object.freeze([
  'answer', 'agent-decision', 'visual-decision', 'reading-decision', 'research-decision', 'web-search', 'web-fetch', 'compression', 'suggestions', 'conversation-title', 'video-summary', 'video-frame-transcript', 'image-generation', 'illustration-plan',
  'prompt-optimize', 'prompt-draft', 'plugin-assist', 'automation-heal',
] as const);
export const DEFAULT_MODEL_TIMEOUTS = Object.freeze({
  answer: ANSWER_TIMEOUT_MS, 'agent-decision': 60000, 'visual-decision': 8000,
  'reading-decision': 8000,
  'research-decision': 8000, 'web-search': WEB_RESEARCH_BUDGET_MS, 'web-fetch': WEB_RESEARCH_BUDGET_MS, compression: 30000, suggestions: 15000, 'conversation-title': 12000,
  'video-summary': 60000, 'video-frame-transcript': 45000, 'image-generation': IMAGE_TURN_TIMEOUT_MS, 'illustration-plan': 15000,
  'prompt-optimize': 15000, 'prompt-draft': 30000, 'plugin-assist': 30000, 'automation-heal': 12000,
});

const MODEL_FIELDS = ['model', 'temperature', 'contextLength', 'maxTokens',
  'reasoningEnabled', 'reasoningEffort', 'supportsVision',
  'webSearchEndpoint', 'webFetchEndpoint', 'webSearchEnabled', 'webFetchEnabled'] as const;
// These requests use small classification budgets by default. Video outlining
// may explicitly use reasoning under the frozen model's supported settings.
const NON_REASONING_PURPOSES = new Set(['illustration-plan', 'visual-decision', 'video-frame-transcript', 'video-summary', 'suggestions', 'conversation-title', 'prompt-optimize', 'prompt-draft', 'plugin-assist', 'automation-heal']);
const PROMPT_OPTIMIZE_MAX_TOKENS = 1200;
const PROFILE_FIELDS = ['endpointUrl', 'apiKey', 'imageProfile', 'remoteModel', ...MODEL_FIELDS] as const;
const TRANSPORT_EVENTS = new Set(['started', 'headers', 'first-byte', 'progress', 'first-reasoning', 'first-content',
  'fallback', 'body-started', 'body-completed', 'completed', 'failed', 'cancelled'].map(value => `transport.${value}`));
const STREAM_ACTIVITY_EVENTS = new Set(['transport.first-byte', 'transport.progress', 'transport.first-reasoning', 'transport.first-content']);
const DIAGNOSTIC_REASONS = new Set(['complete', 'empty', 'reasoning-only', 'truncated', 'malformed', 'error-event',
  'rate-limit', 'unsupported-parameter', 'missing-body', 'http-error', 'network', 'stream-error', 'aborted', 'timeout']);
const DIAGNOSTIC_NUMBERS = ['attempt', 'firstByteMs', 'firstReasoningMs', 'firstContentMs', 'byteCount', 'chunkCount', 'eventCount'] as const;

function notifyObserver(observer: ModelObserver | undefined, event: ModelEvent): void {
  if (typeof observer !== 'function') return;
  try { Promise.resolve(observer(event)).catch(() => {}); } catch { /* Diagnostics never control generation. */ }
}

function diagnosticFields(value: TransportTelemetry | null | undefined): Diagnostics {
  const fields: Diagnostics = {};
  for (const key of DIAGNOSTIC_NUMBERS) {
    if (Number.isFinite(value?.[key]) && value![key]! >= 0) fields[key] = Math.min(2147483647, Math.floor(value![key]!));
  }
  if (Number.isInteger(value?.status) && value!.status! >= 100 && value!.status! <= 599) fields.status = value!.status;
  if (['text/event-stream', 'application/json', 'text/json', 'text/plain', 'text/html', 'other', 'missing'].includes(value?.contentType!)) fields.contentType = value!.contentType;
  if (DIAGNOSTIC_REASONS.has(value?.reason!)) fields.reason = value!.reason;
  if (Number.isFinite(value?.durationMs) && value!.durationMs! >= 0) fields.transportDurationMs = Math.min(86400000, Math.floor(value!.durationMs!));
  return fields;
}

function freeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.values(value).forEach(freeze);
  return Object.freeze(value);
}

function pick<T extends object, K extends keyof T>(source: T, fields: readonly K[]): Pick<T, K> {
  return Object.fromEntries(fields.filter(key => source[key] !== undefined).map(key => [key, source[key]])) as Pick<T, K>;
}

function errorWith(code: string, message: string, name = 'Error'): Error & { code: string } & FailureDetails {
  return Object.assign(new Error(message), { code, name });
}

function validId(id: unknown): id is string {
  return typeof id === 'string' && id.trim().length > 0 && id.length <= 200;
}

function estimatedOutputTokens(value: unknown): number | undefined {
  if (typeof value === 'string') return estimateTextTokens(value);
  if (!value || typeof value !== 'object') return undefined;
  const result = value as { content?: unknown; toolCalls?: unknown; reasoning?: unknown };
  const parts = [typeof result.content === 'string' ? result.content : '',
    Array.isArray(result.toolCalls) ? JSON.stringify(result.toolCalls) : '',
    typeof result.reasoning === 'string' ? result.reasoning : ''];
  const text = parts.filter(Boolean).join(' ');
  return text ? estimateTextTokens(text) : undefined;
}

function redact(value: unknown, key?: string | null): string {
  let text = String(value || '模型请求失败。');
  if (typeof key === 'string' && key.trim()) {
    text = text.split(key).join('[redacted]').split(key.trim()).join('[redacted]');
  }
  return text.replace(/bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 1000);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]));
}

function isContextLengthError(error: FailureDetails | null | undefined): boolean {
  const message = String(error?.message || error || '');
  return /context_length_exceeded|maximum context length|context window|prompt is too long|too many tokens|exceeds?\s+(?:the\s+)?(?:max(?:imum)?\s+)?(?:context|token|input)|input.*too long|tokens?\s+limit\s+exceeded|上下文.*(?:超|过长|上限)|超出.*上下文/i.test(message);
}

function safeFailure(error: FailureDetails | null | undefined, key?: string | null, purpose?: ModelPurpose) {
  const name = error?.name === 'AbortError' ? 'AbortError' : error?.name === 'TimeoutError' ? 'TimeoutError' : 'Error';
  const code = name === 'AbortError' ? 'ERR_MODEL_CANCELLED'
    : name === 'TimeoutError' ? 'ERR_MODEL_TIMEOUT'
      : isContextLengthError(error) ? 'ERR_MODEL_CONTEXT_LENGTH' : 'ERR_MODEL_REQUEST_FAILED';
  const failure = errorWith(code, redact(error?.message || error, key), name);
  // A read-only capability adapter may fall back only after a confirmed HTTP
  // absence. Preserve the bounded status, never raw endpoints or error objects.
  if (name === 'Error' && ['web-search', 'web-fetch', 'image-generation', 'illustration-plan', 'visual-decision', 'video-frame-transcript', 'video-summary'].includes(purpose!)
    && Number.isInteger(error?.status) && error!.status! >= 400 && error!.status! <= 599) failure.status = error!.status;
  if (name === 'Error' && purpose === 'video-summary') {
    if (error?.networkFailure === true) failure.networkFailure = true;
    if (failure.status === 429 && Number.isSafeInteger(error?.retryAfterMs) && error!.retryAfterMs! >= 0) {
      failure.retryAfterMs = Math.min(2147483647, error!.retryAfterMs!);
    }
  }
  return failure;
}

function cancellation(reason: FailureDetails | null | undefined) {
  return errorWith('ERR_MODEL_CANCELLED', reason?.message || String(reason || '模型请求已取消。'),
    reason?.name === 'TimeoutError' ? 'TimeoutError' : 'AbortError');
}

/** Keep existing SSE and Agent compatibility fallbacks at the transport layer. */
export function createModelTransport({ fetchImpl }: { fetchImpl?: typeof fetch } = {}): ModelTransport {
  return ({ purpose, profile, request, signal, onDelta, onReasoning, onUsage, onDiagnostic, onStreamActivity }) => {
    const input = { ...profile, ...request, signal, onDiagnostic, ...(fetchImpl ? { fetchImpl } : {}) };
    if (purpose === 'answer') {
      const complete = Array.isArray(request.tools) ? streamChatToolCompletion : streamChatCompletion;
      return complete({ ...input, includeUsage: true, onDelta, onReasoning, onStreamActivity, ...(onUsage ? { onUsage } : {}) });
    }
    if (purpose === 'agent-decision') return requestAgentDecision(input);
    if (purpose === 'plugin-assist' && onDelta) return streamChatCompletion({ ...input, onDelta });
    if (purpose === 'image-generation') return requestImageGeneration({ ...input, model: profile.imageProfile?.model });
    if (purpose === 'web-search') return requestGatewayWebSearch({ ...input, endpointName: profile.webSearchEndpoint, maxResults: input.maxResults });
    if (purpose === 'web-fetch') return requestGatewayWebFetch({ ...input, endpointName: profile.webFetchEndpoint });
    return requestTextCompletion({ ...input, reasoningEffort: request.reasoningEffort });
  };
}

/**
 * One frozen provider configuration per run; independent requests per purpose.
 * The gateway never writes messages, retries an application request or emits
 * assistant lifecycle events. Only answer requests can receive stream callbacks.
 */
export function createModelGateway({
  transport = createModelTransport(),
  clock = {},
  onEvent: globalObserver,
  onAccount,
}: GatewayOptions = {}) {
  if (typeof transport !== 'function') throw new TypeError('Model transport must be a function.');
  if (globalObserver !== undefined && typeof globalObserver !== 'function') throw new TypeError('onEvent must be a function.');
  const now = clock.now || (() => Date.now());
  const schedule = clock.setTimeout || ((callback: () => void, delay: number) => setTimeout(callback, delay));
  const unschedule = clock.clearTimeout || ((timer: Timer) => clearTimeout(timer));

  function createRun({ runId, profile, signal: parentSignal, deadlineAt: runDeadline, onEvent, diagnosticContext }: ModelRunOptions = {}) {
    if (!validId(runId)) throw new TypeError('A model run requires a stable runId.');
    if (!profile || typeof profile !== 'object') throw new TypeError('A model run requires a profile.');
    if (runDeadline !== undefined && !Number.isFinite(runDeadline)) throw new TypeError('Run deadlineAt must be finite.');
    if (onEvent !== undefined && typeof onEvent !== 'function') throw new TypeError('onEvent must be a function.');
    const config = freeze(structuredClone(pick(profile, PROFILE_FIELDS)));
    const auxiliary=structuredClone(profile.auxiliary || []);
    const modelInfo = freeze(structuredClone(pick(config, MODEL_FIELDS)));
    // Optional effects outlive the active turn. Snapshot only their submitted
    // identity; these fields never enter provider requests or execution state.
    const diagnosticOwner = Object.freeze(Object.fromEntries((['conversationId', 'turnId'] as const).flatMap(key =>
      validId(diagnosticContext?.[key]) ? [[key, redact(diagnosticContext![key], config.apiKey)]] : [])));
    const controller = new AbortController();
    const requests = new Map<string, RequestEntry>();
    const cancelFromParent = () => controller.abort(parentSignal!.reason || errorWith('ERR_MODEL_CANCELLED', '模型运行已取消。', 'AbortError'));
    parentSignal?.addEventListener('abort', cancelFromParent, { once: true });
    if (parentSignal?.aborted) cancelFromParent();
    let latestAnswerUsage: AnswerUsage | null = null;

    function emit(type: string, entry: RequestEntry, extra: Partial<ModelEvent> = {}): void {
      // Fixed metadata only: never expose provider config, request/response
      // bodies, credentials, raw errors or the model's reasoning to telemetry.
      const event = Object.freeze({ type, ...diagnosticOwner, runId: redact(runId, config.apiKey),
        requestId: redact(entry.id, config.apiKey), purpose: entry.purpose,
        at: now(), durationMs: Math.max(0, now() - entry.startedAt), ...entry.diagnostics, ...extra });
      notifyObserver(globalObserver, event);
      notifyObserver(onEvent, event);
    }

    function request<O extends ModelRequestOptions>(options: O): Promise<ModelRequestResult<O>>;
    function request(options: ModelRequestOptions = {} as ModelRequestOptions): Promise<TransportResult | undefined> {
      const { requestId, purpose, signal, onDelta, onReasoning } = options;
      const { onAssistDelta } = options;
      if (onAssistDelta !== undefined && (purpose !== 'plugin-assist' || typeof onAssistDelta !== 'function')) {
        return Promise.reject(errorWith('ERR_MODEL_PURPOSE', '仅插件辅助请求可使用独立输出回调。'));
      }
      if (controller.signal.aborted) return Promise.reject(safeFailure(cancellation(controller.signal.reason), config.apiKey));
      if (runDeadline !== undefined && now() >= runDeadline) {
        return Promise.reject(errorWith('ERR_MODEL_TIMEOUT', '模型运行已超过截止时间。', 'TimeoutError'));
      }
      if (!validId(requestId)) return Promise.reject(errorWith('ERR_MODEL_REQUEST_ID', '模型请求缺少有效 requestId。'));
      if (!MODEL_PURPOSES.includes(purpose)) return Promise.reject(errorWith('ERR_MODEL_PURPOSE', '未知的模型请求用途。'));
      if (purpose !== 'answer' && (onDelta !== undefined || onReasoning !== undefined)) {
        return Promise.reject(errorWith('ERR_MODEL_PURPOSE', '辅助模型请求不能发布主回答内容。'));
      }
      if ((onDelta !== undefined && typeof onDelta !== 'function') || (onReasoning !== undefined && typeof onReasoning !== 'function')) {
        return Promise.reject(new TypeError('Stream callbacks must be functions.'));
      }
      if (purpose === 'web-search') {
        if (typeof options.query !== 'string' || !options.query.trim() || options.query.length > 200) {
          return Promise.reject(new TypeError('Web search requires a non-empty query of at most 200 characters.'));
        }
      }
      if (purpose === 'web-fetch') {
        try {
          const url = new URL(String(options.url || ''));
          if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
        } catch {
          return Promise.reject(new TypeError('Web fetch requires a public HTTP or HTTPS URL.'));
        }
      }
      if (purpose === 'web-search' && config.webSearchEnabled === false) {
        return Promise.reject(errorWith('ERR_WEB_SEARCH_DISABLED', '联网搜索已在设置中关闭。'));
      }
      if (purpose === 'web-fetch' && config.webFetchEnabled === false) {
        return Promise.reject(errorWith('ERR_WEB_FETCH_DISABLED', '网页抓取已在设置中关闭。'));
      }
      if (purpose === 'image-generation') {
        if (!config.imageProfile?.model) return Promise.reject(errorWith('ERR_IMAGE_MODEL_MISSING', '未配置生图模型。'));
        if (typeof options.prompt !== 'string' || !options.prompt.trim() || options.prompt.length > IMAGE_PROMPT_LIMIT) {
          return Promise.reject(new TypeError(`生图需要 1 到 ${IMAGE_PROMPT_LIMIT} 字的描述。`));
        }
        if (options.size !== undefined && !IMAGE_SIZES.includes(options.size)) {
          return Promise.reject(new TypeError('生图尺寸无效。'));
        }
        if (options.referenceImage !== undefined) {
          try { imageReferenceData(options.referenceImage); } catch (error) { return Promise.reject(error); }
        }
      }
      if (!['web-search', 'web-fetch', 'image-generation'].includes(purpose) && !Array.isArray(options.messages)) {
        return Promise.reject(new TypeError('Model request messages must be an array.'));
      }
      if (options.tools !== undefined && (!['answer', 'agent-decision'].includes(purpose) || !Array.isArray(options.tools))) {
        return Promise.reject(errorWith('ERR_MODEL_PURPOSE', '只有主回答或 Agent 决策请求可以声明工具数组。'));
      }
      if (options.toolChoice !== undefined && (purpose !== 'answer' || !Array.isArray(options.tools)
        || !['auto', 'none'].includes(options.toolChoice))) {
        return Promise.reject(errorWith('ERR_MODEL_PURPOSE', '工具选择只允许带工具数组的主回答使用 auto 或 none。'));
      }
      const requestedTimeout = options.timeoutMs === undefined ? DEFAULT_MODEL_TIMEOUTS[purpose] : options.timeoutMs;
      if (!Number.isFinite(requestedTimeout) || requestedTimeout < 0
        || (options.deadlineAt !== undefined && !Number.isFinite(options.deadlineAt))) {
        return Promise.reject(new TypeError('Model request timeout/deadline must be finite.'));
      }
      const streamsAnswer = purpose === 'answer';
      const timeoutMs = streamsAnswer || purpose === 'image-generation' || purpose === 'prompt-optimize' || purpose === 'prompt-draft' || purpose === 'plugin-assist'
        ? Math.min(requestedTimeout, DEFAULT_MODEL_TIMEOUTS[purpose]) : requestedTimeout;
      const defaultTokens = ['answer', 'agent-decision', 'suggestions'].includes(purpose) ? config.maxTokens
        : purpose === 'visual-decision' ? 400
          : purpose === 'conversation-title' ? 80
            : purpose === 'research-decision' ? 120
              : purpose === 'automation-heal' ? 700
                : purpose === 'illustration-plan' ? 1000
                  : config.maxTokens ? Math.min(4000, config.maxTokens) : undefined;
      const maxTokens = purpose === 'prompt-optimize'
        ? Math.min(PROMPT_OPTIMIZE_MAX_TOKENS, ...[config.maxTokens, options.maxTokens].filter(
          (limit): limit is number => typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0))
        : Object.hasOwn(options, 'maxTokens') ? options.maxTokens : defaultTokens;
      const defaultTemperature = purpose === 'compression' ? undefined
        : (NON_REASONING_PURPOSES.has(purpose) || ['agent-decision', 'research-decision'].includes(purpose)) ? 0 : config.temperature;
      const reasoningOverride = config.reasoningEnabled === true && purpose === 'video-summary'
        && validId(options.reasoningEffort);
      let input:TransportRequest;
      let fingerprint;
      try {
        input = freeze(structuredClone({ ...(['web-search', 'web-fetch', 'image-generation'].includes(purpose) ? {} : { messages: options.messages }),
          ...(purpose === 'agent-decision' ? { tools: options.tools || [] } : {}),
          ...(purpose === 'answer' && Array.isArray(options.tools) ? { tools: options.tools,
            ...(options.tools.length || options.toolChoice !== undefined ? { toolChoice: options.toolChoice ?? 'auto' } : {}) } : {}),
          ...(purpose === 'web-search' ? { query: options.query, maxResults: options.maxResults } : {}),
          ...(purpose === 'web-fetch' ? { url: options.url } : {}),
          ...(purpose === 'image-generation' ? { prompt: options.prompt, size: options.size ?? 'auto',
            ...(options.referenceImage !== undefined ? { referenceImage: options.referenceImage } : {}) } : {}),
          ...(['web-search', 'web-fetch', 'image-generation'].includes(purpose) ? {} : {
            maxTokens,
            temperature: Object.hasOwn(options, 'temperature') ? options.temperature : defaultTemperature,
          }),
          ...(reasoningOverride ? { reasoningEnabled: true, reasoningEffort: options.reasoningEffort }
            : NON_REASONING_PURPOSES.has(purpose) ? { reasoningEnabled: false } : {}),
        }));
        fingerprint = JSON.stringify(canonical({ purpose, input, timeoutMs, deadlineAt: options.deadlineAt,
          ...(onAssistDelta ? { stream: true } : {}),
          ...(purpose === 'image-generation' ? { imageProfile: config.imageProfile } : {}) }));
      } catch {
        return Promise.reject(new TypeError('Model request data must be serializable.'));
      }
      const existing = requests.get(requestId);
      if (existing) return existing.fingerprint === fingerprint ? existing.promise!
        : Promise.reject(errorWith('ERR_MODEL_REQUEST_ID_REUSED', '相同 requestId 不可用于不同模型请求。'));

      const startedAt = now();
      const deadline = Math.min(startedAt + timeoutMs, runDeadline ?? Infinity, options.deadlineAt ?? Infinity);
      let idleDeadline = streamsAnswer ? startedAt + ANSWER_IDLE_TIMEOUT_MS : Infinity;
      const requestController = new AbortController();
      const entry: RequestEntry = { id: requestId, purpose, fingerprint, startedAt, settled: false, timer: null, promise: null,
        inputUsage: null, providerUsage: null,
        diagnostics: (purpose === 'video-summary' || purpose === 'web-search') && options.retried === true ? { retried: true } : {}, firstSignals: new Set() };
      let resolveResult: (value: TransportResult | undefined) => void;
      let rejectResult: (error: unknown) => void;
      entry.promise = new Promise<TransportResult | undefined>((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
      requests.set(requestId, entry);

      const image=purpose==='image-generation'?config.imageProfile:undefined;
      const aux=['compression','suggestions','conversation-title'].includes(purpose)
        ? auxiliary.find(route=>route.purposes?.includes(purpose)) : undefined;
      const transportProfile: RunProfile = aux
        ? freeze({...config,model:aux.remote,apiKey:aux.apiKey,endpointUrl:aux.endpointUrl,imageProfile:undefined})
        : image?.endpointUrl
        ? freeze({...config,endpointUrl:image.endpointUrl,apiKey:image.apiKey??'',model:image.remoteModel,
          imageProfile:{model:image.remoteModel||image.model}})
        : config.remoteModel || config.imageProfile?.endpointUrl
          ? freeze({...config,model:config.remoteModel||config.model,imageProfile:undefined}) : config;
      function settle(error: FailureDetails | null | undefined, value?: TransportResult): void {
        if (entry.settled) return;
        entry.settled = true;
        if (entry.timer !== null) unschedule(entry.timer);
        entry.timer = null;
        signal?.removeEventListener('abort', cancelRequest);
        controller.signal.removeEventListener('abort', cancelRun);
        if (error) {
          const safe = safeFailure(error, transportProfile.apiKey, purpose);
          requestController.abort(safe);
          emit(safe.name === 'AbortError' ? 'model.request.cancelled' : 'model.request.failed', entry, { errorCode: safe.code,
            ...(safe.name === 'AbortError' ? { reason: 'aborted' } : safe.name === 'TimeoutError' ? { reason: 'timeout' } : {}) });
          rejectResult(safe);
        } else {
          let completedExtra: Partial<ModelEvent> = {};
          if (purpose === 'answer' && entry.inputUsage && Number.isInteger(entry.providerUsage?.inputTokens)) {
            const actualUsage = freeze(reconcileActualTokenUsage(entry.inputUsage, entry.providerUsage as ProviderUsage & { inputTokens: number }));
            latestAnswerUsage = actualUsage;
            if (Number.isInteger(entry.providerUsage!.inputTokens)) entry.diagnostics.inputTokens = entry.providerUsage!.inputTokens;
            if (Number.isInteger(entry.providerUsage!.outputTokens)) entry.diagnostics.outputTokens = entry.providerUsage!.outputTokens;
            if (Number.isInteger(entry.providerUsage!.totalTokens)) entry.diagnostics.totalTokens = entry.providerUsage!.totalTokens;
            completedExtra = { inputUsage: actualUsage, providerUsage: freeze({ ...entry.providerUsage }) };
          }
          emit('model.request.completed', entry, completedExtra);
          resolveResult(value);
        }
        if(onAccount && purpose!=='web-fetch' && purpose!=='web-search'){
          try {
            const actual=entry.providerUsage;
            const estimated=entry.inputUsage?.used ?? (input.messages?requestTokenUsage({messages:input.messages,tools:input.tools}).used
              : purpose === 'image-generation' && typeof input.prompt === 'string' ? estimateTextTokens(input.prompt) : undefined);
            const output=actual?.outputTokens ?? (purpose === 'image-generation' ? undefined : estimatedOutputTokens(value));
            const row:UsageRow={...diagnosticOwner,runId:runId!,requestId,purpose,at:startedAt,model:image?.model||aux?.id||config.model||'',
              status:error?(error.name==='AbortError'?'cancelled':'failed'):'completed',
              input:actual?.inputTokens??estimated,output,cached:actual?.cachedInputTokens,
              source:actual?.inputTokens!==undefined&&actual.outputTokens!==undefined?'provider':estimated!==undefined?'estimated':'unknown'};
            Promise.resolve(onAccount(row)).catch(()=>{});
          } catch { /* Accounting cannot delay or change a terminal result. */ }
        }
      }
      const cancelRequest = () => settle(cancellation(signal!.reason));
      const cancelRun = () => settle(cancellation(controller.signal.reason));

      const observes = typeof globalObserver === 'function' || typeof onEvent === 'function';
      function onDiagnostic(event: TransportTelemetry): void {
        const type = event?.type;
        if (!type || !TRANSPORT_EVENTS.has(type) || !live()) return;
        if (streamsAnswer && STREAM_ACTIVITY_EVENTS.has(type)) idleDeadline = now() + ANSWER_IDLE_TIMEOUT_MS;
        if (!observes) return;
        const firstSignal = ['transport.first-content', 'transport.first-reasoning', 'transport.first-byte'].includes(type);
        if (firstSignal && entry.firstSignals.has(type)) return;
        if (firstSignal) entry.firstSignals.add(type);
        Object.assign(entry.diagnostics, diagnosticFields(event));
        emit(`model.${type}`, entry);
      }
      function firstOutput(kind: "content" | "reasoning", args: readonly unknown[]): void {
        if (observes && args.slice(0, 2).some(value => typeof value === 'string' && value.length > 0)) {
          const field = kind === 'reasoning' ? 'firstReasoningMs' : 'firstContentMs';
          onDiagnostic({ type: `transport.first-${kind}`, [field]: Math.max(0, now() - startedAt) });
        }
      }

      function live(at = now()) {
        if (entry.settled) return false;
        if (controller.signal.aborted) { cancelRun(); return false; }
        if (signal?.aborted) { cancelRequest(); return false; }
        if (at >= Math.min(deadline, idleDeadline)) {
          const message = at >= deadline ? '模型请求超时。' : '模型流式响应超时，连续 90 秒未收到数据。';
          settle(errorWith('ERR_MODEL_TIMEOUT', message, 'TimeoutError'));
          return false;
        }
        return true;
      }
      function streamActivity(): boolean {
        const at = now();
        if (!live(at)) return false;
        idleDeadline = at + ANSWER_IDLE_TIMEOUT_MS;
        return true;
      }
      // Activity moves the idle deadline. One timer checks the earlier deadline
      // and rearms only when the stream has made progress since it was scheduled.
      function checkDeadlines(): void {
        const at = now();
        if (!live(at)) return;
        const remaining = Math.min(deadline, idleDeadline) - at;
        if (Number.isFinite(remaining)) entry.timer = schedule(checkDeadlines, remaining);
      }
      signal?.addEventListener('abort', cancelRequest, { once: true });
      controller.signal.addEventListener('abort', cancelRun, { once: true });
      checkDeadlines();
      if (entry.settled) return entry.promise;
      // Publish only numbers from the final frozen request, after providers,
      // tools and trimming. Auxiliary requests cannot replace answer usage.
      const inputUsage = purpose === 'answer' ? freeze(requestTokenUsage({ messages: input.messages,
        tools: input.tools, contextWindow: config.contextLength, maxTokens: input.maxTokens })) : null;
      entry.inputUsage = inputUsage;
      emit('model.request.started', entry, inputUsage ? { inputUsage } : {});
      Promise.resolve().then(() => {
        if (!live()) return undefined;
        return transport({ purpose, profile: transportProfile, request: input, signal: requestController.signal,
          ...(observes || streamsAnswer ? { onDiagnostic } : {}),
          ...(onAssistDelta ? { onDelta: (chunk: string) => { if (live()) onAssistDelta(chunk); } } : {}),
          ...(streamsAnswer ? {
            onStreamActivity: streamActivity,
            onDelta: (...args) => { if (streamActivity()) { firstOutput('content', args); if (live()) onDelta?.(...args); } },
            onReasoning: (...args) => { if (streamActivity()) { firstOutput('reasoning', args); if (live()) onReasoning?.(...args); } },
            onUsage: usage => { if (live() && usage && typeof usage === 'object') entry.providerUsage = { ...usage }; },
          } : {}),
        });
      }).then(value => { if (live()) settle(null, value); }, error => {
        if (!live()) return;
        // live() has already checked both caller and run cancellation signals.
        // A transport-originated AbortError while the answer is still owned
        // is a connection interruption, not the user's Stop command.
        if (streamsAnswer && error?.name === 'AbortError') {
          settle(new Error('模型连接意外中断，请重试。已收到的回答内容会保留。'));
        } else settle(error);
      });
      return entry.promise;
    }

    function cancel(reason?: Error | string): void {
      parentSignal?.removeEventListener('abort', cancelFromParent);
      controller.abort(reason instanceof Error ? reason : errorWith('ERR_MODEL_CANCELLED', reason || '模型运行已取消。', 'AbortError'));
    }

    return Object.freeze({ runId, modelInfo, signal: controller.signal, request,
      latestUsage: () => (latestAnswerUsage ? structuredClone(latestAnswerUsage) : null),
      cancel, dispose: cancel });
  }

  return Object.freeze({ createRun });
}

export type ModelGateway = ReturnType<typeof createModelGateway>;
export type ModelRun = ReturnType<ModelGateway['createRun']>;
export type ModelInfo = ModelRun['modelInfo'];
