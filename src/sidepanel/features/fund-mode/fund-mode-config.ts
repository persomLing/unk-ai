import { createMcpHttpClient, sanitizeMcpEndpoint } from '../../../utils/mcp-http-client.ts';
import {
  ACCOUNT_SESSION_KEY,
  getAccountSession,
  normalizeAccountSession,
  syncAccountProfile,
} from '../../../utils/account-auth.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { filterAvailableFundTools, hasPersonalFundInput, isPersonalFundTool } from './fund-tool-registry.ts';

type FundStorage = Pick<chrome.storage.StorageArea, 'get' | 'set' | 'remove'> | null;
type McpClient = ReturnType<typeof createMcpHttpClient>;
export type FundMcpTool = Awaited<ReturnType<McpClient['listTools']>>[number];
type McpTransport = NonNullable<Parameters<typeof createMcpHttpClient>[0]>['transport'];

export interface FundModeConfig {
  version: number;
  endpoint: string;
  apiKey: string;
  dailyQuota: number;
  lastConnectedAt: string;
  lastToolCount: number;
  authMode: 'x-api-key' | 'bearer';
  source: 'user' | 'server-default' | 'none';
  accountServerUrl?: string;
}

type RawFundModeConfig = Partial<Record<keyof FundModeConfig, unknown>>;
interface FundStorageOptions { storage?: FundStorage; now?: () => number }
interface YingmiClientOptions {
  endpoint?: string;
  apiKey?: string;
  authMode?: FundModeConfig['authMode'];
  accountServerUrl?: string;
  transport?: McpTransport;
}

export const FUND_MODE_STORAGE_KEY = 'fundModeConfig';
export const FUND_TOOLS_CACHE_KEY = 'fundModeToolsCache';
export const DEFAULT_YINGMI_ENDPOINT = 'https://stargate.yingmi.com/mcp/v2';
export const DEFAULT_DAILY_QUOTA = 500;
export const TOOLS_LIST_TTL_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_FUND_MODE_CONFIG = Object.freeze({
  version: 1,
  endpoint: DEFAULT_YINGMI_ENDPOINT,
  apiKey: '',
  dailyQuota: DEFAULT_DAILY_QUOTA,
  lastConnectedAt: '',
  lastToolCount: 0,
  authMode: 'x-api-key',
  source: 'none',
});

function defaultStorage() {
  return globalThis.chrome?.storage?.local || null;
}

export function normalizeFundModeConfig(raw: unknown = {}): FundModeConfig {
  const source = raw && typeof raw === 'object' ? raw as RawFundModeConfig : {};
  let endpoint = DEFAULT_YINGMI_ENDPOINT;
  if (typeof source.endpoint === 'string' && source.endpoint.trim()) {
    try {
      endpoint = sanitizeMcpEndpoint(source.endpoint);
    } catch {
      endpoint = DEFAULT_YINGMI_ENDPOINT;
    }
  }
  const quota = Number(source.dailyQuota);
  const apiKey = typeof source.apiKey === 'string' ? source.apiKey.trim() : '';
  const authMode = source.authMode === 'bearer' ? 'bearer' : 'x-api-key';
  const cfgSource = ['user', 'server-default'].includes(source.source as string)
    ? source.source as 'user' | 'server-default'
    : (apiKey ? 'user' : 'none');
  return {
    version: 1,
    endpoint,
    apiKey,
    dailyQuota: Number.isFinite(quota) && quota > 0 ? Math.round(quota) : DEFAULT_DAILY_QUOTA,
    lastConnectedAt: typeof source.lastConnectedAt === 'string' ? source.lastConnectedAt : '',
    lastToolCount: Number.isInteger(source.lastToolCount) && (source.lastToolCount as number) >= 0 ? source.lastToolCount as number : 0,
    authMode,
    source: cfgSource,
  };
}

export function hasFundModeApiKey(config: Pick<RawFundModeConfig, 'apiKey'> | null | undefined) {
  return Boolean(config && typeof config.apiKey === 'string' && config.apiKey.trim().length > 0);
}

/** Redact sensitive fields before logging or exporting diagnostics. */
export function redactFundModeConfig(config: unknown) {
  const normalized = normalizeFundModeConfig(config);
  return {
    version: normalized.version,
    endpoint: normalized.endpoint,
    hasApiKey: hasFundModeApiKey(normalized),
    source: normalized.source,
    dailyQuota: normalized.dailyQuota,
    lastConnectedAt: normalized.lastConnectedAt,
    lastToolCount: normalized.lastToolCount,
  };
}

/** Load only the user's own local Yingmi configuration (never includes server session token). */
export async function loadOwnFundModeConfig(storage: FundStorage = defaultStorage()): Promise<FundModeConfig> {
  if (!storage?.get) return normalizeFundModeConfig();
  try {
    const data = await storage.get(FUND_MODE_STORAGE_KEY);
    return normalizeFundModeConfig(data?.[FUND_MODE_STORAGE_KEY]);
  } catch {
    return normalizeFundModeConfig();
  }
}

/**
 * Load effective Yingmi configuration:
 * 1) User's own API key takes precedence (`source: 'user'`, `authMode: 'x-api-key'`).
 * 2) Otherwise, if logged in to an active UNK account whose server has a default Yingmi key,
 *    fall back to the server proxy endpoint (`source: 'server-default'`, `authMode: 'bearer'`).
 */
export async function loadFundModeConfig(storage: FundStorage = defaultStorage()): Promise<FundModeConfig> {
  if (!storage?.get) return normalizeFundModeConfig();
  try {
    const data = await storage.get([FUND_MODE_STORAGE_KEY, ACCOUNT_SESSION_KEY]);
    const own = normalizeFundModeConfig(data?.[FUND_MODE_STORAGE_KEY]);
    if (own.apiKey) {
      return { ...own, authMode: 'x-api-key', source: 'user' };
    }
    const session = normalizeAccountSession(data?.[ACCOUNT_SESSION_KEY] as Parameters<typeof normalizeAccountSession>[0]);
    if (session.mode === 'account' && session.status === 'active' && session.token && session.yingmi?.enabled && session.serverUrl) {
      const rawProxy = `${session.serverUrl}${session.yingmi.endpoint || '/api/unk/mcp/yingmi'}`;
      try {
        const proxyEndpoint = sanitizeMcpEndpoint(rawProxy, { allowedAccountServerUrl: session.serverUrl });
        return {
          ...own,
          endpoint: proxyEndpoint,
          apiKey: session.token,
          authMode: 'bearer',
          source: 'server-default',
          accountServerUrl: session.serverUrl,
        };
      } catch {
        // Invalid proxy endpoint cannot proxy MCP safely; treat as unconfigured.
      }
    }
    return { ...own, authMode: 'x-api-key', source: 'none' };
  } catch {
    return normalizeFundModeConfig();
  }
}

/**
 * Ensure fund-mode configuration reflects any newly enabled server-default Yingmi key
 * when logged in to an active UNK account without a local personal API key.
 */
export async function syncFundModeWithAccount({
  storage = defaultStorage(),
  fetchImpl = globalThis.fetch,
  signal,
  force = false,
}: Pick<FundStorageOptions, 'storage'> & { fetchImpl?: typeof fetch; signal?: AbortSignal; force?: boolean } = {}): Promise<FundModeConfig> {
  const initial = await loadFundModeConfig(storage);
  if (hasFundModeApiKey(initial) && (!force || initial.source === 'user')) {
    return initial;
  }
  const session = await getAccountSession(storage);
  if (session.mode !== 'account' || session.status !== 'active' || !session.token || !session.serverUrl) {
    return initial;
  }
  if (!force && session.yingmi?.enabled) {
    return initial;
  }
  const timerController = new AbortController();
  const onAbort = () => timerController.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) return initial;
    signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    await awaitWithTimeout(
      syncAccountProfile({
        storage,
        fetchImpl,
        signal: timerController.signal,
        force: true,
      }),
      {
        signal: timerController.signal,
        timeoutMs: 5000,
        message: '同步账号盈米配置超时',
        onTimeout: () => timerController.abort(new DOMException('同步超时', 'TimeoutError')),
      } as Parameters<typeof awaitWithTimeout>[1],
    );
  } catch {
    // Offline/timeout falls back gracefully to current config.
  } finally {
    signal?.removeEventListener?.('abort', onAbort);
  }
  return loadFundModeConfig(storage);
}

export async function saveFundModeConfig(patch: RawFundModeConfig = {}, storage: FundStorage = defaultStorage()) {
  const current = await loadOwnFundModeConfig(storage);
  const next = normalizeFundModeConfig({ ...current, ...patch, authMode: 'x-api-key' });
  const toPersist = {
    version: 1,
    endpoint: next.endpoint,
    apiKey: next.apiKey,
    dailyQuota: next.dailyQuota,
    lastConnectedAt: next.lastConnectedAt,
    lastToolCount: next.lastToolCount,
  };
  if (storage?.set) {
    await storage.set({ [FUND_MODE_STORAGE_KEY]: toPersist });
  }
  return loadFundModeConfig(storage);
}

export async function loadCachedMcpTools(endpoint: string, { storage = defaultStorage(), now = Date.now }: FundStorageOptions = {}): Promise<FundMcpTool[] | null> {
  if (!storage?.get) return null;
  try {
    const data = await storage.get(FUND_TOOLS_CACHE_KEY);
    const entry = data?.[FUND_TOOLS_CACHE_KEY] as { endpoint: string; tools?: unknown; cachedAt?: number } | undefined;
    if (!entry || entry.endpoint !== endpoint || !Array.isArray(entry.tools) || !entry.tools.length) return null;
    if (now() - Number(entry.cachedAt || 0) > TOOLS_LIST_TTL_MS) return null;
    return entry.tools as FundMcpTool[];
  } catch {
    return null;
  }
}

export async function saveCachedMcpTools(endpoint: string, tools: FundMcpTool[], { storage = defaultStorage(), now = Date.now }: FundStorageOptions = {}) {
  if (!storage?.set || !Array.isArray(tools)) return;
  try {
    await storage.set({
      [FUND_TOOLS_CACHE_KEY]: {
        version: 1,
        endpoint,
        cachedAt: now(),
        tools,
      },
    });
  } catch {
    // Non-fatal cache write failure.
  }
}

export async function clearCachedMcpTools(storage: FundStorage = defaultStorage()) {
  if (!storage?.remove) return;
  try {
    await storage.remove(FUND_TOOLS_CACHE_KEY);
  } catch {
    // Ignore cleanup errors.
  }
}

function tryOriginForUnkMcp(endpoint: string) {
  try {
    const parsed = new URL(String(endpoint || '').trim());
    if (String(parsed.pathname || '').startsWith('/api/unk/mcp/')) {
      return parsed.origin;
    }
  } catch {}
  return '';
}

export function createYingmiMcpClient({
  endpoint = DEFAULT_YINGMI_ENDPOINT,
  apiKey = '',
  authMode = 'x-api-key',
  accountServerUrl = '',
  transport,
}: YingmiClientOptions = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('尚未配置盈米 MCP API Key，请先在设置页「基金研究」中填写，或登录已启用默认盈米的账号。');
  const headers: Record<string, string> = authMode === 'bearer'
    ? { Authorization: `Bearer ${key}` }
    : { 'x-api-key': key };
  const resolvedAllowedServer = accountServerUrl || (authMode === 'bearer' ? tryOriginForUnkMcp(endpoint) : '');
  const client = createMcpHttpClient({
    endpoint,
    headers,
    allowedAccountServerUrl: resolvedAllowedServer,
    ...(transport ? { transport } : {}),
  });
  return Object.freeze({
    ...client,
    get sessionId() { return client.sessionId; },
    get serverInfo() { return client.serverInfo; },
    get lastQuota() { return client.lastQuota; },
    async callTool(...params: Parameters<McpClient['callTool']>) {
      if (isPersonalFundTool(params[0]) || hasPersonalFundInput(params[1])) {
        throw new Error('基金研究不提供个人账户查询。');
      }
      return client.callTool(...params);
    },
  });
}

export async function testFundModeConnection({
  endpoint = DEFAULT_YINGMI_ENDPOINT,
  apiKey = '',
  authMode = 'x-api-key',
  accountServerUrl = '',
  transport,
  signal,
  storage = defaultStorage(),
  now = Date.now,
}: YingmiClientOptions & FundStorageOptions & { signal?: AbortSignal } = {}) {
  const startedAt = now();
  const client = createYingmiMcpClient({ endpoint, apiKey, authMode, accountServerUrl, transport });
  const tools = await client.listTools({ signal, timeoutMs: 20000 });
  const latencyMs = Math.max(0, now() - startedAt);
  await saveCachedMcpTools(client.endpoint, tools, { storage, now });
  const available = filterAvailableFundTools(tools);
  return {
    ok: true,
    endpoint: client.endpoint,
    toolCount: available.length,
    latencyMs,
    serverInfo: client.serverInfo,
    tools: available,
  };
}
