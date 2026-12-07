export interface McpProxyRequest {
  type?: string;
  requestId?: unknown;
  method?: unknown;
  headers?: unknown;
  body?: unknown;
  url?: unknown;
  timeoutMs?: unknown;
}

interface McpQuota {
  limit: number | null;
  remaining: number | null;
  used: number | null;
}

type McpProxyErrorCode = 'MCP_NETWORK_ERROR' | 'MCP_TIMEOUT' | 'MCP_ABORTED' | 'MCP_FORBIDDEN';

export type McpProxyResponse = {
  ok: boolean;
  code?: never;
  error?: never;
  status: number;
  statusText: string;
  contentType: string;
  sessionId: string;
  quota?: McpQuota;
  body: string;
} | { ok: false; status?: never; code: McpProxyErrorCode; error: string };

interface ProxyOptions {
  fetchImpl?: typeof fetch;
  storage?: Parameters<typeof getAccountSession>[0];
}

interface ActiveRequest {
  controller: AbortController;
  abortedByCaller: boolean;
  timedOut: boolean;
}

import { getAccountSession, isBuiltInAccountMcpProxyUrl } from '../utils/account-auth.ts';
import { awaitWithAbort } from '../utils/abortable.ts';

const MAX_PROXY_TIMEOUT_MS = 90000;
const DEFAULT_PROXY_TIMEOUT_MS = 20000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB safety cap per MCP HTTP response.
const MCP_CALLER_PATHS = new Set(['/src/sidepanel/index.html', '/src/options/index.html']);

const activeRequests = new Map<string, ActiveRequest>();

function validateProxyUrl(rawUrl: unknown, { allowedAccountServerUrl = '' } = {}): string {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('无效的 MCP 服务地址。');
  }
  if (parsed.username || parsed.password) throw new Error('MCP 服务地址不能包含用户名或密码。');
  parsed.hash = '';
  const host = String(parsed.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  const isBuiltIn = isBuiltInAccountMcpProxyUrl(parsed)
    || Boolean(allowedAccountServerUrl && isBuiltInAccountMcpProxyUrl(parsed, allowedAccountServerUrl));
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (isLoopback || isBuiltIn))) {
    throw new Error('MCP 代理仅允许访问 HTTPS 服务（或内置授权地址 / 本机回环地址）。');
  }
  return parsed.toString();
}

function sanitizeHeaders(rawHeaders: unknown): Record<string, string> {
  const clean: Record<string, string> = {};
  if (!rawHeaders || typeof rawHeaders !== 'object') return clean;
  for (const [key, value] of Object.entries(rawHeaders)) {
    const name = String(key || '').trim();
    if (!name || typeof value !== 'string') continue;
    // Block forbidden browser-managed headers.
    if (/^(host|origin|referer|cookie|connection|content-length)$/i.test(name)) continue;
    clean[name] = value;
  }
  return clean;
}

function extractQuotaHeaders(headers: Pick<Headers, 'get'> | null | undefined): McpQuota | null {
  if (!headers?.get) return null;
  const readNum = (...names: string[]) => {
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

async function readBoundedText(response: Response, signal: AbortSignal, maxBytes = MAX_RESPONSE_BYTES): Promise<string> {
  if (!response.body?.getReader) {
    const text = await awaitWithAbort(response.text(), signal);
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let result = '';
  try {
    while (true) {
      const { value, done } = await awaitWithAbort(reader.read(), signal);
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        const allowed = Math.max(0, value.byteLength - (totalBytes - maxBytes));
        if (allowed > 0) result += decoder.decode(value.subarray(0, allowed), { stream: true });
        break;
      }
      result += decoder.decode(value, { stream: true });
    }
    result += decoder.decode();
    return result;
  } finally {
    try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
    try { reader.releaseLock(); } catch {}
  }
}

export function abortMcpProxyRequest(requestId: unknown): boolean {
  const id = String(requestId || '').trim();
  if (!id) return false;
  const entry = activeRequests.get(id);
  if (!entry) return false;
  entry.abortedByCaller = true;
  entry.controller.abort(new DOMException('已取消 MCP 请求。', 'AbortError'));
  activeRequests.delete(id);
  return true;
}

export async function executeMcpProxyRequest(message: McpProxyRequest | null | undefined, {
  fetchImpl = globalThis.fetch,
  storage = globalThis.chrome?.storage?.local,
}: ProxyOptions = {}): Promise<McpProxyResponse> {
  const requestId = String(message?.requestId || '').trim() || crypto.randomUUID();
  if (activeRequests.has(requestId)) throw new Error('MCP 请求编号正在使用。');
  const method = String(message?.method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
  const headers = sanitizeHeaders(message?.headers);
  const body = typeof message?.body === 'string' ? message.body : '';
  const requestedTimeout = Number(message?.timeoutMs);
  const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? Math.min(requestedTimeout, MAX_PROXY_TIMEOUT_MS)
    : DEFAULT_PROXY_TIMEOUT_MS;

  const controller = new AbortController();
  const entry = { controller, abortedByCaller: false, timedOut: false };
  activeRequests.set(requestId, entry);

  const timer = setTimeout(() => {
    entry.timedOut = true;
    controller.abort(new DOMException('MCP 请求超时。', 'TimeoutError'));
  }, timeoutMs);

  let url;
  try {
    try {
      url = validateProxyUrl(message?.url);
    } catch (validationError) {
      const session = storage?.get
        ? await awaitWithAbort(getAccountSession(storage).catch((): null => null), controller.signal) : null;
      if (session?.mode !== 'account' || session.status !== 'active' || !session.token || !session.serverUrl) {
        throw validationError;
      }
      url = validateProxyUrl(message?.url, { allowedAccountServerUrl: session.serverUrl });
    }
    controller.signal.throwIfAborted();
    const response = await awaitWithAbort(fetchImpl(url, {
      method,
      headers,
      body: method === 'GET' ? undefined : body,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    }), controller.signal);
    if (response.redirected || response.type === 'opaqueredirect'
      || (response.url && response.url !== url) || (response.status >= 300 && response.status < 400)) {
      return { ok: false, code: 'MCP_NETWORK_ERROR', error: 'MCP 服务返回了重定向，请填写最终服务地址。' };
    }
    const text = await readBoundedText(response, controller.signal);
    const quota = extractQuotaHeaders(response.headers);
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
    if (entry.timedOut || (error as Error)?.name === 'TimeoutError') {
      return { ok: false, code: 'MCP_TIMEOUT', error: 'MCP 服务请求超时，请稍后重试。' };
    }
    if (entry.abortedByCaller || (error as Error)?.name === 'AbortError') {
      return { ok: false, code: 'MCP_ABORTED', error: '已取消 MCP 请求。' };
    }
    if (!url) throw error;
    return { ok: false, code: 'MCP_NETWORK_ERROR', error: '无法连接 MCP 服务，请检查网络或服务地址。' };
  } finally {
    clearTimeout(timer);
    if (activeRequests.get(requestId) === entry) {
      activeRequests.delete(requestId);
    }
  }
}

function isMcpCaller(sender: chrome.runtime.MessageSender | null | undefined, runtimeId: string | undefined): boolean {
  if (!runtimeId || sender?.id !== runtimeId || typeof sender.url !== 'string') return false;
  if (sender.origin !== undefined && sender.origin !== `chrome-extension://${runtimeId}`) return false;
  try {
    const url = new URL(sender.url);
    return url.protocol === 'chrome-extension:' && url.host === runtimeId
      && !url.username && !url.password && MCP_CALLER_PATHS.has(url.pathname);
  } catch {
    return false;
  }
}

export function handleMcpProxyMessage(message: McpProxyRequest | null | undefined, sender: chrome.runtime.MessageSender | null | undefined,
  sendResponse: (response: McpProxyResponse | { ok: boolean }) => void, { runtimeId = globalThis.chrome?.runtime?.id, fetchImpl = globalThis.fetch } = {}): boolean {
  if (message?.type !== 'MCP_HTTP_REQUEST' && message?.type !== 'MCP_HTTP_ABORT') return false;
  if (!isMcpCaller(sender, runtimeId)) {
    sendResponse({ ok: false, code: 'MCP_FORBIDDEN', error: '仅允许扩展内部调用 MCP 代理。' });
    return false;
  }
  if (message.type === 'MCP_HTTP_ABORT') {
    sendResponse({ ok: abortMcpProxyRequest(message.requestId) });
    return false;
  }
  executeMcpProxyRequest(message, { fetchImpl })
    .then(sendResponse)
    .catch(error => sendResponse({ ok: false, code: 'MCP_NETWORK_ERROR', error: error?.message || 'MCP 代理请求失败。' }));
  return true;
}
