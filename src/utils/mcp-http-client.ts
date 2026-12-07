import { isBuiltInAccountMcpProxyUrl } from './account-auth.ts';
import { awaitWithAbort } from './abortable.ts';

const DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const DEFAULT_CLIENT_INFO = Object.freeze({ name: 'unk-ai', version: '0.20.0' });
const DEFAULT_TIMEOUT_MS = 18000;
const MAX_LIST_PAGES = 10;

type McpId = string | number | null;
type McpEndpointOptions = { allowedAccountServerUrl?: string };
type McpCallOptions = { signal?: AbortSignal; timeoutMs?: number };
type McpErrorOptions = { code?: string; status?: number; retryable?: boolean; cause?: unknown };
type McpRpcError = { message?: unknown; code?: unknown };
type McpRpcEnvelope = { id?: McpId; result?: unknown; error?: McpRpcError };
type McpServerInfo = { name: string; version: string };
type McpContent = { type: string; text?: unknown; resource?: { text?: unknown } };
type McpToolResult = { content?: McpContent[]; structuredContent?: unknown; isError?: boolean };
type McpQuota = { limit: number | null; remaining: number | null; used: number | null };

interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

interface McpTransportRequest extends McpCallOptions {
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

interface McpTransportResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  contentType?: string;
  sessionId?: string;
  quota?: McpQuota;
  body: string;
  error?: string;
  code?: string;
}

type McpTransport = (request?: McpTransportRequest) => Promise<McpTransportResponse>;

interface McpClientOptions extends McpEndpointOptions {
  endpoint?: string;
  headers?: Record<string, string>;
  transport?: McpTransport;
  clientInfo?: { name: string; version: string };
  protocolVersion?: string;
  defaultTimeoutMs?: number;
}

export class McpClientError extends Error {
  declare code: string;
  declare status: number;
  declare retryable: boolean;

  constructor(message: string, { code = 'MCP_ERROR', status = 0, retryable = false, cause }: McpErrorOptions = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'McpClientError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

export function isAllowedMcpEndpointUrl(parsed: URL | null | undefined, { allowedAccountServerUrl = '' }: McpEndpointOptions = {}): boolean {
  if (!parsed || typeof parsed !== 'object') return false;
  if (parsed.protocol === 'https:') return true;
  if (parsed.protocol !== 'http:') return false;
  const host = String(parsed.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return true;
  if (isBuiltInAccountMcpProxyUrl(parsed)) return true;
  return Boolean(allowedAccountServerUrl && isBuiltInAccountMcpProxyUrl(parsed, allowedAccountServerUrl));
}

export function sanitizeMcpEndpoint(endpoint: unknown, options: McpEndpointOptions = {}): string {
  const raw = String(endpoint || '').trim();
  if (!raw) throw new McpClientError('请先配置 MCP 服务端点地址。', { code: 'MCP_INVALID_ENDPOINT' });
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new McpClientError('MCP 服务端点不是有效的 URL。', { code: 'MCP_INVALID_ENDPOINT' });
  }
  if (parsed.username || parsed.password) {
    throw new McpClientError('MCP 服务端点不能包含用户名或密码。', { code: 'MCP_INVALID_ENDPOINT' });
  }
  if (!isAllowedMcpEndpointUrl(parsed, options)) {
    throw new McpClientError('MCP 服务端点仅支持 HTTPS 协议（本地测试支持 127.0.0.1 / localhost）。', { code: 'MCP_INVALID_ENDPOINT' });
  }
  parsed.hash = '';
  return parsed.toString();
}

/** Parse a Streamable HTTP response body (JSON or text/event-stream) for a JSON-RPC reply. */
export function parseStreamableHttpBody(body: unknown, contentType = '', expectedId: McpId = null): McpRpcEnvelope | null {
  const text = String(body || '').trim();
  if (!text) return null;
  const isSse = /text\/event-stream/i.test(contentType) || (!text.startsWith('{') && !text.startsWith('[') && /(?:^|\n)data:/i.test(text));
  if (!isSse) {
    try {
      const parsed = JSON.parse(text) as McpRpcEnvelope | McpRpcEnvelope[] | null;
      if (Array.isArray(parsed)) {
        if (expectedId !== null) {
          const matched = parsed.find(item => item && item.id === expectedId);
          if (matched) return matched;
        }
        return parsed.find(item => item && ('result' in item || 'error' in item)) || parsed[0] || null;
      }
      return parsed;
    } catch (error) {
      throw new McpClientError('MCP 服务返回了无法解析的 JSON 数据。', { code: 'MCP_PROTOCOL_ERROR', cause: error });
    }
  }

  const messages: McpRpcEnvelope[] = [];
  let dataLines: string[] = [];
  const flush = () => {
    if (!dataLines.length) return;
    const payload = dataLines.join('\n').trim();
    dataLines = [];
    if (!payload || payload === '[DONE]') return;
    try {
      const parsed = JSON.parse(payload) as McpRpcEnvelope | McpRpcEnvelope[] | null;
      if (Array.isArray(parsed)) messages.push(...parsed);
      else if (parsed && typeof parsed === 'object') messages.push(parsed);
    } catch {
      // Ignore non-JSON SSE keepalive/comment payloads.
    }
  };

  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine === '') {
      flush();
      continue;
    }
    if (rawLine.startsWith(':')) continue;
    if (rawLine.startsWith('data:')) {
      dataLines.push(rawLine.slice(5).trimStart());
    }
  }
  flush();

  if (!messages.length) {
    throw new McpClientError('MCP SSE 响应中未包含有效的 JSON-RPC 消息。', { code: 'MCP_PROTOCOL_ERROR' });
  }
  if (expectedId !== null) {
    const matched = messages.find(item => item && item.id === expectedId);
    if (matched) return matched;
  }
  return messages.findLast(item => item && ('result' in item || 'error' in item)) || messages[messages.length - 1]!;
}

function classifyHttpError(status: number, bodyText = ''): McpClientError {
  const snippet = String(bodyText || '').trim().slice(0, 200);
  if (status === 401 || status === 403) {
    return new McpClientError('MCP 认证失败（401/403），请检查 API Key 是否有效。', { code: 'MCP_AUTH_ERROR', status });
  }
  if (status === 429) {
    return new McpClientError('MCP 调用频率或每日配额已达上限（429），请稍后再试或等待次日重置。', { code: 'MCP_RATE_LIMIT', status });
  }
  if (status >= 500) {
    return new McpClientError(`MCP 服务端暂时不可用（HTTP ${status}）。`, { code: 'MCP_UPSTREAM_ERROR', status, retryable: true });
  }
  return new McpClientError(`MCP 请求失败（HTTP ${status}）${snippet ? `：${snippet}` : ''}。`, { code: 'MCP_HTTP_ERROR', status });
}

function classifyRpcError(rpcError: McpRpcError): McpClientError {
  const message = String(rpcError?.message || 'MCP 工具执行失败。');
  const code = Number(rpcError?.code);
  if (/quota|limit|配额|上限|频率|429/i.test(message) || code === 429) {
    return new McpClientError(`MCP 配额受限：${message}`, { code: 'MCP_RATE_LIMIT' });
  }
  if (/auth|key|unauthorized|forbidden|鉴权|密钥/i.test(message) || code === 401 || code === 403) {
    return new McpClientError(`MCP 鉴权失败：${message}`, { code: 'MCP_AUTH_ERROR' });
  }
  return new McpClientError(message, { code: 'MCP_RPC_ERROR' });
}

export function extractQuotaFromHeaders(headers: Pick<Headers, 'get'> | null | undefined): McpQuota | null {
  if (!headers?.get) return null;
  const readNum = (...names: string[]): number | null => {
    for (const name of names) {
      const raw = headers.get(name);
      if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
        const n = Number(raw);
        if (Number.isFinite(n) && n >= 0) return Math.round(n);
      }
    }
    return null;
  };
  const limit = readNum('x-ratelimit-limit', 'ratelimit-limit', 'x-quota-limit', 'x-daily-limit');
  const remaining = readNum('x-ratelimit-remaining', 'ratelimit-remaining', 'x-quota-remaining', 'x-daily-remaining');
  const used = readNum('x-ratelimit-used', 'x-quota-used', 'x-daily-used');
  if (limit === null && remaining === null && used === null) return null;
  const computedUsed = used !== null ? used : (limit !== null && remaining !== null ? Math.max(0, limit - remaining) : null);
  return { limit, remaining, used: computedUsed };
}

/** Direct fetch transport for Node tests or environments with direct HTTPS access. */
export function createFetchMcpTransport(fetchImpl = globalThis.fetch): McpTransport {
  return async function fetchTransport({ url, method = 'POST', headers = {}, body = '', timeoutMs = DEFAULT_TIMEOUT_MS, signal }: McpTransportRequest = {}): Promise<McpTransportResponse> {
    if (typeof fetchImpl !== 'function') {
      throw new McpClientError('当前运行环境不支持网络请求。', { code: 'MCP_NETWORK_ERROR' });
    }
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort(signal!.reason || new DOMException('已取消 MCP 请求。', 'AbortError'));
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException('MCP 请求超时。', 'TimeoutError'));
    }, timeoutMs) : null;

    try {
      const response = await awaitWithAbort(fetchImpl(url!, {
        method,
        headers,
        body: method === 'GET' ? undefined : body,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      }), controller.signal);
      if (response.redirected || response.type === 'opaqueredirect' || (response.url && response.url !== url)
        || (response.status >= 300 && response.status < 400)) {
        throw new McpClientError('MCP 服务返回了重定向，请填写最终服务地址。', { code: 'MCP_NETWORK_ERROR' });
      }
      const text = await awaitWithAbort(response.text(), controller.signal);
      const quota = extractQuotaFromHeaders(response.headers);
      return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText || '',
        contentType: response.headers?.get?.('content-type') || '',
        sessionId: response.headers?.get?.('mcp-session-id') || '',
        ...(quota ? { quota } : {}),
        body: text,
      };
    } catch (error) {
      if (error instanceof McpClientError) throw error;
      if (timedOut || (error as Error)?.name === 'TimeoutError') {
        throw new McpClientError('MCP 服务请求超时，请稍后重试。', { code: 'MCP_TIMEOUT', retryable: true, cause: error });
      }
      if (signal?.aborted || (error as Error)?.name === 'AbortError') {
        const abortError = new DOMException('已取消 MCP 请求。', 'AbortError');
        throw abortError;
      }
      throw new McpClientError('无法连接 MCP 服务，请检查网络状态。', { code: 'MCP_NETWORK_ERROR', retryable: true, cause: error });
    } finally {
      if (timer !== null) clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
    }
  };
}

/** Extension runtime transport that delegates HTTPS fetch to the MV3 background service worker. */
export function createExtensionMcpTransport(runtime: Pick<typeof chrome.runtime, 'sendMessage'> | undefined = globalThis.chrome?.runtime): McpTransport {
  return async function extensionTransport({ url, method = 'POST', headers = {}, body = '', timeoutMs = DEFAULT_TIMEOUT_MS, signal }: McpTransportRequest = {}): Promise<McpTransportResponse> {
    if (!runtime?.sendMessage) {
      return createFetchMcpTransport()({ url, method, headers, body, timeoutMs, signal });
    }
    if (signal?.aborted) {
      throw new DOMException('已取消 MCP 请求。', 'AbortError');
    }
    const requestId = `mcp-${crypto.randomUUID()}`;
    const abortRemote = () => {
      try {
        void runtime.sendMessage({ type: 'MCP_HTTP_ABORT', requestId }).catch(() => {});
      } catch { /* Ignore cleanup errors when service worker is inactive. */ }
    };

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = <T>(fn: (value: T) => void, value: T): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        signal?.removeEventListener?.('abort', onAbort);
        fn(value);
      };
      const onAbort = () => {
        abortRemote();
        finish(reject, new DOMException('已取消 MCP 请求。', 'AbortError'));
      };
      const timer = timeoutMs > 0 ? setTimeout(() => {
        abortRemote();
        finish(reject, new McpClientError('MCP 服务请求超时，请稍后重试。', { code: 'MCP_TIMEOUT', retryable: true }));
      }, timeoutMs + 1500) : null;

      signal?.addEventListener?.('abort', onAbort, { once: true });

      Promise.resolve(runtime.sendMessage({
        type: 'MCP_HTTP_REQUEST',
        requestId,
        url,
        method,
        headers,
        body,
        timeoutMs,
      })).then((response: McpTransportResponse | null | undefined) => {
        if (!response || typeof response !== 'object') {
          finish(reject, new McpClientError('后台 MCP 代理未返回有效响应。', { code: 'MCP_NETWORK_ERROR' }));
          return;
        }
        if (response.error && !response.status) {
          if (response.code === 'MCP_ABORTED') {
            finish(reject, new DOMException('已取消 MCP 请求。', 'AbortError'));
            return;
          }
          finish(reject, new McpClientError(response.error, {
            code: response.code || 'MCP_NETWORK_ERROR',
            retryable: response.code === 'MCP_TIMEOUT' || response.code === 'MCP_NETWORK_ERROR',
          }));
          return;
        }
        finish(resolve, response);
      }).catch(error => {
        finish(reject, new McpClientError(error?.message || '无法连接后台 MCP 代理。', { code: 'MCP_NETWORK_ERROR', cause: error }));
      });
    });
  };
}

/** Extract readable text & structured payloads from an MCP tools/call result. */
export function extractMcpToolResult(result: McpToolResult | null | undefined) {
  if (!result || typeof result !== 'object') {
    return { isError: false, text: '', structured: null, rawContent: [] };
  }
  const content = Array.isArray(result.content) ? result.content : [];
  const textParts = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'text' && typeof item.text === 'string') {
      textParts.push(item.text);
    } else if (item.type === 'resource' && typeof item.resource?.text === 'string') {
      textParts.push(item.resource.text);
    }
  }
  const text = textParts.join('\n').trim();
  let structured = result.structuredContent ?? null;
  if (structured === null && text && (text.startsWith('{') || text.startsWith('['))) {
    try {
      structured = JSON.parse(text);
    } catch {
      structured = null;
    }
  }
  return {
    isError: result.isError === true,
    text,
    structured,
    rawContent: content,
  };
}

/**
 * Reusable MCP Streamable HTTP Client.
 * Supports initialize handshake, session tracking, tools/list, and tools/call.
 */
export function createMcpHttpClient({
  endpoint,
  headers = {},
  transport = createExtensionMcpTransport(),
  clientInfo = DEFAULT_CLIENT_INFO,
  protocolVersion = DEFAULT_PROTOCOL_VERSION,
  defaultTimeoutMs = DEFAULT_TIMEOUT_MS,
  allowedAccountServerUrl = '',
}: McpClientOptions = {}) {
  const url = sanitizeMcpEndpoint(endpoint, { allowedAccountServerUrl });
  let nextId = 1;
  let sessionId = '';
  let initialized = false;
  let serverInfo: McpServerInfo | null = null;
  let lastQuota: McpQuota | null = null;
  let initializingPromise: Promise<{ serverInfo: McpServerInfo | null; sessionId: string }> | null = null;

  function buildHeaders() {
    const merged: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    };
    if (sessionId) merged['Mcp-Session-Id'] = sessionId;
    return merged;
  }

  async function rpc<Result>(method: string, params: Record<string, unknown> | undefined, { signal, timeoutMs = defaultTimeoutMs, notification = false }: McpCallOptions & { notification?: boolean } = {}): Promise<Result | null> {
    const id = notification ? undefined : nextId++;
    const payload = notification
      ? { jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }
      : { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) };

    const response = await transport({
      url,
      method: 'POST',
      headers: buildHeaders(),
      body: JSON.stringify(payload),
      timeoutMs,
      signal,
    });

    if (response.sessionId) sessionId = response.sessionId;
    if (response.quota && typeof response.quota === 'object') lastQuota = response.quota;
    if (notification) {
      // Notifications may return 202 Accepted / 204 No Content / 200 OK.
      return null;
    }
    if (!response.ok) {
      throw classifyHttpError(response.status, response.body);
    }
    const parsed = parseStreamableHttpBody(response.body, response.contentType, id);
    if (!parsed || typeof parsed !== 'object') {
      throw new McpClientError('MCP 服务返回了空响应。', { code: 'MCP_PROTOCOL_ERROR' });
    }
    if (parsed.error) {
      throw classifyRpcError(parsed.error);
    }
    return parsed.result as Result;
  }

  async function initialize({ signal, timeoutMs = defaultTimeoutMs }: McpCallOptions = {}): Promise<{ serverInfo: McpServerInfo | null; sessionId: string }> {
    if (initialized) return { serverInfo, sessionId };
    if (initializingPromise) return initializingPromise;
    initializingPromise = (async () => {
      const result = await rpc<{ serverInfo?: McpServerInfo }>('initialize', {
        protocolVersion,
        capabilities: {},
        clientInfo,
      }, { signal, timeoutMs });
      serverInfo = result?.serverInfo || null;
      initialized = true;
      try {
        await rpc('notifications/initialized', undefined, { signal, timeoutMs: Math.min(timeoutMs, 5000), notification: true });
      } catch {
        // Some Streamable HTTP gateways do not require or acknowledge notifications/initialized.
      }
      return { serverInfo, sessionId };
    })();
    try {
      return await initializingPromise;
    } finally {
      initializingPromise = null;
    }
  }

  async function listTools({ signal, timeoutMs = defaultTimeoutMs }: McpCallOptions = {}): Promise<McpTool[]> {
    await initialize({ signal, timeoutMs });
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const result = await rpc<{ tools?: McpTool[]; nextCursor?: string }>('tools/list', cursor ? { cursor } : {}, { signal, timeoutMs });
      if (Array.isArray(result?.tools)) {
        tools.push(...result.tools);
      }
      cursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : '';
      if (!cursor) break;
    }
    return tools;
  }

  async function callTool(name: string, args: Record<string, unknown> = {}, { signal, timeoutMs = defaultTimeoutMs }: McpCallOptions = {}): Promise<ReturnType<typeof extractMcpToolResult>> {
    const toolName = String(name || '').trim();
    if (!toolName) throw new McpClientError('缺少要调用的 MCP 工具名称。', { code: 'MCP_INVALID_ARGS' });
    await initialize({ signal, timeoutMs });
    const result = await rpc<McpToolResult>('tools/call', {
      name: toolName,
      arguments: args && typeof args === 'object' ? args : {},
    }, { signal, timeoutMs });
    return extractMcpToolResult(result);
  }

  function resetSession() {
    sessionId = '';
    initialized = false;
    serverInfo = null;
  }

  return Object.freeze({
    endpoint: url,
    initialize,
    listTools,
    callTool,
    resetSession,
    get sessionId() { return sessionId; },
    get serverInfo() { return serverInfo; },
    get lastQuota() { return lastQuota; },
  });
}
