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

interface McpRequestScope {
  signal: AbortSignal;
  remaining: () => number;
}

interface McpSession {
  id: string;
  serverInfo: McpServerInfo | null;
  handshake: { controller: AbortController; promise: Promise<void>; waiters: number; timeoutMs: number } | null;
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

class McpSessionLostError extends McpClientError {
  constructor(status = 0) {
    super('MCP 会话已失效，请重试。', { code: 'MCP_SESSION_LOST', status });
  }
}

function mcpAbortError() {
  return new DOMException('已取消 MCP 请求。', 'AbortError');
}

function mcpTimeoutError() {
  return new McpClientError('MCP 服务请求超时，请稍后重试。', { code: 'MCP_TIMEOUT', retryable: true });
}

async function withinMcpDeadline<T>(signal: AbortSignal | undefined, timeoutMs: number, operation: (scope: McpRequestScope) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const deadline = Number.isFinite(timeoutMs) && timeoutMs > 0 ? performance.now() + timeoutMs : null;
  const onAbort = () => controller.abort(signal?.reason instanceof McpClientError && signal.reason.code === 'MCP_TIMEOUT'
    ? signal.reason : mcpAbortError());
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const timer = deadline === null ? null : setTimeout(() => controller.abort(mcpTimeoutError()), timeoutMs);
  const remaining = () => {
    controller.signal.throwIfAborted();
    if (deadline === null) return timeoutMs;
    const budget = Math.ceil(deadline - performance.now());
    if (budget <= 0) {
      controller.abort(mcpTimeoutError());
      controller.signal.throwIfAborted();
    }
    return budget;
  };
  try {
    remaining();
    const result = await operation({ signal: controller.signal, remaining });
    remaining();
    return result;
  } finally {
    if (timer !== null) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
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

function isExplicitSessionLoss(rpcError: McpRpcError): boolean {
  const message = typeof rpcError.message === 'string' ? rpcError.message : '';
  const explicitCode = /^(?:mcp[_-])?(?:session[_-](?:expired|invalid)|(?:expired|invalid)[_-]session)(?:[_-]id)?$/i;
  return explicitCode.test(String(rpcError.code)) || explicitCode.test(message.trim())
    || /\bsession(?:[\s_-]+(?:id|identifier))?\s+(?:(?:is|has)\s+)?(?:expired|invalid)\b/i.test(message)
    || /\b(?:expired|invalid)[\s_-]+(?:mcp[\s_-]+)?session\b(?![\s_-]+(?:token|credential)\b)/i.test(message)
    || /会话\s*(?:ID\s*)?(?:已(?:经)?\s*)?(?:过期|失效|无效)/i.test(message);
}

function readRpcResult<Result>(response: McpTransportResponse, id: number, hasAssignedSession: boolean): Result {
  const missingSession = response.status === 404 && hasAssignedSession;
  if (!response.ok && response.status !== 400 && response.status !== 404) {
    throw classifyHttpError(response.status, response.body);
  }

  let parsed: McpRpcEnvelope | null = null;
  try {
    parsed = parseStreamableHttpBody(response.body, response.contentType, id);
  } catch (error) {
    if (response.ok) throw error;
  }
  const rpcError = parsed?.error ? classifyRpcError(parsed.error) : null;
  if (parsed?.error && parsed.id === id && !Object.hasOwn(parsed, 'result')) {
    if (rpcError?.code === 'MCP_AUTH_ERROR' || rpcError?.code === 'MCP_RATE_LIMIT') throw rpcError;
    if (isExplicitSessionLoss(parsed.error)) throw new McpSessionLostError(response.ok ? 0 : response.status);
  }
  if (!response.ok) {
    if (missingSession) throw new McpSessionLostError(response.status);
    throw classifyHttpError(response.status, response.body);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new McpClientError('MCP 服务返回了空响应。', { code: 'MCP_PROTOCOL_ERROR' });
  }
  if (rpcError) throw rpcError;
  return parsed.result as Result;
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
  let currentSession: McpSession | null = null;
  let lastQuota: McpQuota | null = null;
  const requestHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'mcp-session-id')),
  };

  async function rpc<Result>(session: McpSession, scope: McpRequestScope, method: string, params?: Record<string, unknown>): Promise<Result | null> {
    const id = method === 'notifications/initialized' ? undefined : nextId++;
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    const timeoutMs = scope.remaining();
    if (currentSession !== session) throw new McpSessionLostError();
    const response = await awaitWithAbort(transport({
      url,
      method: 'POST',
      headers: session.id ? { ...requestHeaders, 'Mcp-Session-Id': session.id } : { ...requestHeaders },
      body,
      timeoutMs,
      signal: scope.signal,
    }), scope.signal);
    scope.remaining();

    if (currentSession === session && response.quota && typeof response.quota === 'object') {
      lastQuota = response.quota;
    }
    if (id === undefined) return null;
    const result = readRpcResult<Result>(response, id, Boolean(session.id));
    if (method === 'initialize' && currentSession === session && response.sessionId) {
      session.id = response.sessionId;
    }
    return result;
  }

  function resetSession() {
    const handshake = currentSession?.handshake;
    currentSession = null;
    handshake?.controller.abort(mcpAbortError());
  }

  function startSession(timeoutMs: number): McpSession {
    const controller = new AbortController();
    const session: McpSession = { id: '', serverInfo: null, handshake: null };
    currentSession = session;
    const initializeSession = async (scope: McpRequestScope) => {
      const result = await rpc<{ serverInfo?: McpServerInfo }>(session, scope, 'initialize', {
        protocolVersion, capabilities: {}, clientInfo,
      });
      const notificationTimeout = Math.min(scope.remaining(), 5000);
      try {
        await withinMcpDeadline(scope.signal, notificationTimeout, notificationScope =>
          rpc(session, notificationScope, 'notifications/initialized'));
      } catch {
        // Some Streamable HTTP gateways do not acknowledge this notification.
      }
      scope.remaining();
      return result?.serverInfo || null;
    };
    const promise = Promise.resolve()
      .then(() => withinMcpDeadline(controller.signal, session.handshake?.timeoutMs ?? timeoutMs, initializeSession))
      .then(serverInfo => {
        session.serverInfo = serverInfo;
        session.handshake = null;
      }, (error: unknown) => {
        if (currentSession === session) currentSession = null;
        throw error;
      });
    session.handshake = { controller, promise, waiters: 0, timeoutMs };
    return session;
  }

  async function getSession(scope: McpRequestScope): Promise<McpSession> {
    const timeoutMs = scope.remaining();
    const session = currentSession ?? startSession(timeoutMs);
    const handshake = session.handshake;
    if (handshake) {
      handshake.waiters++;
      // Co-scheduled callers can share the longest budget available before the handshake starts.
      if (handshake.timeoutMs > 0) {
        handshake.timeoutMs = timeoutMs > 0 ? Math.max(handshake.timeoutMs, timeoutMs) : timeoutMs;
      }
      try {
        await awaitWithAbort(handshake.promise, scope.signal);
      } finally {
        handshake.waiters--;
        if (!handshake.waiters && currentSession === session && session.handshake === handshake) resetSession();
      }
    }
    return session;
  }

  async function initialize({ signal, timeoutMs = defaultTimeoutMs }: McpCallOptions = {}): Promise<{ serverInfo: McpServerInfo | null; sessionId: string }> {
    return withinMcpDeadline(signal, timeoutMs, async scope => {
      const session = await getSession(scope);
      return { serverInfo: session.serverInfo, sessionId: session.id };
    });
  }

  async function withSessionRecovery<Result>(scope: McpRequestScope, read: (session: McpSession) => Promise<Result>): Promise<Result> {
    let recovered = false;
    for (;;) {
      const session = await getSession(scope);
      try {
        return await read(session);
      } catch (error) {
        if (!(error instanceof McpSessionLostError)) throw error;
        scope.remaining();
        // Other reads may already have replaced this session while the request was in flight.
        if (currentSession === session) resetSession();
        if (recovered) throw error;
        recovered = true;
      }
    }
  }

  async function listTools({ signal, timeoutMs = defaultTimeoutMs }: McpCallOptions = {}): Promise<McpTool[]> {
    return withinMcpDeadline(signal, timeoutMs, scope => withSessionRecovery(scope, async session => {
      // Cursors belong to one traversal of one session. A recovery starts again at page one.
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const result = await rpc<{ tools?: McpTool[]; nextCursor?: string }>(session, scope, 'tools/list', cursor ? { cursor } : {});
        if (Array.isArray(result?.tools)) tools.push(...result.tools);
        cursor = typeof result?.nextCursor === 'string' ? result.nextCursor : undefined;
        if (!cursor) break;
      }
      return tools;
    }));
  }

  async function callTool(name: string, args: Record<string, unknown> = {}, { signal, timeoutMs = defaultTimeoutMs }: McpCallOptions = {}): Promise<ReturnType<typeof extractMcpToolResult>> {
    const toolName = String(name || '').trim();
    if (!toolName) throw new McpClientError('缺少要调用的 MCP 工具名称。', { code: 'MCP_INVALID_ARGS' });
    // The fund tool registry authorizes the read before it reaches this transport.
    return withinMcpDeadline(signal, timeoutMs, scope => {
      const params = JSON.parse(JSON.stringify({
        name: toolName,
        arguments: args && typeof args === 'object' ? args : {},
      })) as Record<string, unknown>;
      return withSessionRecovery(scope, async session => {
        const result = await rpc<McpToolResult>(session, scope, 'tools/call', params);
        return extractMcpToolResult(result);
      });
    });
  }

  return Object.freeze({
    endpoint: url,
    initialize,
    listTools,
    callTool,
    resetSession,
    get sessionId() { return currentSession?.id ?? ''; },
    get serverInfo() { return currentSession?.serverInfo ?? null; },
    get lastQuota() { return lastQuota; },
  });
}
