import type { UnavailableVideo, VideoOwnerOptions, VideoPort, VideoPortConnector } from './video-request.ts';
import type { FrameSelection } from './frame-dedup.ts';
import type { ScanBlock, VideoStill, VideoStillInput } from './video-scan-protocol.ts';

export type VideoScanStatus = 'complete' | 'interrupted' | 'timeout' | 'limited';
export type VideoScanProgress = { scannedMs: number; durationMs: number; retained: number };
export type VideoScanResult = FrameSelection & { status: VideoScanStatus; scannedMs: number; quality?: number; resolution?: string };
type ErrorReply = { type: 'error'; requestId: string; code: string; message: string };
type ScanReply = ((ScanBlock & { type: 'block'; requestId: string; quality: number; resolution: string })
  | { type: 'done'; requestId: string; status: VideoScanStatus; scannedMs: number; quality?: never; resolution?: never }
  | ErrorReply) | null | undefined;
type FrameReply = ({ type: 'frame'; requestId: string; result: unknown } | ErrorReply) | null | undefined;
type ScanOptions = VideoOwnerOptions & { previous?: Partial<VideoScanResult> | null; onProgress?: (progress: VideoScanProgress) => void };

import { videoError } from './video-request.ts';
import { FRAME_SCAN, VIDEO_SCAN_PORT, stillTimeoutMs, validateScanBlock, captureVideoStillRequest,
  validateVideoStill } from './video-scan-protocol.ts';
import { createFrameSelection } from './frame-dedup.ts';

export function scanVideoPage(connect: VideoPortConnector<ScanReply> | undefined, offer: UnavailableVideo, { signal, deadlineAt, runId, conversationId, turnId, previous, onProgress }: ScanOptions = {}): Promise<VideoScanResult> {
  signal?.throwIfAborted();
  if (typeof connect !== 'function') throw videoError('VIDEO_SCAN_UNAVAILABLE', '画面扫描不可用，请重新打开扩展侧栏。');
  const requestId = 'scan-' + crypto.randomUUID();
  const durationMs = Math.round(offer.video.duration * 1000);
  const selection = createFrameSelection(durationMs, { previous });
  return new Promise((resolve, reject) => {
    let port: VideoPort<ScanReply> | undefined, timer: ReturnType<typeof setTimeout> | undefined, finished = false;
    let scannedMs = previous?.scannedMs || 0, quality = previous?.quality, resolution = previous?.resolution;
    const finish = <Value>(callback: (value: Value) => void, value: Value) => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      port?.onMessage.removeListener(message); port?.onDisconnect.removeListener(disconnected);
      try { port?.disconnect(); } catch {}
      callback(value);
    };
    const done = (status: VideoScanStatus) => finish(resolve, { status, ...selection.snapshot(), scannedMs, quality, resolution });
    const cancel = () => finish(reject, signal!.reason || new DOMException('画面扫描已停止。', 'AbortError'));
    const disconnected = () => done('interrupted');
    const message = (response: ScanReply) => {
      if (response?.requestId !== requestId || finished) return;
      try {
        signal?.throwIfAborted();
        if (response.type === 'error') { finish(reject, videoError(response.code, response.message)); return; }
        if (response.type === 'done' && ['complete', 'interrupted', 'timeout', 'limited'].includes(response.status)) {
          if (response.scannedMs !== scannedMs) throw videoError('VIDEO_SCAN_INVALID', '分片进度不一致，未使用未确认的帧。');
          done(response.status); return;
        }
        const block = response.type === 'block' && validateScanBlock(response, scannedMs, durationMs);
        if (!block || !Number.isInteger(response.quality) || (quality && quality !== response.quality)
          || !/^\d{2,4}×\d{2,4}$/.test(response.resolution!)) throw videoError('VIDEO_SCAN_INVALID', '画面扫描结果不有效，已停止。');
        for (const sample of block.samples) selection.add(sample);
        scannedMs = block.scannedMs; quality = response.quality; resolution = response.resolution;
        onProgress?.({ scannedMs, durationMs, retained: selection.snapshot().frames.length });
        signal?.throwIfAborted();
        port!.postMessage({ type: 'ack', requestId, scannedMs });
      } catch (error) { finish(reject, error); }
    };
    try {
      port = connect({ name: VIDEO_SCAN_PORT });
      port.onMessage.addListener(message); port.onDisconnect.addListener(disconnected);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) { cancel(); return; }
      timer = setTimeout(() => done('timeout'), Math.max(1, Math.min(FRAME_SCAN.scanMs + 1000, deadlineAt! - Date.now())));
      port.postMessage({ type: 'scan', requestId, deadlineAt, runId, conversationId, turnId, offer,
        resume: Boolean(previous), startMs: scannedMs, ...(quality ? { quality } : {}) });
    } catch (error) { finish(reject, error); }
  });
}

const disconnectedSessions = new WeakSet<AbortSignal>();
const stillSessions = new WeakMap<AbortSignal, { port: VideoPort<FrameReply>; release(): void }>();

export function releaseVideoStills(session: AbortSignal) {
  stillSessions.get(session)?.release();
}

export function captureVideoStill(connect: VideoPortConnector<FrameReply> | undefined, input: VideoStillInput, { signal, session }: Pick<VideoOwnerOptions, 'signal'> & { session?: AbortSignal } = {}): Promise<VideoStill> {
  signal?.throwIfAborted();
  const request = captureVideoStillRequest(input);
  const lifetime = request.video.platform === 'youtube' ? session : undefined;
  lifetime?.throwIfAborted();
  if (lifetime && disconnectedSessions.has(lifetime)) throw videoError('VIDEO_SCAN_HOST_LOST', '本次 YouTube 取帧已中断。');
  const requestId = 'still-' + crypto.randomUUID();
  const timeoutMs = stillTimeoutMs(request.video.platform);
  const deadlineAt = Date.now() + timeoutMs;
  if (typeof connect !== 'function') throw videoError('VIDEO_SCAN_UNAVAILABLE', '画面解码不可用，请重新打开扩展侧栏。');
  return new Promise((resolve, reject) => {
    let port: VideoPort<FrameReply> | undefined, timer: ReturnType<typeof setTimeout> | undefined, finished = false;
    const finish = <Value>(callback: (value: Value) => void, value: Value, keep = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      port?.onMessage.removeListener(message);
      port?.onDisconnect.removeListener(disconnected);
      if (!keep || !lifetime) {
        if (lifetime) releaseVideoStills(lifetime);
        else try { port?.disconnect(); } catch {}
      }
      callback(value);
    };
    const cancel = () => finish(reject, signal!.reason || new DOMException('视频截帧已停止。', 'AbortError'));
    const disconnected = () => finish(reject, videoError('VIDEO_SCAN_HOST_LOST', '原视频页面已关闭或解码连接已中断。'));
    const message = (response: FrameReply) => {
      if (response?.requestId !== requestId || finished) return;
      if (response.type === 'error') { finish(reject, videoError(response.code, response.message)); return; }
      const result = response.type === 'frame' && validateVideoStill(response.result, request.startMs);
      if (result) finish(resolve, result, true);
      else finish(reject, videoError('VIDEO_SCAN_INVALID', '无法确认返回的画面时间。'));
    };
    try {
      const existing = lifetime && stillSessions.get(lifetime);
      port = existing?.port ?? connect({ name: VIDEO_SCAN_PORT });
      if (lifetime && !existing) {
        const connection = port;
        const lost = () => { disconnectedSessions.add(lifetime); release(); };
        const release = () => {
          stillSessions.delete(lifetime);
          lifetime.removeEventListener('abort', release);
          connection.onDisconnect.removeListener(lost);
          try { connection.disconnect(); } catch {}
        };
        stillSessions.set(lifetime, { port, release });
        lifetime.addEventListener('abort', release, { once: true });
        connection.onDisconnect.addListener(lost);
      }
      port.onMessage.addListener(message);
      port.onDisconnect.addListener(disconnected);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) { cancel(); return; }
      timer = setTimeout(() => finish(reject, videoError('VIDEO_STILL_TIMEOUT', '等待视频画面超时。')), timeoutMs + 500);
      port.postMessage({ ...request, type: 'still', keepAlive: Boolean(lifetime), requestId, deadlineAt });
    } catch (error) { finish(reject, error); }
  });
}
