import type { ModelRun } from '../../../app/model-gateway.ts';
import type { ReadOnlyToolResult } from '../../../app/readonly-answer-loop.ts';
import type { TurnRun } from '../../../app/turn-runner.ts';
import type { PageSource, PageTarget, VisualContextSummary } from '../../../types/domain.ts';
import type { ReadOnlyToolDefinition, ToolExecutionOutcome } from '../../../types/tools.ts';
import type { DiagnosticInput } from '../../../utils/diagnostic-schema.ts';
import type { TokenMessage } from '../../../utils/token-usage.ts';
import type { FundMcpTool, FundModeConfig } from './fund-mode-config.ts';
import type { FundToolSchema } from './fund-tool-registry.ts';

type YingmiOptions = NonNullable<Parameters<typeof createYingmiMcpClient>[0]>;
type FundStorage = NonNullable<Parameters<typeof loadCachedMcpTools>[1]>['storage'];
type ToolArgs = Record<string, unknown>;
type ToolCall = { id: string; function: { name: string; arguments?: string | ToolArgs | null } };
type CachedToolResult = { data: unknown; truncated: boolean };
type ChartSpec = NonNullable<ReturnType<typeof parseChartSpec>>;
type LocalChart = { id: string; spec: ChartSpec; json: string; fence: string };
type ChartImage = { url: string; label: string };

interface FundToolOutcome {
  ok: boolean;
  local: boolean;
  cached: boolean;
  toolName: string;
  label: string;
  durationMs: number;
  charts: ChartImage[];
  payload: unknown;
}

interface FundToolSessionOptions {
  config?: FundModeConfig;
  client?: Pick<ReturnType<typeof createYingmiMcpClient>, 'endpoint' | 'listTools' | 'callTool' | 'lastQuota'>;
  cache?: ReturnType<typeof createFundToolCache<CachedToolResult>>;
  storage?: FundStorage;
  transport?: YingmiOptions['transport'];
  preloadCategories?: readonly string[];
  signal?: AbortSignal;
  now?: () => number;
}

type FundSources = { tool: string; label: string; cached: boolean; ok: boolean; durationMs: number }[];
type FundMeta = { fundSources: FundSources; fundCharts: ChartImage[]; fundSkillId: string };
type PlannedCall = { call: ToolCall; name: string; budgetReason: string } & (
  { kind: 'fund'; args: ToolArgs; fingerprint: string }
  | { kind: 'extra'; tool: ReadOnlyToolDefinition; execute: () => Promise<ToolExecutionOutcome> }
);
interface FundAnswerOptions {
  connection: Pick<ModelRun, 'request'>;
  run: Pick<TurnRun, 'assertCurrent' | 'signal' | 'phase' | 'deadlineAt'> & Partial<Pick<TurnRun, 'runId'>>;
  messages: readonly TokenMessage[];
  createSession?: typeof createFundToolSession;
  hasPageContext?: boolean;
  skillId?: string;
  question?: string;
  contextWindow?: number;
  maxTokens?: number;
  maxToolRounds?: number;
  maxRemoteCalls?: number;
  toolBudgetMs?: number;
  now?: () => number;
  requestIdPrefix?: string;
  extraTools?: readonly ReadOnlyToolDefinition[];
  extraInstructions?: string;
  extraReferenceData?: string;
  pageTarget?: PageTarget;
  supportsVision?: boolean;
  initialVisualContextSummary?: VisualContextSummary;
  onVisualEvidence?(summary: VisualContextSummary): void;
  onSources?(sources: PageSource[]): void;
  recordDiagnostic?: (event: DiagnosticInput) => unknown;
  onDelta?(delta: string, full: string): void;
  onReasoning?(delta: string, full: string): void;
  onFundMeta?(meta: FundMeta): void;
  onToolStart?(): void;
}

import { awaitWithAbort } from '../../../utils/abortable.ts';
import { availableReadOnlyTools, createReadOnlyEvidence, insertReadOnlyReference, mayRunWebInParallel, readOnlyBudgetFor,
  readOnlyBudgetNotice, readOnlyInstructions, readOnlyToolSchema, shrinkReadOnlyToolResult } from '../../../app/readonly-answer-loop.ts';
import { createReadOnlyToolExecutor, toolResultJson } from '../../../app/tool-executor.ts';
import { READING_STYLE_PROMPT } from '../../../utils/context.ts';
import { PAGE_VISUAL_LIMIT } from '../../../utils/page-visual-context.ts';
import { estimateRequestTokens, inputTokenBudget } from '../../../utils/token-usage.ts';
import {
  createYingmiMcpClient,
  loadCachedMcpTools,
  loadFundModeConfig,
  saveCachedMcpTools,
} from './fund-mode-config.ts';
import {
  canonicalToolKey,
  createFundToolCache,
  incrementDailyFundUsage,
  saveRemoteFundQuota,
} from './fund-tool-cache.ts';
import {
  parseChartSpec,
  parseEChartsOptionToSpec,
  serializeChartSpecForFence,
} from '../charts/chart-spec.ts';
import {
  DISCOVER_TOOLS_NAME,
  discoverToolsSchema,
  extractSafeChartUrls,
  fundToolCacheTtl,
  fundToolLabel,
  isBlockedFundTool,
  isLocalOverrideFundTool,
  LOCAL_RENDER_ECHART_TOOL,
  renderEchartLocalToolSchema,
  selectCategoryMcpTools,
  selectCoreMcpTools,
  toOpenAiToolSchema,
  trimToolPayload,
} from './fund-tool-registry.ts';
import { buildFundModeSystemPrompt, FUND_SOURCE_PRIORITY_PROMPT } from './fund-mode-prompt.ts';
import {
  computeFundMetricsAnalysis,
  computePortfolioMath,
  FUND_METRICS_MATH_TOOL_NAME,
  fundMetricsMathToolSchema,
  getFundSkill,
  inferFundSkillId,
  PORTFOLIO_MATH_TOOL_NAME,
  portfolioMathToolSchema,
  sanitizeFundToolArgs,
} from './fund-skills.ts';

export const FUND_TURN_TIMEOUT_MS = 30 * 60 * 1000;

const DEFAULT_MAX_TOOL_ROUNDS = Infinity;
const DEFAULT_MAX_REMOTE_CALLS = Infinity;
const DEFAULT_TOOL_BUDGET_MS = Infinity;
const MAX_BATCH_CALLS = 32;
const MAX_BATCH_CONCURRENCY = 5;
const MAX_PROTOCOL_RETRIES = 5;
const MAX_TIMEOUT_RETRIES = 1;
const MAX_STALLED_ROUNDS = 3;
const SINGLE_TOOL_TIMEOUT_MS = 45000;
const DSML_ARTIFACT_RE = /<\/?\s*[|｜]\s*[|｜]?\s*DSML\s*[|｜]\s*[|｜]?\s*[^>]*>/gi;

const sharedFundCache = createFundToolCache<CachedToolResult>();

export function clearSharedFundToolCache() {
  sharedFundCache.clear();
}

export function sharedFundToolCacheSize() {
  return sharedFundCache.size();
}

function hasSubstantiveContent(value: unknown) {
  if (typeof value !== 'string') return false;
  return value.replace(DSML_ARTIFACT_RE, '').trim().length > 0;
}

function isRetryableToolProtocolError(error: { name?: string; message?: unknown } | null | undefined) {
  if (!error || error.name === 'AbortError' || error.name === 'TimeoutError') return false;
  return String(error.message || '').startsWith('模型工具响应无效：');
}

function joined(prefix: string, value: string | null | undefined) {
  return prefix && value ? `${prefix}\n\n${value}` : prefix || value || '';
}

function expandLocalChartTokens(text: string, charts: LocalChart[] = []) {
  if (!text || !Array.isArray(charts) || !charts.length) return text;
  const byId = new Map(charts.map(entry => [entry.id, entry.fence]));
  return text.replace(/\[\[chart:([a-z0-9-]+)\]\]/gi, (full, id) => byId.get(id) || full);
}

function requestCost(messages: readonly TokenMessage[], tools: readonly unknown[]) {
  return estimateRequestTokens({ messages, tools }).used;
}

function budgetInstructions(remoteCallsUsed = 0, round = 0, exhausted = false, { maxToolRounds = DEFAULT_MAX_TOOL_ROUNDS, maxRemoteCalls = DEFAULT_MAX_REMOTE_CALLS } = {}) {
  const unbounded = !Number.isFinite(maxToolRounds) && !Number.isFinite(maxRemoteCalls);
  const chartReminder = '工具已返回真实业绩/回撤/净值/相关性/持仓/估值等量化数据时，写最终研报应配合表格主动输出 `fund-kpi` 与 1~2 张合法 JSON 的 ` ```fund-chart ` ECharts 图表（如 `{"type":"hbar","title":"近1年收益对比","unit":"%","items":[{"label":"002910","value":113.13}]}` 或 `scatter`/`bar`/`line`），严禁用 `████`/进度条/ASCII 字符画冒充图表，也绝不编造数字。';
  if (exhausted) {
    return `本轮已调用远程盈米 MCP ${remoteCallsUsed} 次（共 ${round} 轮工具）。`
      + `请立即基于已返回的数据完成结构化研报回答，明确标注数据口径、截止日期与未核实部分。${chartReminder}`;
  }
  if (unbounded) {
    return `本轮已调用远程盈米 MCP ${remoteCallsUsed} 次，当前第 ${round + 1} 轮；不限工具轮次与调用次数，请充分交叉核验后再作答。`
      + `本地 discover_fund_tools（支持传 "all" 一次解锁全部工具）、calculate_portfolio_math 与 analyze_fund_metrics 均不消耗远程配额。${chartReminder}`;
  }
  const remCalls = Math.max(0, maxRemoteCalls - remoteCallsUsed);
  const remRounds = Math.max(0, maxToolRounds - round);
  return `本轮盈米 MCP 工具剩余预算：远程调用 ${remCalls} 次，工具轮 ${remRounds} 轮。本地工具与命中缓存不扣远程额度；数据足够时直接完成研报回答。${chartReminder}`;
}

export function fundContextReserve({ now = Date.now() } = {}) {
  const sampleMessages = [
    { role: 'system', content: `${buildFundModeSystemPrompt({ now, hasPageContext: true })}\n\n${FUND_SOURCE_PRIORITY_PROMPT}` },
    { role: 'system', content: budgetInstructions() },
  ];
  // Reserve room for ~20 core tool schemas + system instructions.
  return estimateRequestTokens({ messages: sampleMessages, tools: [discoverToolsSchema()] }).used + 3600;
}

function fitFundToolContext(messages: TokenMessage[], tools: readonly unknown[], budget: number, readOnlyMessages: ReadonlySet<TokenMessage>) {
  while (requestCost(messages, tools) > budget) {
    let largest: (TokenMessage & { content: string }) | null = null;
    for (const message of messages) {
      if (message.role !== 'tool') continue;
      if (typeof message.content === 'string' && message.content.length > 500
        && (!largest || message.content.length > largest.content.length)) {
        largest = message as TokenMessage & { content: string };
      }
    }
    if (!largest) {
      throw new Error('基金工具返回资料超过模型上下文容量，请精简问题或调大上下文窗口。');
    }
    if (readOnlyMessages.has(largest)) {
      shrinkReadOnlyToolResult(largest);
      continue;
    }
    try {
      const parsed = JSON.parse(largest.content);
      const nextLimit = Math.max(300, Math.floor(largest.content.length * 0.6));
      const trimmed = trimToolPayload(parsed.data ?? parsed, nextLimit);
      parsed.data = trimmed.data;
      parsed.truncated = true;
      largest.content = JSON.stringify(parsed);
    } catch {
      largest.content = `${largest.content.slice(0, Math.max(300, Math.floor(largest.content.length * 0.6)))}…[已截断]`;
    }
  }
}

function budgetResult(reason: string, remoteCallsUsed: number, maxRemoteCalls = DEFAULT_MAX_REMOTE_CALLS) {
  return {
    kind: 'budget',
    ok: false,
    executed: false,
    code: 'ERR_FUND_TOOL_LIMIT',
    reason,
    remaining: {
      remoteCalls: Number.isFinite(maxRemoteCalls) ? Math.max(0, maxRemoteCalls - remoteCallsUsed) : null,
    },
    notice: '本次远程工具未执行。请依据已返回数据完成回答并注明未核实项。',
  };
}

function isEmptyToolPayload(data: unknown) {
  if (data === null || data === undefined) return true;
  if (typeof data === 'string') {
    const t = data.trim();
    return !t || t === '[]' || t === '{}';
  }
  if (Array.isArray(data)) return data.length === 0;
  if (typeof data === 'object') {
    const keys = Object.keys(data);
    if (!keys.length) return true;
    for (const k of ['list', 'data', 'items', 'records', 'rows']) {
      if (Array.isArray((data as Record<string, unknown>)[k]) && ((data as Record<string, unknown>)[k] as unknown[]).length === 0 && keys.length <= 3) return true;
    }
  }
  return false;
}

function parseToolArgs(call: ToolCall): ToolArgs {
  const raw = call?.function?.arguments;
  if (raw === undefined || raw === null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw)) as ToolArgs | null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new Error(`工具 ${call?.function?.name || ''} 的参数不是有效 JSON。`);
  }
}

/**
 * Create a per-turn Fund Mode MCP tool session with Layer-1 core tools,
 * on-demand category discovery, LRU caching, and Beijing daily quota tracking.
 */
export async function createFundToolSession({
  config,
  client,
  cache = sharedFundCache,
  storage,
  transport,
  preloadCategories = [],
  signal,
  now = Date.now,
}: FundToolSessionOptions = {}) {
  const resolvedConfig = config || await loadFundModeConfig(storage);
  const mcpClient = client || createYingmiMcpClient({
    endpoint: resolvedConfig.endpoint,
    apiKey: resolvedConfig.apiKey,
    authMode: resolvedConfig.authMode,
    accountServerUrl: resolvedConfig.accountServerUrl,
    transport,
  });

  let loadedTools = await loadCachedMcpTools(mcpClient.endpoint, { storage, now });
  if (!loadedTools || !loadedTools.length) {
    loadedTools = await mcpClient.listTools({ signal, timeoutMs: 20000 });
    await saveCachedMcpTools(mcpClient.endpoint, loadedTools, { storage, now });
  }
  const allTools = loadedTools.filter(tool =>
    tool?.name && !isBlockedFundTool(tool.name) && !isLocalOverrideFundTool(tool.name)
  );

  const allByName = new Map<string, FundMcpTool>(allTools.filter(tool => tool?.name).map(tool => [tool.name, tool]));
  const localCharts = new Map<string, LocalChart>();
  let localChartSeq = 0;
  const activeSchemas = new Map<string, FundToolSchema>();
  for (const coreTool of selectCoreMcpTools(allTools)) {
    activeSchemas.set(coreTool.name, toOpenAiToolSchema(coreTool));
  }
  if (Array.isArray(preloadCategories) && preloadCategories.length) {
    for (const extraTool of selectCategoryMcpTools(allTools, preloadCategories)) {
      if (!activeSchemas.has(extraTool.name)) {
        activeSchemas.set(extraTool.name, toOpenAiToolSchema(extraTool));
      }
    }
  }
  const hasMoreTools = allTools.length > activeSchemas.size;

  function getTools() {
    const list = [
      ...activeSchemas.values(),
      portfolioMathToolSchema(),
      fundMetricsMathToolSchema(),
      renderEchartLocalToolSchema(),
    ];
    if (hasMoreTools) list.push(discoverToolsSchema());
    return list;
  }

  function isAllowed(name: string) {
    return name === DISCOVER_TOOLS_NAME
      || name === PORTFOLIO_MATH_TOOL_NAME
      || name === FUND_METRICS_MATH_TOOL_NAME
      || isLocalOverrideFundTool(name)
      || activeSchemas.has(name);
  }

  function fingerprint(name: string, args: ToolArgs) {
    const isLocal = name === DISCOVER_TOOLS_NAME
      || name === PORTFOLIO_MATH_TOOL_NAME
      || name === FUND_METRICS_MATH_TOOL_NAME
      || isLocalOverrideFundTool(name);
    const cleanArgs = isLocal ? args : sanitizeFundToolArgs(name, args);
    return canonicalToolKey(mcpClient.endpoint, name, cleanArgs);
  }

  function isCached(name: string, args: ToolArgs) {
    if (name === DISCOVER_TOOLS_NAME || name === PORTFOLIO_MATH_TOOL_NAME || name === FUND_METRICS_MATH_TOOL_NAME || isLocalOverrideFundTool(name)) return true;
    const ttl = fundToolCacheTtl(name);
    if (ttl <= 0) return false;
    return cache.get(fingerprint(name, args)) !== null;
  }

  async function execute(name: string, args: ToolArgs, { signal: callSignal }: { signal?: AbortSignal } = {}): Promise<FundToolOutcome> {
    if (isLocalOverrideFundTool(name)) {
      const rawInput = args?.option ?? args?.echartsOption ?? args?.echarts_option
        ?? args?.chartOption ?? args?.chart_option ?? args?.config ?? args?.spec ?? args;
      const spec = parseChartSpec(rawInput) || parseEChartsOptionToSpec(rawInput, { fallbackTitle: (args?.title || '') as string });
      if (!spec) {
        return {
          ok: false,
          local: true,
          cached: true,
          toolName: LOCAL_RENDER_ECHART_TOOL,
          label: fundToolLabel(LOCAL_RENDER_ECHART_TOOL),
          durationMs: 0,
          charts: [],
          payload: {
            ok: false,
            error: '未能解析有效的图表数据或 ECharts option。请改用简明参数（type/title/unit/labels/series/items）或直接输出合法 JSON 的 ```fund-chart 代码块。',
          },
        };
      }
      const json = serializeChartSpecForFence(spec);
      const existing = [...localCharts.values()].find(entry => entry.json === json);
      const entry = existing || (() => {
        const id = `local-chart-${++localChartSeq}`;
        const created = {
          id,
          spec,
          json,
          fence: `\`\`\`fund-chart\n${json}\n\`\`\``,
        };
        localCharts.set(id, created);
        return created;
      })();
      return {
        ok: true,
        local: true,
        cached: true,
        toolName: LOCAL_RENDER_ECHART_TOOL,
        label: fundToolLabel(LOCAL_RENDER_ECHART_TOOL),
        durationMs: 0,
        charts: [],
        payload: {
          ok: true,
          renderedLocally: true,
          chartId: entry.id,
          title: spec.title || '数据图表',
          type: spec.type,
          placeholder: `[[chart:${entry.id}]]`,
          markdownBlock: entry.fence,
          instruction: `图表已由本地交互式 ECharts 校验并适配当前主题（不消耗远端额度）。请在最终研报对应位置插入占位符 [[chart:${entry.id}]]（或原样粘贴 markdownBlock），不要使用外部静态图片链接。`,
        },
      };
    }

    if (name === PORTFOLIO_MATH_TOOL_NAME) {
      const outcome = computePortfolioMath(args || {});
      return {
        ok: outcome.ok === true,
        local: true,
        cached: true,
        toolName: PORTFOLIO_MATH_TOOL_NAME,
        label: fundToolLabel(PORTFOLIO_MATH_TOOL_NAME),
        durationMs: 0,
        charts: [],
        payload: outcome,
      };
    }

    if (name === FUND_METRICS_MATH_TOOL_NAME) {
      const outcome = computeFundMetricsAnalysis(args || {});
      return {
        ok: outcome.ok === true,
        local: true,
        cached: true,
        toolName: FUND_METRICS_MATH_TOOL_NAME,
        label: fundToolLabel(FUND_METRICS_MATH_TOOL_NAME),
        durationMs: 0,
        charts: [],
        payload: outcome,
      };
    }

    if (name === DISCOVER_TOOLS_NAME) {
      const categories = Array.isArray(args?.categories) ? args.categories : [];
      const unlocked = selectCategoryMcpTools(allTools, categories);
      for (const tool of unlocked) {
        activeSchemas.set(tool.name, toOpenAiToolSchema(tool));
      }
      return {
        ok: true,
        local: true,
        cached: true,
        toolName: DISCOVER_TOOLS_NAME,
        label: fundToolLabel(DISCOVER_TOOLS_NAME),
        durationMs: 0,
        charts: [],
        payload: {
          ok: true,
          unlockedTools: unlocked.map(tool => ({
            name: tool.name,
            label: fundToolLabel(tool.name),
            description: String(tool.description || '').slice(0, 160),
          })),
          notice: unlocked.length
            ? '已将上述专项工具加载到本轮可用列表，下一轮可直接调用。'
            : '未匹配到新的专项工具，请检查分类名或使用现有工具。',
        },
      };
    }

    if (isBlockedFundTool(name)) {
      throw new Error('远端静态渲染工具已禁用，请直接输出 ```fund-chart JSON 代码块由本地渲染交互式 ECharts 图表。');
    }
    if (!allByName.has(name)) {
      throw new Error(`未找到盈米 MCP 工具：${name}`);
    }

    const sanitizedArgs = sanitizeFundToolArgs(name, args);
    const key = fingerprint(name, sanitizedArgs);
    const ttl = fundToolCacheTtl(name);
    const startedAt = now();

    if (ttl > 0) {
      const cached = cache.get(key);
      if (cached !== null) {
        return {
          ok: true,
          local: false,
          cached: true,
          toolName: name,
          label: fundToolLabel(name),
          durationMs: 0,
          charts: extractSafeChartUrls(cached.data, fundToolLabel(name)),
          payload: {
            ok: true,
            tool: name,
            cached: true,
            truncated: cached.truncated === true,
            data: cached.data,
          },
        };
      }
    }

    try {
      const raw = await mcpClient.callTool(name, sanitizedArgs, { signal: callSignal, timeoutMs: SINGLE_TOOL_TIMEOUT_MS });
      const durationMs = Math.max(0, now() - startedAt);
      if (mcpClient.lastQuota) void saveRemoteFundQuota(mcpClient.lastQuota, { storage, now });
      void incrementDailyFundUsage(1, { storage, now });

      if (raw.isError) {
        return {
          ok: false,
          local: false,
          cached: false,
          toolName: name,
          label: fundToolLabel(name),
          durationMs,
          charts: [],
          payload: {
            ok: false,
            tool: name,
            error: raw.text || '盈米 MCP 工具返回错误。',
          },
        };
      }

      const rawData = raw.structured !== null ? raw.structured : raw.text;
      const charts = extractSafeChartUrls(rawData, fundToolLabel(name));
      const trimmed = trimToolPayload(rawData);
      if (ttl > 0 && !isEmptyToolPayload(rawData)) {
        cache.set(key, { data: trimmed.data, truncated: trimmed.truncated }, ttl);
      }

      return {
        ok: true,
        local: false,
        cached: false,
        toolName: name,
        label: fundToolLabel(name),
        durationMs,
        charts,
        payload: {
          ok: true,
          tool: name,
          cached: false,
          truncated: trimmed.truncated,
          data: trimmed.data,
        },
      };
    } catch (error) {
      if ((error as Error | null | undefined)?.name === 'AbortError' || callSignal?.aborted) throw error;
      if ((error as { code?: string } | null | undefined)?.code === 'MCP_AUTH_ERROR' || (error as { code?: string } | null | undefined)?.code === 'MCP_RATE_LIMIT') throw error;
      const durationMs = Math.max(0, now() - startedAt);
      return {
        ok: false,
        local: false,
        cached: false,
        toolName: name,
        label: fundToolLabel(name),
        durationMs,
        charts: [],
        payload: {
          ok: false,
          tool: name,
          code: (error as { code?: string } | null | undefined)?.code || 'MCP_TOOL_ERROR',
          error: (error as Error | null | undefined)?.message || '盈米 MCP 工具调用失败。',
        },
      };
    }
  }

  return Object.freeze({
    endpoint: mcpClient.endpoint,
    totalToolCount: allTools.length,
    getTools,
    knownToolNames: () => [...allByName.keys(), DISCOVER_TOOLS_NAME, PORTFOLIO_MATH_TOOL_NAME, FUND_METRICS_MATH_TOOL_NAME, LOCAL_RENDER_ECHART_TOOL],
    isAllowed,
    fingerprint,
    isCached,
    execute,
    getLocalCharts: () => [...localCharts.values()],
    dispose() {},
  });
}

/**
 * Bounded Fund Research Mode tool loop.
 * Streams through the original ChatService/TurnRunner callbacks and never commits terminal state.
 */
export async function runFundResearchAnswer({
  connection,
  run,
  messages,
  createSession = createFundToolSession,
  hasPageContext = false,
  skillId = '',
  question = '',
  contextWindow,
  maxTokens = 0,
  maxToolRounds = DEFAULT_MAX_TOOL_ROUNDS,
  maxRemoteCalls = DEFAULT_MAX_REMOTE_CALLS,
  toolBudgetMs = DEFAULT_TOOL_BUDGET_MS,
  now = Date.now,
  requestIdPrefix = '',
  extraTools = [],
  extraInstructions = '',
  extraReferenceData,
  pageTarget,
  supportsVision = false,
  initialVisualContextSummary,
  onVisualEvidence,
  onSources,
  recordDiagnostic,
  onDelta,
  onReasoning,
  onFundMeta,
  onToolStart,
}: FundAnswerOptions = {} as FundAnswerOptions) {
  run.assertCurrent();
  const toolController = new AbortController();
  const cancel = () => toolController.abort(run.signal.reason);
  run.signal.addEventListener('abort', cancel, { once: true });

  const resolvedSkillId = skillId || inferFundSkillId(question);
  const resolvedSkill = getFundSkill(resolvedSkillId);
  run.phase('web-research', resolvedSkill ? `正在准备「${resolvedSkill.name}」工具…` : '正在连接盈米基金 MCP…');
  let session: Awaited<ReturnType<typeof createFundToolSession>>;
  try {
    session = await awaitWithAbort(createSession({
      signal: toolController.signal,
      now,
      preloadCategories: resolvedSkill?.preloadCategories || [],
    }), run.signal);
  } catch (error) {
    run.signal.removeEventListener('abort', cancel);
    throw error;
  }

  const clonedMessages = structuredClone(messages);
  const baseSystemParts = [];
  const nonSystemMessages = [];
  for (const message of clonedMessages) {
    if (message?.role === 'system') {
      const stripped = String(message.content || '').replace(READING_STYLE_PROMPT, '').trim();
      if (stripped) baseSystemParts.push(stripped);
    } else {
      nonSystemMessages.push(message);
    }
  }
  const baseSystemContent = baseSystemParts.join('\n\n');
  const systemPrompt = buildFundModeSystemPrompt({ now: now(), hasPageContext, skillId: resolvedSkillId });
  const systemMessage = { role: 'system', content: '' };
  const history: TokenMessage[] = [systemMessage, ...nonSystemMessages];
  const offeredExtras = extraTools.filter(tool => !tool.requiresVision || supportsVision);
  const byExtraName = new Map(offeredExtras.map(tool => [tool.name, tool]));
  const hasWebSearch = offeredExtras.some(tool => tool.countsAgainstSearchBudget);
  const evidence = createReadOnlyEvidence({ initialVisualContextSummary, maxImages: supportsVision ? PAGE_VISUAL_LIMIT : 0, onSources, onVisualEvidence });
  const readOnlyMessages = new Set<TokenMessage>();
  let extras: ReturnType<typeof createReadOnlyToolExecutor> | undefined;
  const readOnlySchemas = () => extras ? availableReadOnlyTools(offeredExtras, extras, evidence.remainingImages()).map(readOnlyToolSchema) : [];
  const syncSystemPrompt = (roundNum: number, isExhausted: boolean) => {
    systemMessage.content = [
      baseSystemContent,
      systemPrompt,
      budgetInstructions(remoteCallsUsed, roundNum, isExhausted, { maxToolRounds, maxRemoteCalls }),
      ...(extras ? [FUND_SOURCE_PRIORITY_PROMPT, readOnlyInstructions(extraInstructions), readOnlyBudgetNotice({ calls: isExhausted || !extras.remainingToolMs() ? 0 : extras.remainingCalls(),
        images: isExhausted ? 0 : evidence.remainingImages(), searches: hasWebSearch ? isExhausted ? 0 : extras.remainingSearches() : undefined })] : []),
    ].filter(Boolean).join('\n\n');
  };

  const budget = inputTokenBudget(contextWindow, maxTokens);
  let content = '';
  let reasoning = '';
  let remoteCallsUsed = 0;
  let remainingToolMs = toolBudgetMs;
  let forceFinal = false;
  let protocolRetries = 0;
  let timeoutRetries = 0;
  let stalledRounds = 0;
  const fundSources: FundSources = [];
  const fundCharts: ChartImage[] = [];
  const seenCharts = new Set();
  const roundResults = new Map<string, FundToolOutcome>();
  const executedFingerprints = new Set();

  try {
    run.assertCurrent();
    if (offeredExtras.length) {
      const reservedNames = [...(session.knownToolNames?.() ?? []), ...session.getTools().map(tool => tool.function.name),
        ...offeredExtras.filter(tool => session.isAllowed(tool.name)).map(tool => tool.name)];
      extras = createReadOnlyToolExecutor({ tools: offeredExtras, reservedNames, budget: readOnlyBudgetFor(offeredExtras), now, recordDiagnostic,
        context: { runId: run.runId ?? 'fund', signal: toolController.signal, deadlineAt: run.deadlineAt, pageTarget, supportsVision } });
      insertReadOnlyReference(history, extraReferenceData);
    }
    for (let round = 0; round <= maxToolRounds; round++) {
      run.assertCurrent();
      const fundTools = session.getTools();
      extras?.assertNoNameConflicts(fundTools.map(tool => tool.function.name));
      const available = [...fundTools, ...readOnlySchemas()];
      const timeExhausted = Number.isFinite(remainingToolMs) && remainingToolMs <= 0;
      const exhausted = forceFinal
        || round === maxToolRounds
        || (Number.isFinite(maxRemoteCalls) && remoteCallsUsed >= maxRemoteCalls)
        || timeExhausted
        || !available.length;
      const tools = exhausted ? [] : available;
      syncSystemPrompt(round, exhausted);
      fitFundToolContext(history, tools, budget, readOnlyMessages);
      evidence.syncSources();

      run.phase('waiting-model');
      const prefix = content;
      const reasoningPrefix = reasoning;
      let result;
      let retryDueToProtocol = false;
      for (let attempt = 0; ; attempt++) {
        run.assertCurrent();
        const requestId = attempt === 0
          ? `${requestIdPrefix}fund-answer-${round}`
          : `${requestIdPrefix}fund-answer-${round}-retry-${attempt}`;
        const retryForceFinal = retryDueToProtocol && (exhausted || fundSources.length > 0);
        const attemptTools = retryForceFinal ? [] : tools;
        if (retryForceFinal) {
          syncSystemPrompt(round, true);
          fitFundToolContext(history, attemptTools, budget, readOnlyMessages);
        }
        let attemptContent = '';
        let attemptReasoning = '';
        try {
          result = await awaitWithAbort(connection.request({
            requestId,
            purpose: 'answer',
            messages: history,
            tools: attemptTools,
            toolChoice: (exhausted || retryForceFinal) ? 'none' : 'auto',
            onDelta: (delta, full) => {
              run.assertCurrent();
              attemptContent = full;
              const liveCharts = session.getLocalCharts?.() || [];
              onDelta?.(delta, expandLocalChartTokens(joined(prefix, full), liveCharts));
            },
            onReasoning: (delta, full) => { run.assertCurrent(); attemptReasoning = full; onReasoning?.(delta, joined(reasoningPrefix, full)); },
          }), run.signal);
        } catch (error) {
          run.assertCurrent();
          const deadlineRemaining = Number.isFinite(run.deadlineAt) ? run.deadlineAt - now() : Infinity;
          const canRetryTimeout = (error as Error | null | undefined)?.name === 'TimeoutError'
            && !run.signal.aborted
            && !hasSubstantiveContent(attemptContent)
            && timeoutRetries < MAX_TIMEOUT_RETRIES
            && deadlineRemaining > 5000;
          const canRetryProtocol = isRetryableToolProtocolError(error as Parameters<typeof isRetryableToolProtocolError>[0])
            && !hasSubstantiveContent(attemptContent)
            && protocolRetries < MAX_PROTOCOL_RETRIES
            && deadlineRemaining > 5000;
          if (!canRetryTimeout && !canRetryProtocol) {
            throw error;
          }
          if (canRetryTimeout) {
            timeoutRetries++;
            retryDueToProtocol = false;
          } else {
            protocolRetries++;
            retryDueToProtocol = true;
          }
          if (attemptContent) onDelta?.('', prefix);
          if (attemptReasoning) onReasoning?.('', reasoningPrefix);
          run.phase('waiting-model');
          continue;
        }
        run.assertCurrent();
        if (!result || typeof result.content !== 'string' || !Array.isArray(result.toolCalls)) {
          throw new Error('当前模型服务不支持流式工具调用（tool_calls），无法在基金模式下调用盈米 MCP。');
        }
        const calls = result.toolCalls;
        const protocolInvalid = calls.length > 0 && (exhausted || retryForceFinal || calls.length > MAX_BATCH_CALLS || result.finishReason !== 'tool_calls');
        if (!protocolInvalid) break;
        const deadlineRemaining = Number.isFinite(run.deadlineAt) ? run.deadlineAt - now() : Infinity;
        if (hasSubstantiveContent(result.content) || protocolRetries >= MAX_PROTOCOL_RETRIES || deadlineRemaining <= 5000) {
          throw new Error('模型在基金数据收尾时仍请求工具或响应异常中断，请重试。');
        }
        protocolRetries++;
        retryDueToProtocol = true;
        if (result.content) onDelta?.('', prefix);
        if (result.reasoning) onReasoning?.('', reasoningPrefix);
        run.phase('waiting-model');
      }

      content = joined(prefix, result.content);
      reasoning = joined(reasoningPrefix, result.reasoning);
      const calls = result.toolCalls;
      if (!calls.length) {
        if (!result.content.trim()) throw new Error('模型返回了空回答，请重试。');
        const renderedLocalCharts = session.getLocalCharts?.() || [];
        const usedIds = new Set();
        for (const match of content.matchAll(/\[\[chart:([a-z0-9-]+)\]\]/gi)) {
          usedIds.add(match[1]);
        }
        let expanded = expandLocalChartTokens(content, renderedLocalCharts);
        const unreferenced = renderedLocalCharts.filter(entry =>
          !usedIds.has(entry.id) && !expanded.includes(entry.json)
        );
        if (unreferenced.length) {
          expanded = `${expanded.trimEnd()}\n\n${unreferenced.map(entry => entry.fence).join('\n\n')}`;
        }
        if (expanded !== content) {
          content = expanded;
          onDelta?.('', content);
        }
        return { content, reasoning, ...evidence.result(), fundSources, fundCharts, fundSkillId: resolvedSkillId };
      }

      const ids = new Set();
      const validated = calls.map((call): PlannedCall => {
        const name = call?.function?.name;
        const extraTool = byExtraName.get(name);
        if (!call?.id || ids.has(call.id) || !extraTool && !session.isAllowed(name)) {
          throw new Error(`模型请求了未开放的基金工具：${name || '未知'}`);
        }
        ids.add(call.id);
        if (extraTool && extras) {
          const execute = extraTool.requiresVision && !evidence.remainingImages()
            ? async () => ({ ok: false, payload: {}, errorCode: 'TOOL_UNAVAILABLE' })
            : extras.prepare(name, typeof call.function.arguments === 'string' ? call.function.arguments : JSON.stringify(call.function.arguments ?? {}));
          return { kind: 'extra', call, name, tool: extraTool, execute, budgetReason: '' };
        }
        const args = parseToolArgs(call);
        return {
          kind: 'fund',
          call,
          name,
          args,
          fingerprint: session.fingerprint(name, args),
          budgetReason: '',
        };
      });

      let plannedRemote = remoteCallsUsed;
      const plannedFingerprints = new Set(roundResults.keys());
      for (const entry of validated) {
        if (entry.kind === 'extra') continue;
        const isFree = entry.name === DISCOVER_TOOLS_NAME
          || entry.name === PORTFOLIO_MATH_TOOL_NAME
          || entry.name === FUND_METRICS_MATH_TOOL_NAME
          || isLocalOverrideFundTool(entry.name)
          || plannedFingerprints.has(entry.fingerprint)
          || session.isCached(entry.name, entry.args);
        if (isFree) continue;
        if (Number.isFinite(maxRemoteCalls) && plannedRemote >= maxRemoteCalls) {
          entry.budgetReason = 'call-limit';
          forceFinal = true;
          continue;
        }
        plannedFingerprints.add(entry.fingerprint);
        plannedRemote++;
      }

      history.push({
        role: 'assistant',
        content: result.message?.content ?? result.content,
        ...(typeof result.message?.reasoning_content === 'string' ? { reasoning_content: result.message.reasoning_content } : {}),
        tool_calls: structuredClone(calls),
      });

      const executable = validated.filter(entry => !entry.budgetReason);
      const hasNewFundWork = executable.some(entry => entry.kind === 'fund' && !executedFingerprints.has(entry.fingerprint));
      const startingExtraCalls = extras?.remainingCalls();
      if (executable.length) {
        onToolStart?.();
        const progressLabel = executable.length === 1
          ? `正在${fundToolLabel(executable[0]!.name)}…`
          : `正在${fundToolLabel(executable[0]!.name)}等 ${executable.length} 项查询…`;
        run.phase('web-research', progressLabel);
      }

      const extraResults: ReadOnlyToolResult[] = [];
      for (let index = 0; index < validated.length;) {
        run.assertCurrent();
        const first = validated[index]!;
        let end = index + 1;
        if (first.kind === 'fund') {
          while (end < validated.length && end - index < MAX_BATCH_CONCURRENCY && validated[end]!.kind === 'fund') end++;
        } else if (mayRunWebInParallel(first.tool)) {
          const next = validated[end];
          if (next?.kind === 'extra' && mayRunWebInParallel(next.tool)) end++;
        }
        const batch = validated.slice(index, end);
        index = end;
        if (Number.isFinite(remainingToolMs) && remainingToolMs <= 0) {
          for (const entry of batch) {
            if (!entry.budgetReason && entry.name !== DISCOVER_TOOLS_NAME) entry.budgetReason = 'time-limit';
          }
          forceFinal = true;
        }
        const startedAt = now();
        const runRemaining = Number.isFinite(run.deadlineAt) ? Math.max(1, run.deadlineAt - startedAt) : Infinity;
        const batchCap = Number.isFinite(remainingToolMs) ? Math.min(remainingToolMs, runRemaining) : runRemaining;
        const timerDelay = Number.isFinite(batchCap) ? Math.min(2_147_483_647, Math.max(1, batchCap)) : null;
        const timer = timerDelay !== null && batch.some(entry => !entry.budgetReason)
          ? setTimeout(
            () => toolController.abort(new DOMException('本轮基金数据查询已超过时间预算。', 'TimeoutError')),
            timerDelay,
          )
          : null;

        let batchResults;
        try {
          batchResults = await awaitWithAbort(Promise.all(batch.map(async entry => {
            run.assertCurrent();
            if (entry.budgetReason) return null;
            if (entry.kind === 'extra') return { kind: 'extra' as const, outcome: await entry.execute() };
            if (roundResults.has(entry.fingerprint)) {
              return { kind: 'fund' as const, outcome: roundResults.get(entry.fingerprint)! };
            }
            const outcome = await session.execute(entry.name, entry.args, { signal: toolController.signal });
            run.assertCurrent();
            toolController.signal.throwIfAborted();
            executedFingerprints.add(entry.fingerprint);
            if (!outcome.local && !outcome.cached) {
              remoteCallsUsed++;
            }
            if (outcome.ok && !outcome.local) {
              roundResults.set(entry.fingerprint, { ...outcome, cached: true, durationMs: 0 });
            }
            return { kind: 'fund' as const, outcome };
          })), toolController.signal);
        } finally {
          if (timer !== null) clearTimeout(timer);
          if (Number.isFinite(remainingToolMs)) {
            remainingToolMs -= Math.max(0, now() - startedAt);
          }
        }

        run.assertCurrent();
        for (let offset = 0; offset < batch.length; offset++) {
          const entry = batch[offset]!;
          const executed = batchResults[offset];
          if (entry.budgetReason || !executed) {
            history.push({
              role: 'tool',
              tool_call_id: entry.call.id,
              content: JSON.stringify(budgetResult(entry.budgetReason || 'time-limit', remoteCallsUsed, maxRemoteCalls)),
            });
            continue;
          }
          if (executed.kind === 'extra') {
            const message: ReadOnlyToolResult['message'] = { role: 'tool', tool_call_id: entry.call.id, content: toolResultJson(executed.outcome) };
            history.push(message);
            readOnlyMessages.add(message);
            extraResults.push({ message, outcome: executed.outcome });
            continue;
          }
          const { outcome } = executed;
          history.push({
            role: 'tool',
            tool_call_id: entry.call.id,
            content: JSON.stringify(outcome.payload),
          });
          if (!outcome.local) {
            fundSources.push({
              tool: outcome.toolName,
              label: outcome.label,
              cached: outcome.cached === true,
              ok: outcome.ok === true,
              durationMs: outcome.durationMs,
            });
            for (const chart of outcome.charts || []) {
              if (!seenCharts.has(chart.url)) {
                seenCharts.add(chart.url);
                fundCharts.push(chart);
              }
            }
          }
        }
        if (fundSources.length || fundCharts.length) {
          onFundMeta?.({ fundSources: [...fundSources], fundCharts: [...fundCharts], fundSkillId: resolvedSkillId });
        }
      }
      if (extraResults.length) {
        const nextFundTools = session.getTools();
        extras?.assertNoNameConflicts(nextFundTools.map(tool => tool.function.name));
        const nextTools = forceFinal || round + 1 >= maxToolRounds || remoteCallsUsed >= maxRemoteCalls || remainingToolMs <= 0
          ? [] : [...nextFundTools, ...readOnlySchemas()];
        fitFundToolContext(history, nextTools, budget, readOnlyMessages);
        evidence.publish(history, extraResults, nextTools, budget);
      }
      const hasNewExtraWork = extras?.remainingCalls() !== startingExtraCalls;
      if (!hasNewFundWork && !hasNewExtraWork && executable.length) {
        stalledRounds++;
        if (stalledRounds >= MAX_STALLED_ROUNDS) forceFinal = true;
      } else {
        stalledRounds = 0;
      }
    }
    throw new Error('基金研究工具循环未返回完整回答，请重试。');
  } finally {
    toolController.abort();
    session.dispose();
    run.signal.removeEventListener('abort', cancel);
  }
}
