import type { FrameScanBlock } from './video-frame-decoder.ts';
import type { YouTubeFrameMedia } from '../sidepanel/features/video-notes/video-scan-protocol.ts';
import { createFrameSampler } from './video-frame-decoder.ts';
import { FRAME_SCAN, FRAME_TIME_TOLERANCE_MS, YOUTUBE_PLAYER_WAIT_MS, isYouTubeFramePage } from '../sidepanel/features/video-notes/video-scan-protocol.ts';
import { videoError } from '../sidepanel/features/video-notes/video-request.ts';
import { awaitWithAbort } from '../utils/abortable.ts';

type Request = { media: YouTubeFrameMedia; durationMs: number; startMs: number; signal: AbortSignal };
const lost = () => videoError('VIDEO_SCAN_HOST_LOST', 'YouTube 取帧页已变化。');
const unavailable = () => videoError('VIDEO_MEDIA_INACCESSIBLE', '未能取得可核验的 YouTube 视频画面。');

function inspect({ media, durationMs, signal }: Request) {
  signal.throwIfAborted();
  if (!isYouTubeFramePage(media.url, media.videoId) || location.href !== media.url) throw lost();
  const player = document.querySelector('#movie_player');
  if (!player || player.matches('.ad-showing, .ad-interrupting')) return;
  const id = player.closest('ytd-watch-flexy[video-id]')?.getAttribute('video-id')
    || document.querySelector('meta[itemprop="videoId"]')?.getAttribute('content');
  if (!id) return;
  if (id !== media.videoId) throw lost();
  const video = player.querySelector<HTMLVideoElement>('video.html5-main-video');
  if (!video || video.readyState < 2 || !video.videoWidth || !Number.isFinite(video.duration)
    || Math.abs(video.duration * 1000 - durationMs) > 2000) return;
  if (video.mediaKeys || video.error) throw unavailable();
  return video;
}

async function sampler(request: Request, still: boolean) {
  const { media, signal, durationMs } = request;
  const deadline = Date.now() + YOUTUBE_PLAYER_WAIT_MS;
  let started: string | undefined;
  let video = inspect(request);
  while (!video) {
    if (Date.now() >= deadline) throw unavailable();
    // Background autoplay may be paused. Only start the muted temporary player.
    // No seeking, sampling or changing playback rate until the main video is verified.
    const pending = document.querySelector<HTMLVideoElement>('#movie_player video.html5-main-video');
    if (pending?.paused && pending.currentSrc && pending.currentSrc !== started && !pending.mediaKeys) {
      started = pending.currentSrc;
      pending.muted = true;
      void awaitWithAbort(pending.play(), AbortSignal.any([signal, AbortSignal.timeout(5000)])).catch(() => {});
    }
    await awaitWithAbort(new Promise(resolve => setTimeout(resolve, 200)), signal);
    video = inspect(request);
  }
  media.width = video.videoWidth;
  media.height = video.videoHeight;
  const sample = createFrameSampler(durationMs, { still });
  const source = video.currentSrc;
  return async (atMs: number) => {
    if (inspect(request) !== video || video.currentSrc !== source) throw lost();
    video.pause();
    const listeners = new AbortController();
    const waiting = AbortSignal.any([signal, AbortSignal.timeout(9000)]);
    const ready = new Promise<void>((resolve, reject) => {
      video.addEventListener('seeked', () => resolve(), { once: true, signal: listeners.signal });
      video.addEventListener('error', () => reject(unavailable()), { once: true, signal: listeners.signal });
      video.currentTime = atMs / 1000;
    });
    try { await awaitWithAbort(ready, waiting); }
    finally { listeners.abort(); }
    if (inspect(request) !== video || video.currentSrc !== source || video.seeking) throw lost();
    const frame = new VideoFrame(video);
    try {
      if (Math.abs(frame.timestamp / 1000 - atMs) > FRAME_TIME_TOLERANCE_MS
        || Math.abs(video.currentTime * 1000 - atMs) > FRAME_TIME_TOLERANCE_MS) return { atMs };
      return sample(frame, atMs);
    } finally { frame.close(); }
  };
}

export async function captureYouTubeFrame(request: Request) {
  const { startMs } = request;
  const read = await sampler(request, true);
  const frame = await read(startMs);
  if (frame.blackFrame) return { outcome: 'black-frame' as const, startMs, frameMs: frame.frameMs };
  if (!frame.dataUrl) return { outcome: 'no-frame' as const, startMs };
  return { outcome: 'captured' as const, startMs, frameMs: frame.frameMs, width: frame.width, height: frame.height, dataUrl: frame.dataUrl };
}

export async function scanYouTubeFrames(request: Request, onBlock: (block: FrameScanBlock) => Promise<void>) {
  const { durationMs, signal } = request;
  const read = await sampler(request, false);
  let scannedMs = request.startMs;
  while (scannedMs < durationMs) {
    const samples = [];
    const end = Math.min(durationMs, scannedMs + 4 * FRAME_SCAN.stepMs);
    for (let atMs = Math.ceil(scannedMs / FRAME_SCAN.stepMs) * FRAME_SCAN.stepMs; atMs < end; atMs += FRAME_SCAN.stepMs) {
      samples.push(await read(atMs));
    }
    signal.throwIfAborted();
    await onBlock({ scannedMs: end, samples });
    scannedMs = end;
  }
  return { status: 'complete' as const, scannedMs };
}
