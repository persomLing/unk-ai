import type { BoundVideoTarget } from '../sidepanel/features/video-notes/video-request.ts';
import { cancelYouTubePanel, fetchYouTubePanel } from './youtube-panel.ts';
import type { PageTarget } from '../types/domain.ts';

type ReadingApi = Pick<typeof chrome, 'runtime' | 'tabs' | 'scripting'>;
type VideoReadingTarget = PageTarget & { tabId: number; url: string };
type VideoMetadata = ReturnType<typeof biliVideoMetadata>;
type ReadingResult = ReturnType<typeof validateVideoResult> & { reason?: string };
type BiliViewData = { bvid: string; aid: number; title: string; pages: { page: number; cid: number }[] };
interface VideoReadingJob {
  target: VideoReadingTarget; youtubeHost?: VideoReadingTarget; explicit: boolean; parts: number[] | null; controller: AbortController;
  selectedCid?: string;
  requestId: string; deadlineAt: number; timer?: ReturnType<typeof setTimeout>;
}
interface ReadingOptions { chrome?: ReadingApi; fetch?: typeof fetch; timeoutMs?: number; requestMs?: number; ioTimeoutMs?: number; partDelayMs?: number }
interface ReadRequest { type?: string; requestId?: string; runId?: string; conversationId?: string; turnId?: string; target?: PageTarget; youtubeHost?: PageTarget; explicit?: boolean; parts?: unknown; deadlineAt?: number }

import { awaitWithAbort, awaitWithTimeout } from '../utils/abortable.ts';
import { assertPageTarget } from '../utils/page-target.ts';
import { VIDEO_READING_PORT, VIDEO_LIMITS, videoTarget, videoError, parseVideoUrl, videoPageUrl,
  validateVideoResult, validateVideoBundleResult } from '../sidepanel/features/video-notes/video-request.ts';
import { readYouTubeTranscript } from '../sidepanel/features/video-notes/youtube-adapter.ts';
import { readYouTubeIdentity } from '../sidepanel/features/video-notes/youtube-player.ts';
import { biliApiData, biliVideoMetadata, biliSubtitleTrack, biliSubtitleBody,
  readBilibiliPageIdentity } from '../sidepanel/features/video-notes/bilibili-adapter.ts';

const token = (value: unknown): value is string => typeof value === 'string' && /^[\w:-]{1,160}$/.test(value);
function trusted(api: ReadingApi, sender: chrome.runtime.MessageSender | undefined): boolean {
  if (sender?.id !== api.runtime.id || sender.tab) return false;
  try {
    const url = new URL(sender!.url!), expected = new URL(api.runtime.getURL('src/sidepanel/index.html'));
    return url.origin === expected.origin && url.protocol === expected.protocol
      && url.host === expected.host && url.pathname === expected.pathname;
  } catch { return false; }
}

/** One short, read-only job per trusted sidepanel port. Disconnect revokes its work. */
export function createVideoReadingService({ chrome: api = globalThis.chrome, fetch: fetcher = globalThis.fetch,
  timeoutMs = VIDEO_LIMITS.timeoutMs, requestMs = VIDEO_LIMITS.requestMs, ioTimeoutMs = 3000, partDelayMs = 200 }: ReadingOptions = {}) {
  const sessions = new Set<VideoReadingJob>(), ports = new Set<chrome.runtime.Port>(), cleanups = new Map<chrome.runtime.Port, () => void>();
  let disposed = false;
  function check(session: VideoReadingJob): void {
    session.controller.signal.throwIfAborted();
    if (disposed || !sessions.has(session)) throw videoError('VIDEO_SESSION_CLOSED', '字幕读取已结束。');
    if (Date.now() >= session.deadlineAt) throw new DOMException('视频字幕读取超时，请重试。', 'TimeoutError');
  }
  async function wait<T>(session: VideoReadingJob, operation: () => T): Promise<Awaited<T>> {
    check(session);
    const result = await awaitWithTimeout(Promise.resolve().then(() => { check(session); return operation(); }), {
      signal: session.controller.signal, timeoutMs: ioTimeoutMs, message: '核对原视频页面超时，请重试。',
    });
    check(session);
    return result;
  }
  async function verify(session: VideoReadingJob, video?: VideoMetadata): Promise<VideoReadingTarget> {
    const target = session.target;
    const tab = await wait(session, () => api.tabs.get(target.tabId));
    assertPageTarget({ tabId: target.tabId, url: target.url }, { tabId: tab.id, url: tab.url });
    const frames = await wait(session, () => api.scripting.executeScript({
      target: { tabId: target.tabId, ...(target.documentId ? { documentIds: [target.documentId] } : { frameIds: [0] }) },
      world: 'MAIN', injectImmediately: true, func: readBilibiliPageIdentity,
    }));
    const frame = frames?.find(entry => entry.frameId === 0);
    const actual = videoTarget({ tabId: tab.id, url: frame?.result?.url, documentId: frame?.documentId }, { documentRequired: true }) as VideoReadingTarget;
    assertPageTarget(target, actual);
    const expectedBvid = video?.bvid || parseVideoUrl(actual.url)!.bvid;
    const { bvid, cid, selectedCid } = frame!.result!;
    const liveCid = selectedCid ?? cid;
    const invalidSelection = selectedCid !== undefined && (
      !/^[1-9]\d*$/.test(selectedCid) || !Number.isSafeInteger(Number(selectedCid))
    );
    // Once a live selection is observed, a later read must still see it.
    // A missing, ambiguous or conflicting row cannot fall back to bootstrap data.
    const reason = invalidSelection || (session.selectedCid !== undefined && selectedCid === undefined) ? 'video-selection-invalid'
      : bvid && expectedBvid && bvid !== expectedBvid ? 'video-bvid-mismatch'
      : (selectedCid && cid && cid !== selectedCid) || (session.selectedCid !== undefined && selectedCid !== session.selectedCid)
        || (video && liveCid && Number(liveCid) !== video.cid) ? 'video-cid-mismatch' : '';
    if (reason) {
      throw videoError('PAGE_CHANGED', '播放器仍在切换视频或分 P，请等待加载完成后重新整理。', reason);
    }
    session.selectedCid = selectedCid;
    session.target = actual;
    return actual;
  }
  async function verifyYouTube(session: VideoReadingJob, target: VideoReadingTarget) {
    const parsed = parseVideoUrl(target.url);
    if (parsed?.platform !== 'youtube') throw videoError('VIDEO_TARGET_INVALID', '请打开原 YouTube 视频。');
    const tab = await wait(session, () => api.tabs.get(target.tabId));
    assertPageTarget({ tabId: target.tabId, url: target.url }, { tabId: tab.id, url: tab.url });
    const frames = await wait(session, () => api.scripting.executeScript({
      target: { tabId: target.tabId, ...(target.documentId ? { documentIds: [target.documentId] } : { frameIds: [0] }) },
      world: 'MAIN', injectImmediately: true, func: readYouTubeIdentity,
    }));
    const frame = frames.find(entry => entry.frameId === 0);
    const actual = videoTarget({ tabId: tab.id, url: frame?.result?.url, documentId: frame?.documentId }, { documentRequired: true });
    assertPageTarget(target, actual);
    if (frame?.result?.videoId !== parsed.videoId) {
      throw videoError('PAGE_CHANGED', 'YouTube 播放器尚未切到原视频，请等待视频加载完成。', 'video-player-changed');
    }
    return actual;
  }

  async function requestPanel(session: VideoReadingJob, host: BoundVideoTarget, body: string, maxBytes: number) {
    check(session);
    const signal = session.controller.signal;
    const requestId = crypto.randomUUID();
    const target = { tabId: host.tabId, documentIds: [host.documentId] };
    const cancel = () => {
      void api.scripting.executeScript({ target, world: 'ISOLATED', func: cancelYouTubePanel, args: [requestId] }).catch(() => {});
    };
    const deadlineAt = Math.min(session.deadlineAt, Date.now() + requestMs);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const frames = await awaitWithTimeout(api.scripting.executeScript({
        target, world: 'ISOLATED', func: fetchYouTubePanel,
        args: [{ url: host.url, body, requestId, deadlineAt, maxBytes }],
      }), { signal, timeoutMs: requestMs + 500, message: '读取 YouTube 文字稿超时。' });
      check(session);
      const response = frames.find(frame => frame.frameId === 0 && frame.documentId === host.documentId)?.result;
      if (!response) throw videoError('PAGE_CHANGED', '原视频页面已关闭或刷新。');
      if ('text' in response) return response.text;
      switch (response.error) {
        case 'changed': throw videoError('PAGE_CHANGED', '原视频页面已变化。');
        case 'denied': throw videoError('VIDEO_ACCESS_DENIED', 'YouTube 拒绝了文字稿请求，请确认视频可公开播放。');
        case 'budget': throw videoError('VIDEO_INPUT_BUDGET', 'YouTube 文字稿超出读取上限。');
        case 'timeout': throw new DOMException('读取 YouTube 文字稿超时。', 'TimeoutError');
        default: throw videoError('VIDEO_HTTP_ERROR', 'YouTube 文字稿读取失败，请稍后重试。');
      }
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  async function readYouTube(session: VideoReadingJob, videoId: string) {
    const source = session.explicit ? session.youtubeHost : session.target;
    const host = source && await verifyYouTube(session, source);
    const target = session.explicit
      ? { ...session.target, documentId: session.target.documentId || 'explicit:youtube:' + videoId }
      : host!;
    return readYouTubeTranscript(target, async (url, body) => {
      const maxBytes = body ? 16 * 1024 * 1024 : 8 * 1024 * 1024;
      const text = body && host ? await requestPanel(session, host, body, maxBytes)
        : await requestText(session, url, 'omit', maxBytes, 'YouTube', body);
      if (host) await verifyYouTube(session, host);
      check(session);
      return text;
    });
  }

  async function requestText(session: VideoReadingJob, url: string, credentials: RequestCredentials,
    maxBytes: number, platform: string, body?: string): Promise<string> {
    check(session);
    const controller = new AbortController();
    const abort = () => controller.abort(session.controller.signal.reason);
    session.controller.signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException('读取 ' + platform + '字幕超时，请稍后重试。', 'TimeoutError')), requestMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await awaitWithAbort(fetcher(url, { signal: controller.signal, credentials,
        redirect: 'error', ...(body ? { method: 'POST', body, headers: { 'Content-Type': 'application/json' } }
          : { headers: { Accept: platform === 'YouTube' ? '*/*' : 'application/json' } }) }), controller.signal);
      check(session); controller.signal.throwIfAborted();
      if (response.redirected || (response.url && response.url !== url)) {
        throw videoError('VIDEO_REDIRECT_DENIED', '字幕请求发生了未经验证的跳转，已停止读取。');
      }
      if (!response.ok) {
        throw videoError(response.status === 401 || response.status === 403 ? 'VIDEO_ACCESS_DENIED' : 'VIDEO_HTTP_ERROR',
          response.status === 401 || response.status === 403
            ? (platform === 'YouTube' ? 'YouTube 拒绝了链接读取，请打开该视频页面后使用视频笔记。' : 'B 站拒绝了视频字幕请求，请确认登录状态和访问权限。')
            : platform + '字幕请求失败，请稍后重试。');
      }
      if (Number(response.headers.get('content-length')) > maxBytes) throw videoError('VIDEO_INPUT_BUDGET', '视频信息响应超出读取上限。');
      reader = response.body?.getReader();
      if (!reader) throw videoError('VIDEO_API_INVALID', '字幕接口返回了空响应。');
      const decoder = new TextDecoder(), chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await awaitWithAbort(reader.read(), controller.signal);
        check(session); controller.signal.throwIfAborted();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw videoError('VIDEO_INPUT_BUDGET', '视频信息响应超出读取上限。');
        chunks.push(decoder.decode(value, { stream: true }));
      }
      chunks.push(decoder.decode());
      return chunks.join('');
    } finally {
      clearTimeout(timer);
      session.controller.signal.removeEventListener('abort', abort);
      controller.abort();
      void reader?.cancel().catch(() => {});
    }
  }
  async function json(session: VideoReadingJob, url: string, credentials: RequestCredentials, video?: VideoMetadata, { fullTranscript = false, verifyPage = true } = {}): Promise<unknown> {
    if (verifyPage) await verify(session, video);
    const text = await requestText(session, url, credentials, fullTranscript ? Infinity : VIDEO_LIMITS.maxBytes, 'B 站');
    if (verifyPage) await verify(session, video);
    try { return JSON.parse(text); }
    catch { throw videoError('VIDEO_API_INVALID', '字幕接口未返回有效数据，请稍后重试。'); }
  }
  async function read(session: VideoReadingJob): Promise<ReadingResult> {
    const parsed = parseVideoUrl(session.target.url)!;
    const viewUrl = 'https://api.bilibili.com/x/web-interface/view?' + (parsed.bvid
      ? 'bvid=' + encodeURIComponent(parsed.bvid) : 'aid=' + parsed.aid);
    const video = biliVideoMetadata(await json(session, viewUrl, 'include'), session.target.url);
    await verify(session, video);
    const playerUrl = 'https://api.bilibili.com/x/player/wbi/v2?aid=' + video.aid + '&cid=' + video.cid;
    const track = biliSubtitleTrack(await json(session, playerUrl, 'include', video), video);
    let result: ReturnType<typeof biliSubtitleBody> = { kind: 'unavailable', reason: 'no-subtitles' };
    if (track) result = biliSubtitleBody(await json(session, track.url, 'omit', video, { fullTranscript: true }), video);
    await verify(session, video);
    check(session);
    // Do not return CDN signed URLs, player payloads, cookies or request headers.
    return validateVideoResult({ version: 1, ...result, video, target: session.target,
      capturedAt: new Date().toISOString(),
      ...(result.kind === 'ready' ? { track: { id: track!.id, language: track!.language, label: track!.label, kind: track!.kind } } : {}) });
  }
  async function readExplicit(session: VideoReadingJob) {
    const parsed = parseVideoUrl(session.target.url)!;
    const viewUrl = 'https://api.bilibili.com/x/web-interface/view?' + (parsed.bvid
      ? 'bvid=' + encodeURIComponent(parsed.bvid) : 'aid=' + parsed.aid);
    const viewRaw = await json(session, viewUrl, 'include', undefined, { verifyPage: false });
    const viewData = biliApiData(viewRaw) as BiliViewData;
    if ((parsed.bvid && viewData.bvid !== parsed.bvid) || (parsed.aid && viewData.aid !== parsed.aid)
      || !/^BV[a-zA-Z0-9]{10}$/.test(viewData.bvid || '') || !Array.isArray(viewData.pages)
      || !Number.isSafeInteger(viewData.aid) || viewData.aid <= 0
      || typeof viewData.title !== 'string' || !viewData.title.trim()) {
      throw videoError('VIDEO_API_INVALID', 'B 站没有返回有效的视频信息，请稍后重试。');
    }
    const invalidParts = session.parts!.filter(part => viewData.pages.filter(page => page?.page === part).length !== 1);
    if (invalidParts.length) {
      return {
        version: 1,
        kind: 'invalid-parts',
        invalidParts,
        partCount: viewData.pages.length,
        video: { platform: 'bilibili', bvid: viewData.bvid, aid: viewData.aid, title: viewData.title.slice(0, 512) },
        target: session.target,
        capturedAt: new Date().toISOString(),
      };
    }
    const completeParts = viewData.pages.length <= 99999 && viewData.pages.every((page, index) =>
      page?.page === index + 1 && Number.isSafeInteger(page.cid) && page.cid > 0)
      && new Set(viewData.pages.map(page => page.cid)).size === viewData.pages.length;
    const perPartResults: ReadingResult[] = [];
    for (let index = 0; index < session.parts!.length; index++) {
      if (index > 0 && partDelayMs > 0) {
        let timer;
        try {
          await awaitWithAbort(new Promise<void>(resolve => { timer = setTimeout(resolve, partDelayMs); }), session.controller.signal);
        } finally {
          clearTimeout(timer);
        }
      }
      check(session);
      const part = session.parts![index]!;
      const partUrl = videoPageUrl({ bvid: viewData.bvid, part });
      const video = biliVideoMetadata(viewRaw, partUrl);
      const playerUrl = 'https://api.bilibili.com/x/player/wbi/v2?aid=' + video.aid + '&cid=' + video.cid;
      const track = biliSubtitleTrack(await json(session, playerUrl, 'include', video, { verifyPage: false }), video);
      let result: ReturnType<typeof biliSubtitleBody> = { kind: 'unavailable', reason: 'no-subtitles' };
      if (track) result = biliSubtitleBody(await json(session, track.url, 'omit', video, { fullTranscript: true, verifyPage: false }), video);
      check(session);
      const partTarget = part === parsed.part ? session.target : { tabId: session.target.tabId, url: partUrl };
      perPartResults.push(validateVideoResult({
        version: 1,
        ...result,
        video,
        target: { ...partTarget, documentId: partTarget.documentId || 'explicit:' + video.bvid + ':p' + video.part },
        capturedAt: new Date().toISOString(),
        ...(result.kind === 'ready' ? { track: { id: track!.id, language: track!.language, label: track!.label, kind: track!.kind } } : {}),
      }));
    }
    if (perPartResults.length === 1) return perPartResults[0]!;
    const episodes = perPartResults.filter(item => item.kind === 'ready');
    const missingEpisodes = perPartResults.filter(item => item.kind === 'unavailable').map(item => ({
      part: item.video.part,
      ...(item.video.partTitle ? { title: item.video.partTitle } : {}),
      reason: item.reason,
    }));
    const capturedAt = new Date().toISOString();
    // A bundle belongs to the submitted URL even when its first P has no subtitles.
    // Each available episode keeps its own verified player target for navigation.
    const bundleTarget = { ...session.target, documentId: session.target.documentId || 'explicit:' + viewData.bvid + ':p' + session.parts!.join('-') };
    if (!episodes.length) {
      return {
        version: 1,
        kind: 'multi-unavailable',
        target: bundleTarget,
        video: {
          platform: 'bilibili',
          bvid: viewData.bvid,
          aid: viewData.aid,
          title: viewData.title.slice(0, 512),
          part: session.parts![0],
          parts: session.parts,
          ...(completeParts ? { partCount: viewData.pages.length } : {}),
        },
        missingEpisodes,
        capturedAt,
      };
    }
    return validateVideoBundleResult({
      version: 1,
      kind: 'multi-ready',
      target: bundleTarget,
      video: {
        platform: 'bilibili',
        bvid: viewData.bvid,
        aid: viewData.aid,
        title: viewData.title.slice(0, 512),
        part: episodes[0]!.video.part,
        parts: session.parts,
        duration: episodes.reduce((total, item) => total + item.video.duration, 0),
        ...(completeParts ? { partCount: viewData.pages.length } : {}),
      },
      episodes,
      ...(missingEpisodes.length ? { missingEpisodes } : {}),
      capturedAt,
    });
  }
  const onConnect = (port: chrome.runtime.Port) => {
    if (port.name !== VIDEO_READING_PORT) return;
    if (disposed || !trusted(api, port.sender)) { port.disconnect(); return; }
    ports.add(port);
    let started = false, session: VideoReadingJob | null = null;
    const disconnect = () => {
      if (session) {
        session.controller.abort(new DOMException('视频笔记侧栏连接已关闭。', 'AbortError'));
        sessions.delete(session); clearTimeout(session.timer);
      }
      ports.delete(port);
      cleanups.delete(port);
      port.onMessage.removeListener(message); port.onDisconnect.removeListener(disconnect);
    };
    const message = (request: ReadRequest | null | undefined) => {
      if (started) return;
      started = true;
      let target: VideoReadingTarget, youtubeHost: VideoReadingTarget | undefined, explicit = false, parts: number[] | null = null;
      try {
        if (disposed || request?.type !== 'read' || !token(request.requestId) || !token(request.runId)
          || !token(request.conversationId) || !token(request.turnId) || sessions.size >= 4) {
          throw videoError('VIDEO_REQUEST_INVALID', '视频笔记任务身份无效或读取任务过多。');
        }
        target = videoTarget(request.target) as VideoReadingTarget;
        explicit = request.explicit === true;
        const parsed = parseVideoUrl(target.url)!;
        if (request.youtubeHost) {
          youtubeHost = videoTarget(request.youtubeHost);
          if (!explicit || parsed.platform !== 'youtube' || youtubeHost.tabId !== target.tabId
            || parseVideoUrl(youtubeHost.url)?.platform !== 'youtube') {
            throw videoError('VIDEO_REQUEST_INVALID', 'YouTube 来源页面无效。');
          }
        }
        if (parsed.platform === 'youtube') {
          if (request.parts !== undefined) throw videoError('VIDEO_REQUEST_INVALID', 'YouTube 仅支持单个视频。');
        } else if (request.parts !== undefined) {
          if (!explicit || !Array.isArray(request.parts) || request.parts.length < 1 || request.parts.length > 5) {
            throw videoError('VIDEO_REQUEST_INVALID', '指定的分 P 列表无效或超出单次读取上限。');
          }
          parts = request.parts.map(Number);
          if (parts.some(p => !Number.isSafeInteger(p) || p < 1 || p > 99999) || new Set(parts).size !== parts.length) {
            throw videoError('VIDEO_REQUEST_INVALID', '指定的分 P 编号无效。');
          }
        } else if (explicit) {
          parts = [parsed.part];
        }
      } catch (error) {
        try { port.postMessage({ requestId: request?.requestId, error: (error as { code: string }).code || 'VIDEO_REQUEST_INVALID', message: (error as Error).message }); } catch {}
        disconnect(); port.disconnect(); return;
      }
      const effectiveTimeoutMs = explicit && parts?.length! > 1 ? timeoutMs * Math.min(3, parts!.length) : timeoutMs;
      const remaining = Number.isFinite(request.deadlineAt) ? request.deadlineAt! - Date.now() : effectiveTimeoutMs;
      session = { target, youtubeHost, explicit, parts, controller: new AbortController(), requestId: request.requestId,
        deadlineAt: Date.now() + Math.min(effectiveTimeoutMs, remaining) };
      sessions.add(session);
      session.timer = setTimeout(() => session!.controller.abort(new DOMException('视频字幕读取超时，请重试。', 'TimeoutError')),
        Math.max(1, Math.min(effectiveTimeoutMs, remaining)));
      const parsed = parseVideoUrl(target.url)!;
      const operation = parsed.platform === 'youtube' ? readYouTube(session, parsed.videoId)
        : explicit ? readExplicit(session) : read(session);
      void awaitWithAbort(operation, session.controller.signal).then(result => {
        check(session!);
        port.postMessage({ requestId: request.requestId, result });
      }).catch(error => {
        if (ports.has(port)) {
          try { port.postMessage({ requestId: request.requestId,
            error: error.code || error.name || 'VIDEO_READING_FAILED', message: error.message || '视频字幕读取失败。',
            ...(error.code === 'PAGE_CHANGED' ? { reason: error.reason } : {}) }); } catch {}
        }
      }).finally(() => { disconnect(); try { port.disconnect(); } catch {} });
    };
    port.onMessage.addListener(message);
    port.onDisconnect.addListener(disconnect);
    cleanups.set(port, disconnect);
  };
  const navigation = (tabId: number, change: chrome.tabs.OnUpdatedInfo) => {
    if (!change.url && change.status !== 'loading') return;
    for (const session of sessions) if ((!session.explicit || session.youtubeHost) && session.target.tabId === tabId) {
      session.controller.abort(videoError('PAGE_CHANGED', '原视频页面已变化，请重新整理当前视频。',
        change.url ? 'url-changed' : 'document-changed'));
    }
  };
  const removed = (tabId: number) => navigation(tabId, { status: 'loading' });
  api.runtime.onConnect.addListener(onConnect);
  api.tabs.onUpdated?.addListener(navigation);
  api.tabs.onRemoved?.addListener(removed);
  return Object.freeze({ dispose() {
    if (disposed) return;
    disposed = true;
    api.runtime.onConnect.removeListener(onConnect);
    api.tabs.onUpdated?.removeListener(navigation); api.tabs.onRemoved?.removeListener(removed);
    for (const port of [...ports]) { cleanups.get(port)?.(); try { port.disconnect(); } catch {} }
    for (const session of sessions) { session.controller.abort(); clearTimeout(session.timer); }
    sessions.clear(); ports.clear();
  } });
}
