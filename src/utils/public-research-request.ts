interface PublicResearchOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  deadlineAt?: number;
}

import { awaitWithAbort } from './abortable.ts';
import { WEB_RESEARCH_BUDGET_MS } from '../app/model-timeouts.ts';
import { publicResearchUrl } from './public-research-url.ts';
import { PUBLIC_RESEARCH_RESPONSE_BYTES } from './public-research-limits.ts';

const MAX_BYTES = PUBLIC_RESEARCH_RESPONSE_BYTES;
const MAX_REDIRECTS = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
export const PUBLIC_RESEARCH_REDIRECT_ERROR = 'ERR_PUBLIC_RESEARCH_REDIRECT';

function redirectError(message: string) {
  return Object.assign(new Error(message), { code: PUBLIC_RESEARCH_REDIRECT_ERROR });
}

function redirectTarget(response: Response, currentUrl: string): string {
  const current = new URL(currentUrl);
  if (response.type === 'opaqueredirect') {
    // Chromium withholds Location even for extension pages. The only
    // independent alternative is the same explicit HTTP address over TLS.
    if (current.protocol === 'http:' && !current.port) {
      current.protocol = 'https:';
      return publicResearchUrl(current.href);
    }
    throw redirectError('浏览器未公开重定向目标。请在浏览器打开链接并引用最终网页。');
  }
  const location = response.headers?.get?.('location');
  if (!location) throw redirectError('重定向缺少目标。请在浏览器打开链接并引用最终网页。');
  let next = '';
  try { next = publicResearchUrl(new URL(location, currentUrl).href); } catch {}
  if (!next || (current.protocol === 'https:' && !next.startsWith('https:'))) {
    throw redirectError('重定向目标不是可安全读取的公开网页。');
  }
  return next;
}

async function boundedBody(response: Response, signal: AbortSignal): Promise<{ text: string; truncated: boolean }> {
  const reader = response.body?.getReader?.();
  if (!reader) throw new Error('公开网页没有可读取的响应正文。');
  const chunks: Uint8Array[] = [];
  let size = 0, truncated = false;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await awaitWithAbort(reader.read(), signal);
      signal.throwIfAborted();
      if (done) break;
      const bytes = value.subarray(0, MAX_BYTES - size);
      if (bytes.byteLength) chunks.push(bytes);
      size += bytes.byteLength;
      if (value.byteLength > bytes.byteLength) { truncated = true; break; }
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const utf8 = new TextDecoder().decode(bytes);
    const charset = String(response.headers?.get?.('content-type') || '').match(/charset\s*=\s*["']?([^;"'\s]+)/i)?.[1]
      || utf8.match(/<meta\b[^>]*charset\s*=\s*["']?([^"'\s/>]+)/i)?.[1] || 'utf-8';
    let text = utf8;
    try { text = new TextDecoder(charset).decode(bytes); } catch { /* Keep UTF-8 when the declared charset is unsupported. */ }
    return { text, truncated };
  } finally {
    // Cancellation must not wait for a non-cooperating stream's cleanup.
    try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
    try { reader.releaseLock(); } catch {}
  }
}

export async function requestPublicResearchPage(url: unknown, { fetchImpl = globalThis.fetch, signal, deadlineAt }: PublicResearchOptions = {}) {
  const requestedUrl = publicResearchUrl(url);
  if (!requestedUrl) throw new TypeError('公开检索只接受公开 HTTP/HTTPS 地址。');
  if (deadlineAt !== undefined && !Number.isFinite(deadlineAt)) throw new TypeError('公开检索截止时间无效。');
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason || new DOMException('公开检索已停止。', 'AbortError'));
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  const remaining = Math.min(WEB_RESEARCH_BUDGET_MS, deadlineAt === undefined ? Infinity : deadlineAt - Date.now());
  if (remaining <= 0) controller.abort(new DOMException('公开检索超时。', 'TimeoutError'));
  const timer = setTimeout(() => controller.abort(new DOMException('公开检索超时。', 'TimeoutError')), Math.max(1, remaining));
  try {
    let target = requestedUrl;
    const visited = new Set();
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      controller.signal.throwIfAborted();
      if (visited.has(target)) throw redirectError('公开网页重定向出现循环。');
      visited.add(target);
      const response = await awaitWithAbort(fetchImpl(target, { method: 'GET', credentials: 'omit',
        redirect: 'manual', referrerPolicy: 'no-referrer',
        headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9' }, signal: controller.signal }), controller.signal);
      controller.signal.throwIfAborted();
      if (response.redirected || (response.url && publicResearchUrl(response.url) !== target)) {
        throw redirectError('公开网页响应地址变化，不能跟随未核验的重定向。');
      }
      if (response.type === 'opaqueredirect' || REDIRECT_STATUSES.has(response.status)) {
        try { Promise.resolve(response.body?.cancel()).catch(() => {}); } catch {}
        target = redirectTarget(response, target);
        continue;
      }
      if (!response.ok) throw Object.assign(new Error(`公开网页请求失败（HTTP ${response.status}）。`), { status: response.status });
      const type = String(response.headers?.get?.('content-type') || '').toLowerCase();
      if (type && !/^(?:text\/(?:html|plain)|application\/xhtml\+xml)(?:;|$)/.test(type)) throw new Error('来源类型不是可读取的网页正文。');
      const body = await boundedBody(response, controller.signal);
      controller.signal.throwIfAborted();
      return { ...body, type, url: target, requestedUrl };
    }
    throw redirectError('公开网页重定向超过次数限制。');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
