import type { YouTubeFrameMedia } from '../sidepanel/features/video-notes/video-scan-protocol.ts';
import type { BoundVideoTarget } from '../sidepanel/features/video-notes/video-request.ts';
import { openYouTubeFrameHost, verifyYouTubeSource } from './youtube-frame-host.ts';
import type { PageTarget } from '../types/domain.ts';

type ScanApi = Pick<typeof chrome, 'runtime' | 'tabs' | 'scripting'>;
type ScanTarget = PageTarget & { tabId: number; url: string };
type ScanHost = ScanTarget & { documentId: string };
interface ScanJob { controller: AbortController; signal: AbortSignal; host: ScanHost | null; sourceTab?: number }
interface ScanServiceOptions { chrome?: ScanApi; fetch?: typeof fetch; decoderFile?: string; scanMs?: number; blockMs?: number; ioMs?: number }
type VideoDetails = ReturnType<typeof biliVideoMetadata>;
type VideoMedia = ReturnType<typeof selectBilibiliDash>;
type ScanOffer = { target: ScanTarget; video: VideoDetails; kind?: string; reason?: string };
type ScanError = { code?: string; message?: string };
type ScanRequest = { keepAlive?: boolean; messageId?: string; type?: string; requestId?: string; runId?: string; conversationId?: string; turnId?: string; deadlineAt?: number; offer?: unknown; startMs?: number; scannedMs?: number; quality?: number; resume?: boolean };
type DecoderMessage = { width?: number; height?: number; type?: string; requestId?: string; code?: string; scannedMs?: number; status?: string; result?: unknown };
interface BiliProtection { data: { rights?: { pay?: unknown; is_stein_gate?: unknown }; is_chargeable_season?: unknown; is_upower_exclusive?: unknown } }

import { awaitWithAbort, awaitWithTimeout } from '../utils/abortable.ts';
import { assertPageTarget } from '../utils/page-target.ts';
import { biliVideoMetadata } from '../sidepanel/features/video-notes/bilibili-adapter.ts';
import { validateVideoResult, videoError } from '../sidepanel/features/video-notes/video-request.ts';
import { FRAME_SCAN, VIDEO_SCAN_PORT, VIDEO_DECODER_PORT, bilibiliHostOrigin, canScanFrames,
  isScanCursor, isScanToken, selectBilibiliDash, validateScanBlock, captureVideoStillRequest, validateVideoStill,
  stillTimeoutMs, YOUTUBE_PLAYER_WAIT_MS } from '../sidepanel/features/video-notes/video-scan-protocol.ts';

const hostLost = () => videoError('VIDEO_SCAN_HOST_LOST', '视频页面已离开，画面扫描已停止。');
const invalid = () => videoError('VIDEO_SCAN_INVALID', '画面扫描任务或返回数据不有效，已停止。');

function isSidepanel(api: ScanApi, sender: chrome.runtime.MessageSender | undefined): boolean {
  if (sender?.id !== api.runtime.id || sender.tab) return false;
  try {
    const url = new URL(sender!.url!), panel = new URL(api.runtime.getURL('src/sidepanel/index.html'));
    return url.protocol === panel.protocol && url.host === panel.host && url.pathname === panel.pathname;
  } catch { return false; }
}

async function fetchMetadata(fetcher: typeof fetch, url: string, signal: AbortSignal): Promise<unknown> {
  signal = AbortSignal.any([signal, AbortSignal.timeout(FRAME_SCAN.blockMs)]);
  let response;
  try { response = await awaitWithAbort(fetcher(url, { signal, credentials: 'include', redirect: 'error',
    headers: { Accept: 'application/json' } }), signal); }
  catch { signal.throwIfAborted(); throw videoError('VIDEO_SCAN_NETWORK', '无法连接 B 站视频接口，请检查网络后重试。'); }
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw videoError('VIDEO_SCAN_NETWORK', 'B 站视频接口未返回可用数据，请检查原视频和访问权限。');
  }
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let size = 0, text = '';
  try {
    while (true) {
      const { value, done } = await awaitWithAbort(reader.read(), signal);
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > 2 * 1024 * 1024) throw invalid();
      text += decoder.decode(value, { stream: true });
    }
    try { return JSON.parse(text + decoder.decode()); } catch { throw invalid(); }
  } finally { void reader.cancel().catch(() => {}); }
}

export function createVideoScanService({ chrome: api = globalThis.chrome, fetch: fetcher = globalThis.fetch, decoderFile,
  scanMs = FRAME_SCAN.scanMs, blockMs = FRAME_SCAN.blockMs, ioMs = 5000 }: ScanServiceOptions = {}) {
  const jobs = new Set<ScanJob>(), leases = new Set<number>(), ports = new Map<chrome.runtime.Port, () => void>();
  let disposed = false;

  async function readHost(job: ScanJob, tabId: number, documentId?: string): Promise<ScanHost> {
    const target = { tabId, ...(documentId ? { documentIds: [documentId] } : { frameIds: [0] }) };
    const frames = await awaitWithTimeout(api.scripting.executeScript({ target, world: 'ISOLATED', injectImmediately: true,
      func: () => location.href }), { signal: job.signal, timeoutMs: ioMs });
    job.signal.throwIfAborted();
    const frame = frames?.find(entry => entry.frameId === 0);
    if (!frame?.documentId || !bilibiliHostOrigin(frame.result)) throw hostLost();
    return { tabId, documentId: frame.documentId, url: frame.result! };
  }

  async function attachHost(job: ScanJob, original: ScanTarget, resume: boolean, still: boolean): Promise<void> {
    let host: ScanHost | null | undefined;
    if (!resume) {
      try { host = await readHost(job, original.tabId, original.documentId); }
      catch { job.signal.throwIfAborted(); throw hostLost(); }
      if (still) {
        if (host.documentId !== original.documentId || bilibiliHostOrigin(host.url) !== bilibiliHostOrigin(original.url)) throw hostLost();
      } else assertPageTarget(original, host);
      if (leases.has(host.tabId)) throw videoError('VIDEO_SCAN_TAB_BUSY', '这个标签页已有画面扫描正在运行。');
    } else {
      const tabs = await awaitWithTimeout(api.tabs.query({ url: ['https://www.bilibili.com/*', 'https://bilibili.com/*', 'https://m.bilibili.com/*'] }),
        { signal: job.signal, timeoutMs: ioMs });
      job.signal.throwIfAborted();
      for (const tab of tabs.filter(item => Number.isInteger(item.id) && !leases.has(item.id!)).slice(0, 4)) {
        try { host = await readHost(job, tab.id!); }
        catch { job.signal.throwIfAborted(); }
        if (host && !leases.has(host.tabId)) break;
        host = null;
      }
      if (!host) {
        const tab = await awaitWithTimeout(api.tabs.create({ url: 'https://www.bilibili.com/', active: false }),
          { signal: job.signal, timeoutMs: ioMs });
        job.signal.throwIfAborted();
        const expires = Date.now() + ioMs;
        do {
          try { host = await readHost(job, tab.id!); break; }
          catch { job.signal.throwIfAborted(); }
          await new Promise(resolve => setTimeout(resolve, 250));
          job.signal.throwIfAborted();
        } while (Date.now() < expires);
      }
      if (!host || leases.has(host.tabId)) throw hostLost();
    }
    job.signal.throwIfAborted();
    job.host = host;
    leases.add(host.tabId);
  }

  async function start(job: ScanJob, offer: ScanOffer, quality: number | undefined, resume: boolean, connect: (media: VideoMedia) => void, still: boolean): Promise<void> {
    await attachHost(job, offer.target, resume, still);
    const { video } = offer;
    const view = await fetchMetadata(fetcher, `https://api.bilibili.com/x/web-interface/view?bvid=${video.bvid}`, job.signal) as BiliProtection;
    job.signal.throwIfAborted();
    const actual = biliVideoMetadata(view, offer.target.url);
    if (actual.aid !== video.aid || actual.cid !== video.cid || actual.duration !== video.duration) {
      throw videoError('PAGE_CHANGED', '原视频或分 P 的信息已变化，请重新读取字幕。');
    }
    if (view.data.rights?.pay || view.data.is_chargeable_season || view.data.is_upower_exclusive || view.data.rights?.is_stein_gate) {
      throw videoError('VIDEO_SCAN_ACCESS_DENIED', '画面识别不处理付费、互动或受保护视频。');
    }
    const play = `https://api.bilibili.com/x/player/playurl?avid=${video.aid}&bvid=${video.bvid}&cid=${video.cid}&fnval=16&qn=64&fourk=0`;
    const media = selectBilibiliDash(await fetchMetadata(fetcher, play, job.signal), video, quality);
    job.signal.throwIfAborted();
    try {
      const host = await readHost(job, job.host!.tabId, job.host!.documentId);
      if (bilibiliHostOrigin(host.url) !== bilibiliHostOrigin(job.host!.url)) throw hostLost();
      await install(job);
    } catch { job.signal.throwIfAborted(); throw hostLost(); }
    job.signal.throwIfAborted();
    connect(media);
  }

  async function install(job: ScanJob) {
    const host = job.host;
    if (!host) throw hostLost();
    const anchor = { tabId: host.tabId, documentIds: [host.documentId] };
    const injection = await awaitWithTimeout(api.scripting.executeScript({ target: anchor, world: 'ISOLATED',
      files: [decoderFile!], injectImmediately: true }), { signal: job.signal, timeoutMs: ioMs });
    job.signal.throwIfAborted();
    if (!injection?.some(frame => frame.frameId === 0 && frame.documentId === host.documentId)) throw hostLost();
  }

  const accept = (port: chrome.runtime.Port) => {
    if (port.name !== VIDEO_SCAN_PORT) return;
    if (disposed || !isSidepanel(api, port.sender)) { port.disconnect(); return; }
    let job: ScanJob | undefined, decoder: chrome.runtime.Port | undefined, requestId: string | undefined, timer: ReturnType<typeof setTimeout> | undefined, blockTimer: ReturnType<typeof setTimeout> | undefined, scannedMs = 0, pending: number | undefined, quality: number | undefined, resolution: string | undefined, finished = false, still = false;
    let sessionKey: string | undefined, idle = false;
    const post = (value: Record<string, unknown>) => port.postMessage({ requestId, ...value });
    const close = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer); clearTimeout(blockTimer);
      ports.delete(port);
      port.onMessage.removeListener(message); port.onDisconnect.removeListener(close);
      if (job) {
        job.controller.abort(); jobs.delete(job);
        if (job.sourceTab !== undefined) leases.delete(job.sourceTab);
        else if (job.host) leases.delete(job.host.tabId);
      }
      try { decoder?.disconnect(); } catch {}
      try { port.disconnect(); } catch {}
    };
    const finish = (result: Record<string, unknown>) => { if (!finished) { try { post(result); } catch {} finally { close(); } } };
    const done = (status: string) => finish({ type: 'done', status, scannedMs: pending ?? scannedMs, quality, resolution });
    const error = (failure: ScanError) => {
      if (!still && failure.code === 'VIDEO_SCAN_HOST_LOST' && job) done('interrupted');
      else finish({ type: 'error', code: failure.code || 'VIDEO_SCAN_FAILED', message: failure.code
        ? failure.message : '未能准备画面扫描，请检查原视频页面或稍后重试。' });
    };
    const armBlock = (extraMs = 0) => { clearTimeout(blockTimer); blockTimer = setTimeout(() => done('timeout'), blockMs + extraMs); };
    const connect = (media: VideoMedia | YouTubeFrameMedia, durationMs: number) => {
      const youtube = 'platform' in media;
      quality = media.quality;
      resolution = youtube ? undefined : `${media.width}×${media.height}`;
      const channel = decoder = api.tabs.connect(job!.host!.tabId, { name: VIDEO_DECODER_PORT, documentId: job!.host!.documentId });
      decoder.onDisconnect.addListener(() => { if (!finished && decoder === channel) error(hostLost()); });
      decoder.onMessage.addListener((value: DecoderMessage) => {
        if (finished || decoder !== channel || value?.requestId !== requestId) return;
        if (!still && value.type === 'done' && pending === undefined && value.scannedMs === scannedMs && ['complete', 'limited'].includes(value.status!)) {
          done(value.status!); return;
        }
        if (value.type === 'error') {
          if (youtube) {
            if (!still && scannedMs > 0) { done('interrupted'); return; }
            error(value.code === 'VIDEO_SCAN_HOST_LOST' ? hostLost() : videoError('VIDEO_MEDIA_INACCESSIBLE',
              'YouTube 未能提供可核验的画面，请检查视频能否正常播放。广告、受保护内容或加载超时可能影响取帧。'));
            return;
          }
          const mediaDenied = value.code === 'VIDEO_MEDIA_INACCESSIBLE';
          error(videoError(mediaDenied ? value.code! : 'VIDEO_DECODE_UNSUPPORTED', mediaDenied
            ? 'B 站视频分片无法读取（可能受跨域、地区或访问限制）。'
            : '无法解码这个视频流；加密流或不兼容的编码/分片格式不受支持。'));
          return;
        }
        if (still) {
          const result = value.type === 'frame' && validateVideoStill(value.result, scannedMs);
          if (!result) error(invalid());
          else if (sessionKey) {
            clearTimeout(timer);
            decoder = undefined;
            channel.disconnect();
            idle = true;
            timer = setTimeout(close, 60000);
            try { post({ type: 'frame', result }); } catch { close(); }
          } else finish({ type: 'frame', result });
          return;
        }
        const block = value.type === 'block' && pending === undefined && validateScanBlock(value, scannedMs, durationMs);
        if (!block) { error(invalid()); return; }
        if (youtube && !resolution) {
          if (![value.width, value.height].every(n => Number.isInteger(n) && n! >= 10 && n! <= 9999)) { error(invalid()); return; }
          resolution = `${value.width}×${value.height}`;
        }
        pending = block.scannedMs;
        armBlock();
        try { post({ type: 'block', quality, resolution, ...block }); } catch { close(); }
      });
      if (!still) armBlock(youtube ? YOUTUBE_PLAYER_WAIT_MS : 0);
      decoder.postMessage({ type: still ? 'still' : 'scan', requestId, media, durationMs, startMs: scannedMs });
    };
    async function startYouTube(current: ScanJob, target: BoundVideoTarget, videoId: string, durationMs: number, resume: boolean) {
      const { signal } = current;
      if (target.documentId.startsWith('explicit:')) throw invalid();
      if (!resume) {
        try { await verifyYouTubeSource(api, target, signal, ioMs); }
        catch (failure) {
          signal.throwIfAborted();
          if ((failure as ScanError).code === 'PAGE_CHANGED') throw failure;
          throw videoError('VIDEO_PAGE_REQUIRED', '无法核对原 YouTube 视频页，请确认页面仍可读取。');
        }
      }
      signal.throwIfAborted();
      if (!current.host) {
        if (leases.has(target.tabId)) throw videoError('VIDEO_SCAN_TAB_BUSY', '这个标签页已有画面扫描正在运行。');
        leases.add(target.tabId);
        current.sourceTab = target.tabId;
        current.host = await openYouTubeFrameHost(api, videoId, signal, ioMs, () => error(hostLost()));
        signal.throwIfAborted();
        await install(current);
        signal.throwIfAborted();
      }
      connect({ platform: 'youtube', videoId, url: current.host.url, quality: 1 }, durationMs);
    }

    const message = (input: ScanRequest | null | undefined) => {
      if (job && !idle) {
        if (still || input?.type !== 'ack' || input.requestId !== requestId || pending === undefined || input.scannedMs !== pending) return;
        scannedMs = pending; pending = undefined; armBlock();
        try { decoder!.postMessage(input); } catch { done('interrupted'); }
        return;
      }
      try {
        requestId = input?.requestId;
        if (!['scan', 'still'].includes(input?.type!) || ![requestId, input!.runId, input!.conversationId, input!.turnId].every(isScanToken)
          || !Number.isFinite(input!.deadlineAt) || disposed || !decoderFile) throw invalid();
        if (!job && jobs.size >= 2) throw videoError('VIDEO_SCAN_BUSY', '已有两项画面扫描在运行，请稍后重试。');
        still = input!.type === 'still';
        const offer = still ? captureVideoStillRequest(input) : validateVideoResult(input!.offer);
        const key = still && input!.keepAlive && offer.video.platform === 'youtube'
          ? JSON.stringify([input!.runId, input!.conversationId, input!.turnId, input!.messageId, offer.target, offer.video]) : undefined;
        if (job && (!key || key !== sessionKey)) throw invalid();
        sessionKey = key;
        idle = false;
        clearTimeout(timer);
        const durationMs = Math.round(offer.video.duration * 1000);
        if (!still && (typeof input!.resume !== 'boolean' || !('kind' in offer) || offer.kind !== 'unavailable' || !canScanFrames(offer.reason) || !isScanCursor(input!.startMs, durationMs)
          || (!input!.resume && (input!.startMs !== 0 || input!.quality !== undefined))
          || (input!.quality !== undefined && (!Number.isInteger(input!.quality) || input!.quality < 1 || input!.quality > 256)))) throw invalid();
        if (!still && durationMs > FRAME_SCAN.maxDurationMs) throw videoError('VIDEO_SCAN_DURATION', '画面扫描只支持不超过 2 小时的单个视频分集。');
        scannedMs = input!.startMs!;
        if (!job) {
          const controller = new AbortController();
          job = { controller, signal: controller.signal, host: null };
          jobs.add(job);
        }
        const timeout = () => {
          if (still) error(videoError('VIDEO_STILL_TIMEOUT', '等待视频画面超时。'));
          else done('timeout');
        };
        const remaining = Math.min(still ? stillTimeoutMs(offer.video.platform) : scanMs, input!.deadlineAt! - Date.now());
        if (remaining <= 0) { timeout(); return; }
        timer = setTimeout(timeout, remaining);
        if (offer.video.platform === 'youtube') {
          void startYouTube(job, offer.target, offer.video.videoId, durationMs, !still && input!.resume!).catch(error);
          return;
        }
        void start(job, offer as ScanOffer, still ? undefined : input!.quality, !still && input!.resume!,
          media => connect(media, durationMs), still).catch(error);
      } catch (failure) { error(failure as ScanError); }
    };
    port.onMessage.addListener(message); port.onDisconnect.addListener(close);
    ports.set(port, close);
  };

  api.runtime.onConnect.addListener(accept);
  return Object.freeze({ dispose() {
    disposed = true;
    api.runtime.onConnect.removeListener(accept);
    for (const close of ports.values()) close();
  } });
}
