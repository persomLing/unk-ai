import type { PageTarget } from '../../../types/domain.ts';
import type { VideoIdentity, VideoTarget } from './video-request.ts';

export type VideoNavAction = 'seek' | 'open' | 'capture';
export type VideoNavigationInput = {
  version: 1;
  target?: PageTarget;
  video: VideoIdentity;
  action?: VideoNavAction;
  startMs?: number;
  conversationId?: string;
  messageId?: string;
  turnId?: string;
};
export type VideoNavigation = VideoNavigationInput & { target: VideoTarget; action: VideoNavAction;
  conversationId: string; messageId: string; turnId: string };
export type VideoNavigationResult = { tabId: number; outcome: 'focused' | 'opened' | 'seeked'; startMs?: number };
export type VideoCaptureResult = { outcome: 'captured'; tabId: number; startMs: number; restored: true; blackFrame: boolean;
  currentTime: number; width: number; height: number; dataUrl: string };

import { parseVideoUrl, videoTarget, videoError } from './video-request.ts';

export const VIDEO_NAVIGATION_PORT = 'unk-ai-video-navigation';
export const VIDEO_NAVIGATION_TIMEOUT_MS = 6000;
export const VIDEO_CAPTURE_TIMEOUT_MS = 9000;
export const videoNavigationToken = (value: unknown): value is string => typeof value === 'string' && /^[\w:-]{1,160}$/.test(value);

type CapturePayload = Partial<Omit<VideoCaptureResult, 'outcome' | 'restored'>> & { outcome?: string; restored?: boolean };
export function validVideoCapture(result: CapturePayload | null | undefined, request: VideoNavigation): result is VideoCaptureResult {
  if (result?.outcome !== 'captured' || result.tabId !== request.target.tabId || result.startMs !== request.startMs
    || result.restored !== true || typeof result.blackFrame !== 'boolean'
    || !Number.isFinite(result.currentTime) || Math.abs(result.currentTime! - request.startMs! / 1000) > 1
    || !Number.isSafeInteger(result.width) || !Number.isSafeInteger(result.height)
    || result.width! < 1 || result.height! < 1 || Math.max(result.width!, result.height!) > 1280
    || typeof result.dataUrl !== 'string' || !/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(result.dataUrl)) return false;
  const encoded = result.dataUrl.slice(result.dataUrl.indexOf(',') + 1);
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  return Math.floor(encoded.length * 3 / 4) - padding <= 8 * 1024 * 1024;
}

export function matchesVideoPage(url: unknown, video: Pick<VideoIdentity, 'part' | 'bvid' | 'aid'>) {
  const parsed = parseVideoUrl(url);
  return Boolean(parsed && parsed.part === video.part
    && (parsed.bvid ? parsed.bvid === video.bvid : parsed.aid === video.aid));
}

/** Each click creates a fresh execution target. Historical document IDs are
 * source metadata, not a permanent lease on a document that may have reloaded.
 * Seeking and opening the title have separate, explicit execution scopes. */
export function captureVideoNavigation(value: unknown): VideoNavigation {
  const target = videoTarget((value as VideoNavigationInput | undefined)?.target);
  const video = (value as VideoNavigationInput).video, parsed = parseVideoUrl(target.url)!;
  const action = (value as VideoNavigationInput).action || 'seek';
  if ((value as VideoNavigationInput).version !== 1 || !['seek', 'open', 'capture'].includes(action) || !video || !/^BV[a-zA-Z0-9]{10}$/.test(video.bvid || '')
    || video.platform !== 'bilibili' || !Number.isSafeInteger(video.aid) || video.aid <= 0
    || !Number.isSafeInteger(video.cid) || video.cid <= 0 || video.part !== parsed.part
    || (parsed.bvid && parsed.bvid !== video.bvid) || (parsed.aid && parsed.aid !== video.aid)
    || !Number.isFinite(video.duration) || video.duration <= 0 || !Number.isSafeInteger(Math.round(video.duration * 1000))
    || (action !== 'open' && (!Number.isSafeInteger((value as VideoNavigationInput).startMs) || (value as VideoNavigationInput).startMs! < 0 || (value as VideoNavigationInput).startMs! >= video.duration * 1000))
    || (action === 'open' && (value as VideoNavigationInput).startMs !== undefined)
    || !videoNavigationToken((value as VideoNavigationInput).conversationId) || !videoNavigationToken((value as VideoNavigationInput).messageId)
    || !videoNavigationToken((value as VideoNavigationInput).turnId)) {
    throw videoError('VIDEO_NAVIGATION_INVALID', '视频时间引用无效，请重新打开这条笔记。');
  }
  return { version: 1, action, target,
    video: { platform: 'bilibili', bvid: video.bvid, aid: video.aid, cid: video.cid,
      part: video.part, duration: video.duration }, ...(action !== 'open' ? { startMs: (value as VideoNavigationInput).startMs } : {}),
    conversationId: (value as VideoNavigationInput).conversationId!, messageId: (value as VideoNavigationInput).messageId!, turnId: (value as VideoNavigationInput).turnId! };
}
