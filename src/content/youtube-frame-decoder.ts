import type { FrameScanBlock } from './video-frame-decoder.ts';
import type { YouTubeFrameMedia } from '../sidepanel/features/video-notes/video-scan-protocol.ts';
import { createFrameSampler } from './video-frame-decoder.ts';
import { FRAME_SCAN, FRAME_TIME_TOLERANCE_MS, YOUTUBE_PLAYER_WAIT_MS, isYouTubeFramePage } from '../sidepanel/features/video-notes/video-scan-protocol.ts';
import { videoError } from '../sidepanel/features/video-notes/video-request.ts';
import { awaitWithAbort } from '../utils/abortable.ts';

type Request = { media: YouTubeFrameMedia; durationMs: number; startMs: number; signal: AbortSignal };
type AdaptiveSampler = ReturnType<typeof createFrameSampler>;
const lost = () => videoError('VIDEO_SCAN_HOST_LOST', 'YouTube 取帧页已变化。');
const unavailable = () => videoError('VIDEO_MEDIA_INACCESSIBLE', '未能取得可核验的 YouTube 视频画面。');
export const YOUTUBE_COARSE_STEP_MS = 4 * FRAME_SCAN.stepMs;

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

async function createSeekReader(request: Request, still: boolean) {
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
  const seekFrame = async (atMs: number): Promise<VideoFrame | null> => {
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
    if (Math.abs(frame.timestamp / 1000 - atMs) > FRAME_TIME_TOLERANCE_MS
      || Math.abs(video.currentTime * 1000 - atMs) > FRAME_TIME_TOLERANCE_MS) {
      frame.close();
      return null;
    }
    return frame;
  };
  return { seekFrame, sample };
}

export async function captureYouTubeFrame(request: Request) {
  const { startMs } = request;
  const { seekFrame, sample } = await createSeekReader(request, true);
  const videoFrame = await seekFrame(startMs);
  if (!videoFrame) return { outcome: 'no-frame' as const, startMs };
  let frame;
  try { frame = await sample(videoFrame, startMs); }
  finally { videoFrame.close(); }
  if (frame.blackFrame) return { outcome: 'black-frame' as const, startMs, frameMs: frame.frameMs };
  if (!frame.dataUrl) return { outcome: 'no-frame' as const, startMs };
  return { outcome: 'captured' as const, startMs, frameMs: frame.frameMs, width: frame.width, height: frame.height, dataUrl: frame.dataUrl };
}

/** Adaptive coarse-to-fine YouTube scanner: probes every 4s and only refines
 * interior 1s timestamps when the frame actually changed across the window. */
export async function scanAdaptiveTimeline(
  { startMs, durationMs, signal }: Pick<Request, 'startMs' | 'durationMs' | 'signal'>,
  { seekFrame, sample }: { seekFrame: (atMs: number) => Promise<VideoFrame | null>; sample: AdaptiveSampler },
  onBlock: (block: FrameScanBlock) => Promise<void>,
) {
  let scannedMs = startMs;
  let hasAnchor = false;
  while (scannedMs < durationMs) {
    const end = Math.min(durationMs, scannedMs + YOUTUBE_COARSE_STEP_MS);
    const times: number[] = [];
    for (let atMs = Math.ceil(scannedMs / FRAME_SCAN.stepMs) * FRAME_SCAN.stepMs; atMs < end; atMs += FRAME_SCAN.stepMs) {
      times.push(atMs);
    }
    const samples: FrameScanBlock['samples'] = [];
    const evaluateAt = async (atMs: number, held?: VideoFrame | null) => {
      const frame = held !== undefined ? held : await seekFrame(atMs);
      if (!frame) {
        hasAnchor = false;
        samples.push({ atMs });
        return;
      }
      try {
        const result = await sample(frame, atMs);
        hasAnchor = Boolean(result.dataUrl || result.repeat);
        samples.push(result);
      } finally {
        if (held === undefined) frame.close();
      }
    };
    let pending = times;
    if (!hasAnchor && pending.length > 0) {
      signal.throwIfAborted();
      await evaluateAt(pending[0]!);
      pending = pending.slice(1);
    }
    if (!hasAnchor || pending.length <= 1) {
      for (const atMs of pending) {
        signal.throwIfAborted();
        await evaluateAt(atMs);
      }
    } else {
      const lastMs = pending[pending.length - 1]!;
      signal.throwIfAborted();
      const probe = await seekFrame(lastMs);
      try {
        if (probe && sample.peek(probe)) {
          for (const atMs of pending) samples.push({ atMs, repeat: true });
        } else {
          for (let index = 0; index < pending.length - 1; index++) {
            signal.throwIfAborted();
            await evaluateAt(pending[index]!);
          }
          signal.throwIfAborted();
          await evaluateAt(lastMs, probe);
        }
      } finally {
        probe?.close();
      }
    }
    signal.throwIfAborted();
    await onBlock({ scannedMs: end, samples });
    scannedMs = end;
  }
  return { status: 'complete' as const, scannedMs };
}

export async function scanYouTubeFrames(request: Request, onBlock: (block: FrameScanBlock) => Promise<void>) {
  const reader = await createSeekReader(request, false);
  return scanAdaptiveTimeline(request, reader, onBlock);
}
