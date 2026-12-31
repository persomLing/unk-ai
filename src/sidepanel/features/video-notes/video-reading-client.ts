import type { VideoOwnerOptions, VideoPort, VideoPortConnector, VideoReadingResult, VideoReply, VideoTarget } from './video-request.ts';

type Response = VideoReply<VideoReadingResult> | null | undefined;
type ReadingOptions = VideoOwnerOptions & { explicit?: boolean; youtubeHost?: VideoTarget; parts?: number[] | null };

import { VIDEO_READING_PORT, VIDEO_LIMITS, videoError, videoTarget } from './video-request.ts';

/** The port is the cancellation lease; closing the sidepanel also disconnects it. */
export function readVideoTranscript(connect: VideoPortConnector<Response> | undefined, target: Parameters<typeof videoTarget>[0], { signal, deadlineAt, runId, conversationId, turnId, explicit = false, youtubeHost, parts = null }: ReadingOptions = {}): Promise<VideoReadingResult | undefined> {
  signal?.throwIfAborted();
  if (typeof connect !== 'function') throw videoError('VIDEO_READER_UNAVAILABLE', '视频字幕读取不可用，请重新打开扩展侧栏。');
  const requestId = 'video-' + crypto.randomUUID();
  const fixedTarget = videoTarget(target);
  const timeoutCap = explicit && Array.isArray(parts) && parts.length > 1
    ? VIDEO_LIMITS.timeoutMs * Math.min(3, parts.length) + 1000
    : VIDEO_LIMITS.timeoutMs + 1000;
  return new Promise((resolve, reject) => {
    let port: VideoPort<Response> | undefined, timer: ReturnType<typeof setTimeout> | undefined, finished = false;
    const finish = <Value>(callback: (value: Value) => void, value: Value) => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      port?.onMessage.removeListener(message); port?.onDisconnect.removeListener(disconnected);
      try { port?.disconnect(); } catch {}
      callback(value);
    };
    const cancel = () => finish(reject, signal!.reason || new DOMException('视频字幕读取已停止。', 'AbortError'));
    const disconnected = () => finish(reject, videoError('VIDEO_CONNECTION_CLOSED', '字幕读取连接已中断，请重试。'));
    const message = (response: Response) => {
      if (response?.requestId !== requestId) return;
      if (response.error) finish(reject, videoError(response.error, response.message || '字幕读取失败。', response.reason));
      else finish(resolve, response.result);
    };
    try {
      port = connect({ name: VIDEO_READING_PORT });
      port.onMessage.addListener(message); port.onDisconnect.addListener(disconnected);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) { cancel(); return; }
      timer = setTimeout(() => finish(reject, new DOMException('视频字幕读取超时，请重试。', 'TimeoutError')),
        Math.max(1, Math.min(timeoutCap, (deadlineAt || Infinity) - Date.now())));
      port.postMessage({
        type: 'read',
        requestId,
        runId,
        conversationId,
        turnId,
        target: fixedTarget,
        deadlineAt,
        ...(explicit ? { explicit: true } : {}),
        ...(youtubeHost ? { youtubeHost } : {}),
        ...(Array.isArray(parts) && parts.length ? { parts } : {}),
      });
    } catch (error) { finish(reject, error); }
  });
}
