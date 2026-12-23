import type { BiliIdentity, VideoTarget, VideoUnavailableReason } from './video-request.ts';
import type { VideoNavigationInput, VideoNavigation } from './video-navigation-request.ts';

export type VideoStillInput = Omit<VideoNavigationInput, 'action'> & { runId?: string };
export type VideoStillRequest = Omit<VideoNavigation, 'action' | 'target' | 'startMs'> & {
  target: VideoTarget & { documentId: string }; startMs: number; runId: string;
};
type FrameSampleData = { frameMs: number; width: number; height: number; dataUrl: string };
export type VideoStill = { outcome: 'no-frame'; startMs: number }
  | { outcome: 'black-frame'; startMs: number; frameMs: number }
  | (FrameSampleData & { outcome: 'captured'; startMs: number });
type VideoStillPayload = Partial<FrameSampleData> & { outcome?: unknown; startMs?: number };
export type ScanSample = { atMs: number; dataUrl?: string; repeat?: boolean; changed?: boolean; score?: number };
export type ScanBlock = { scannedMs: number; samples: ScanSample[] };
type DashTrack = { codecs?: string; drm_tech_type?: number; encryption?: unknown; id: number; width: number; height: number;
  SegmentBase?: { Initialization?: string; indexRange?: string }; segment_base?: { initialization?: string; index_range?: string };
  backupUrl?: unknown; backup_url?: unknown; baseUrl?: unknown; base_url?: unknown };
type DashResponse = { code: number; data?: { is_preview?: boolean; drm_tech_type?: number; v_voucher?: unknown;
  dash?: { drm_tech_type?: number; duration: number; video: DashTrack[] } } };

import { videoError } from './video-request.ts';
import { captureVideoNavigation } from './video-navigation-request.ts';

export type YouTubeFrameMedia = { platform: 'youtube'; videoId: string; url: string; quality: 1; width?: number; height?: number };
export function isYouTubeFramePage(url: string, videoId?: string): boolean {
  const match = /^https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})#unk-ai-frames-[a-f0-9-]{36}$/.exec(url);
  return Boolean(match && (!videoId || match[1] === videoId));
}

export const VIDEO_SCAN_PORT = 'unk-ai-video-scan';
export const VIDEO_DECODER_PORT = 'unk-ai-video-decoder';
export const VIDEO_STILL_TIMEOUT_MS = 25000;
// A fresh YouTube player can have a pre-roll. Wait for normal playback, never seek an ad.
export const YOUTUBE_PLAYER_WAIT_MS = 120000;
export const stillTimeoutMs = (platform: VideoStillInput['video']['platform']) =>
  VIDEO_STILL_TIMEOUT_MS + (platform === 'youtube' ? YOUTUBE_PLAYER_WAIT_MS : 0);
export const FRAME_TIME_TOLERANCE_MS = 350;
export const FRAME_SCAN = Object.freeze({ stepMs: 1000, maxFrames: 240, maxEdge: 1280, maxImageChars: 224 * 1024,
  maxSegmentBytes: 8 * 1024 * 1024, maxIndexBytes: 256 * 1024, maxDownloadBytes: 192 * 1024 * 1024,
  maxSegmentMs: 30000, maxDurationMs: 2 * 60 * 60 * 1000, scanMs: 600000, blockMs: 30000,
  batchSize: 8, maxBatchSize: 16, batchConcurrency: 3, batchMs: 45000, largeBatchMs: 60000,
  transcriptMs: 480000, maxBatches: 60 });

export const isScanToken = (value: unknown): value is string => typeof value === 'string' && /^[\w:-]{1,160}$/.test(value);
export const canScanFrames = (reason: unknown): reason is Exclude<VideoUnavailableReason, 'non-speech'> => ['no-subtitles', 'empty-subtitles'].includes(reason as string);
export const isScanCursor = (value: number | undefined, limit: number): value is number => Number.isSafeInteger(value) && value! >= 0 && value! <= limit;

export function captureVideoStillRequest(input: unknown): VideoStillRequest {
  const { target, video, startMs, conversationId, turnId, messageId } = captureVideoNavigation({ ...input as VideoStillInput, action: 'seek' });
  if (!target.documentId || target.documentId.startsWith('explicit:') || !isScanToken((input as VideoStillInput).runId)) throw videoError('VIDEO_SCAN_INVALID', '视频截帧的来源无效。');
  return { version: 1, target: target as VideoStillRequest['target'], video, startMs: startMs!, conversationId, turnId, messageId, runId: (input as VideoStillInput).runId! };
}

const isFrameJpeg = (value: unknown): value is string => typeof value === 'string' && value.length <= FRAME_SCAN.maxImageChars
  && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(value);

export function validateVideoStill(value: unknown, startMs: number): VideoStill | null {
  if (!value || (value as VideoStillPayload).startMs !== startMs) return null;
  const { outcome, frameMs, width, height, dataUrl } = value as VideoStillPayload;
  if (outcome === 'no-frame') return { outcome, startMs };
  if (!Number.isSafeInteger(frameMs) || frameMs! < 0 || Math.abs(frameMs! - startMs) > FRAME_TIME_TOLERANCE_MS) return null;
  if (outcome === 'black-frame') return { outcome, startMs, frameMs: frameMs! };
  if (outcome !== 'captured' || !Number.isInteger(width) || !Number.isInteger(height)
    || Math.min(width!, height!) < 1 || Math.max(width!, height!) > FRAME_SCAN.maxEdge || !isFrameJpeg(dataUrl)) return null;
  return { outcome, startMs, frameMs: frameMs!, width: width!, height: height!, dataUrl };
}

export function bilibiliHostOrigin(value: string | undefined) {
  try {
    const url = new URL(value!);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port
      && ['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'].includes(url.hostname)) return url.origin;
  } catch {}
  return '';
}

function mediaError() {
  return videoError('VIDEO_STREAM_UNAVAILABLE', 'B 站未提供可读取的普通 AVC 视频流，未扫描画面。');
}

function mediaUrl(value: unknown, cid: number) {
  try {
    if (typeof value !== 'string' || value.length > 4096) return '';
    const url = new URL(value.startsWith('//') ? 'https:' + value : value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
      || !/^[a-z0-9-]+\.bilivideo\.(?:com|cn)$/.test(url.hostname)
      || !new RegExp('^/upgcxcode/\\d+/\\d+/' + cid + '/[\\w.-]+\\.m4s$').test(url.pathname)) return '';
    return url.href;
  } catch { return ''; }
}

function byteRange(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,12}-\d{1,12}$/.test(value)) return null;
  const [start, end] = value.split('-').map(Number);
  return end! >= start! ? { start: start!, end: end! } : null;
}

export function selectBilibiliDash(response: unknown, video: BiliIdentity, quality?: number) {
  const data = (response as DashResponse | undefined)?.data;
  if ([-101, -102, -403, 62002, 62004].includes((response as DashResponse | undefined)?.code!) || data?.is_preview || data?.drm_tech_type || data?.dash?.drm_tech_type) {
    throw videoError('VIDEO_SCAN_ACCESS_DENIED', '当前视频仅提供预览、需要访问权限或使用加密流，未扫描画面。');
  }
  if ([-352, -412, -509].includes((response as DashResponse | undefined)?.code!) || data?.v_voucher) {
    throw videoError('VIDEO_SCAN_RATE_LIMITED', 'B 站暂时限制了视频取流，请稍后重试。');
  }
  if ((response as DashResponse | undefined)?.code !== 0 || !Array.isArray(data?.dash?.video) || data.dash.video.length > 64
    || !Number.isFinite(data.dash.duration) || Math.abs(data.dash.duration - video.duration) > 3) throw mediaError();
  const tracks = [];
  for (const row of data.dash.video) {
    if (!/^avc1\.[a-f\d]{6}$/i.test(row?.codecs || '') || row.drm_tech_type || row.encryption
      || !Number.isSafeInteger(row.id) || row.id <= 0 || (quality !== undefined && row.id !== quality)
      || !Number.isSafeInteger(row.width) || !Number.isSafeInteger(row.height)
      || Math.min(row.width, row.height) < 16 || Math.max(row.width, row.height) > 4096) continue;
    const init = byteRange(row.SegmentBase?.Initialization ?? row.segment_base?.initialization);
    const index = byteRange(row.SegmentBase?.indexRange ?? row.segment_base?.index_range);
    if (!init || !index || init.start !== 0 || index.start !== init.end + 1 || index.end >= FRAME_SCAN.maxIndexBytes) continue;
    const backups = row.backupUrl ?? row.backup_url;
    const urls = [...new Set([row.baseUrl ?? row.base_url, ...(Array.isArray(backups) ? backups.slice(0, 4) : [])]
      .map(url => mediaUrl(url, video.cid)).filter(Boolean))].slice(0, 3);
    if (urls.length) tracks.push({ urls, codec: row.codecs!, init, index, quality: row.id, width: row.width, height: row.height });
  }
  const best = tracks.find(track => track.quality === 64) ?? tracks.sort((left, right) => right.quality - left.quality)[0];
  if (!best) throw mediaError();
  return best;
}

export function frameBucket(atMs: number, durationMs: number, maxFrames: number = FRAME_SCAN.maxFrames) {
  return Math.min(maxFrames - 1, Math.floor(atMs * maxFrames / durationMs));
}

export function validateScanBlock(value: unknown, scannedMs: number, durationMs: number): ScanBlock | null {
  if (!isScanCursor((value as ScanBlock | undefined)?.scannedMs, durationMs) || (value as ScanBlock).scannedMs <= scannedMs
    || (value as ScanBlock).scannedMs - scannedMs > FRAME_SCAN.maxSegmentMs + FRAME_SCAN.stepMs
    || !Array.isArray((value as ScanBlock).samples) || (value as ScanBlock).samples.length > 1 + FRAME_SCAN.maxSegmentMs / FRAME_SCAN.stepMs) return null;
  let last = scannedMs - 1;
  const samples = [];
  for (const sample of (value as ScanBlock).samples) {
    const atMs = sample?.atMs;
    if (!isScanCursor(atMs, (value as ScanBlock).scannedMs - 1) || atMs <= last || atMs % FRAME_SCAN.stepMs !== 0) return null;
    last = atMs;
    if (sample.dataUrl !== undefined && !isFrameJpeg(sample.dataUrl)) return null;
    const score = sample.score;
    if (score !== undefined && (!Number.isSafeInteger(score) || score < 1 || score > 10000)) return null;
    samples.push({ atMs, ...(sample.dataUrl ? { dataUrl: sample.dataUrl } : {}),
      ...(sample.repeat === true ? { repeat: true } : {}), ...(sample.changed === true ? { changed: true } : {}),
      ...(score !== undefined ? { score } : {}) });
  }
  return { scannedMs: (value as ScanBlock).scannedMs, samples };
}
