import type { Attachment, PageCommandRequest, PageTarget } from '../../../types/domain.ts';
import type { ContextProviderInput } from '../../../types/slots.ts';

export type VideoIllustrationMode = 'off' | 'frame' | 'generate';
export type VideoUnavailableReason = 'no-subtitles' | 'empty-subtitles' | 'non-speech';
export type VideoTrackKind = 'manual' | 'auto' | 'visual' | 'transcript';
export type VideoTarget = PageTarget & { tabId: number; url: string };
export type BoundVideoTarget = VideoTarget & { documentId: string };
type YouTubeReference = { platform: 'youtube'; videoId: string; part: 1; bvid?: never; aid?: never; cid?: never };
type BiliReference = { platform: 'bilibili'; bvid: string; aid: number | null; part: number };
export type ParsedVideo = BiliReference | YouTubeReference;
export type BiliIdentity = BiliReference & { aid: number; cid: number; duration: number };
export type VideoIdentity = BiliIdentity | (YouTubeReference & { duration: number });
export type VideoMetadata = VideoIdentity & { title: string; partCount?: number; partTitle?: string };
export type BundleMetadata = Omit<VideoMetadata & BiliIdentity, 'cid'> & { parts: number[] };
export type VideoCue = { id: string; startMs: number; endMs: number; text: string };
export type VideoTrack = { id: string; language: string; label: string; kind: VideoTrackKind };
export type VisualCoverage = {
  version: 1;
  mode: 'subtitles' | 'timeline';
  stepMs: 1000;
  scannedMs: number;
  retainedFrames: number;
  failedFrames: number;
  omittedFrames: number;
  resolution: string;
  coveredMs: number;
  gaps: number[][];
  gapCount: number;
};
type VideoResultBase = { version: 1; target: BoundVideoTarget; video: VideoMetadata; capturedAt: string };
export type ReadyVideo = VideoResultBase & { kind: 'ready'; track: VideoTrack; cues: VideoCue[]; visualCoverage?: VisualCoverage; reason?: never };
export type UnavailableVideo = VideoResultBase & { kind: 'unavailable'; reason: VideoUnavailableReason; cues?: never; track?: never; visualCoverage?: never };
export type VideoResult = ReadyVideo | UnavailableVideo;
export type MissingVideoEpisode = { part: number; title?: string; reason: VideoUnavailableReason };
export type VideoBundle = Omit<VideoResultBase, 'video'> & { kind: 'multi-ready'; video: BundleMetadata; episodes: ReadyVideo[]; missingEpisodes?: MissingVideoEpisode[] };
export type InvalidVideoParts = { version: 1; kind: 'invalid-parts'; invalidParts: number[]; partCount: number;
  video: Pick<VideoMetadata & BiliIdentity, 'platform' | 'bvid' | 'aid' | 'title'>; target: VideoTarget; capturedAt: string };
export type UnavailableVideoBundle = { version: 1; kind: 'multi-unavailable'; target: VideoTarget;
  video: Omit<BundleMetadata, 'duration'>; missingEpisodes: MissingVideoEpisode[]; capturedAt: string };
export type VideoReadingResult = VideoResult | VideoBundle | InvalidVideoParts | UnavailableVideoBundle;
export type VideoTranscript = ReadyVideo | VideoBundle;
type VideoRequestInput = PageCommandRequest & {
  illustration?: VideoIllustrationMode;
  frameFallback?: boolean;
  frameOffer?: unknown;
  parts?: number[];
  youtubeHost?: VideoTarget;
};
export type VideoRequest = VideoRequestInput & {
  kind: 'video-notes';
  version: 1;
  target?: VideoTarget;
  frameOffer?: UnavailableVideo;
  illustration: VideoIllustrationMode;
};
type VideoAttachment = Extract<Attachment, { type: 'video-transcript' }> & { videoTranscript: VideoTranscript };
export type VideoPort<Response> = {
  onMessage: { addListener(listener: (response: Response) => void): void; removeListener(listener: (response: Response) => void): void };
  onDisconnect: { addListener(listener: () => void): void; removeListener(listener: () => void): void };
  postMessage(message: object): void;
  disconnect(): void;
};
export type VideoPortConnector<Response> = (options: { name: string }) => VideoPort<Response>;
export type VideoReply<Result> = { requestId?: string; error?: string; reason?: string; message?: string; result?: Result };
export type VideoOwnerOptions = { signal?: AbortSignal; deadlineAt?: number; runId?: string; conversationId?: string; turnId?: string };
type PageReference = YouTubeReference | { platform?: 'bilibili'; part: number; bvid?: string; aid?: number | null };
type CaptionVideo = { platform?: VideoIdentity['platform']; title?: string; partTitle?: string; part: number; partCount?: number; parts?: number[] };

import { assertPageTarget, pageTargetFields } from '../../../utils/page-target.ts';

export const VIDEO_READING_PORT = 'unk-ai-video-notes';
export const VIDEO_PROVIDER_ID = 'video-transcript';
export const VIDEO_ILLUSTRATION_MODES = Object.freeze<VideoIllustrationMode[]>(['off', 'frame', 'generate']);
// Working context only. Longer transcripts are summarized in full before collection.
export const VIDEO_CONTEXT_MAX_CHARS = 100000;
// Bound network stalls, not the video length. Metadata and subtitles are fetched sequentially.
export const VIDEO_LIMITS = Object.freeze({ timeoutMs: 90000, requestMs: 30000,
  maxBytes: 2 * 1024 * 1024 }); // Metadata responses; subtitle bodies have no size gate.
export const videoError = (code: string, message: string, reason?: string) =>
  Object.assign(new Error(message), { code, ...(reason ? { reason } : {}) });
const invalid = () => videoError('VIDEO_DATA_INVALID', '视频字幕资料不完整或版本不支持，请回到原视频重新整理。');
const integer = (value: number) => Number.isSafeInteger(value) && value > 0;
const field = (value: unknown, length: number) => typeof value === 'string' ? value.trim().slice(0, length) : '';

/** URL recognition is metadata only. It never implies the presence of subtitles. */
export function parseVideoUrl(value: unknown): ParsedVideo | null {
  try {
    if (typeof value !== 'string' || value.length > 4096) return null;
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (['www.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be'].includes(url.hostname)) {
      const short = url.hostname === 'youtu.be';
      const ids = url.searchParams.getAll('v');
      const path = short ? /^\/([\w-]{11})\/?$/ : /^\/(?:shorts|live|embed)\/([\w-]{11})\/?$/;
      const videoId = !short && url.pathname === '/watch' && ids.length === 1
        ? ids[0] : !ids.length && url.pathname.match(path)?.[1];
      if (!videoId || !/^[\w-]{11}$/.test(videoId)) return null;
      return { platform: 'youtube', videoId, part: 1 };
    }
    if (!['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'].includes(url.hostname)) return null;
    const match = url.pathname.match(/^\/video\/(BV[a-zA-Z0-9]{10}|av[1-9]\d*)\/?$/);
    const part = url.searchParams.get('p') ?? '1';
    if (!match || url.searchParams.getAll('p').length > 1 || !/^[1-9]\d{0,4}$/.test(part)) return null;
    const bvid = match[1]!.startsWith('BV') ? match[1]! : '';
    const aid = bvid ? null : Number(match[1]!.slice(2));
    if (aid !== null && !integer(aid)) return null;
    return { platform: 'bilibili', bvid, aid, part: Number(part) };
  } catch { return null; }
}

export function videoTarget(value: Parameters<typeof pageTargetFields>[0], options: { documentRequired: true }): BoundVideoTarget;
export function videoTarget(value: Parameters<typeof pageTargetFields>[0], options?: { documentRequired?: boolean }): VideoTarget;
export function videoTarget(value: Parameters<typeof pageTargetFields>[0], { documentRequired = false } = {}): VideoTarget {
  const fields = pageTargetFields(value);
  if (!Number.isInteger(fields.tabId) || fields.tabId! < 0 || !parseVideoUrl(fields.expectedUrl)
    || (documentRequired && !fields.documentId) || (fields.documentId && fields.documentId.length > 160)) {
    throw videoError('VIDEO_TARGET_INVALID', '请选中 B 站或 YouTube 视频页面后，再使用视频笔记。');
  }
  return { tabId: fields.tabId!, url: fields.expectedUrl!,
    ...(fields.documentId ? { documentId: fields.documentId } : {}) };
}

export function captureVideoRequest(value: VideoRequestInput | null | undefined): VideoRequest {
  if (!value || value.kind !== 'video-notes' || value.version !== 1) throw invalid();
  const illustration = VIDEO_ILLUSTRATION_MODES.includes(value.illustration!) ? value.illustration! : 'off';
  const explicitTarget = value.explicitTarget === true;
  const rejectionReason = typeof value.rejectionReason === 'string' ? value.rejectionReason.trim().slice(0, 400) : '';
  if (rejectionReason) {
    let target: VideoTarget | null = null;
    if (value.target) {
      try { target = videoTarget(value.target); } catch { target = null; }
    }
    return { kind: 'video-notes', version: 1, ...(target ? { target } : {}), ...(explicitTarget ? { explicitTarget: true } : {}), illustration, rejectionReason };
  }
  const target = videoTarget(value.target);
  if (parseVideoUrl(target.url)?.platform === 'youtube' && (value.parts !== undefined || (explicitTarget && (value.frameFallback || illustration === 'frame')))) {
    throw videoError('VIDEO_REQUEST_INVALID', '请打开单个 YouTube 视频页面后再使用截帧或画面识别。');
  }
  if (value.youtubeHost) {
    const host = videoTarget(value.youtubeHost);
    if (!explicitTarget || host.tabId !== target.tabId || parseVideoUrl(host.url)?.platform !== 'youtube'
      || parseVideoUrl(target.url)?.platform !== 'youtube') throw invalid();
    return { kind: 'video-notes', version: 1, target, explicitTarget, youtubeHost: host, illustration };
  }
  if (value.frameFallback === true) {
    if (value.parts !== undefined) throw invalid();
    const frameOffer = validateVideoResult(value.frameOffer, target);
    if (frameOffer.kind !== 'unavailable' || !['no-subtitles', 'empty-subtitles'].includes(frameOffer.reason)) throw invalid();
    return { kind: 'video-notes', version: 1, target: frameOffer.target, ...(explicitTarget ? { explicitTarget: true } : {}), illustration, frameFallback: true, frameOffer };
  }
  let parts: number[] | undefined;
  if (value.parts !== undefined) {
    if (!explicitTarget || !Array.isArray(value.parts) || value.parts.length < 2 || value.parts.length > 5) throw invalid();
    parts = value.parts.map(Number);
    if (parts.some(p => !integer(p) || p > 99999) || new Set(parts).size !== parts.length) throw invalid();
    for (let i = 1; i < parts.length; i++) if (parts[i]! <= parts[i - 1]!) throw invalid();
  }
  return { kind: 'video-notes', version: 1, target, ...(explicitTarget ? { explicitTarget: true } : {}), ...(parts ? { parts } : {}), illustration };
}

export function normalizeVideoCues(values: unknown, duration: number): VideoCue[] {
  if (!Array.isArray(values)) throw invalid();
  const cues = [];
  let previousStart = -1;
  for (const value of values) {
    if (!value || !Number.isFinite(value.startMs) || !Number.isFinite(value.endMs)
      || !Number.isSafeInteger(Math.round(value.startMs)) || !Number.isSafeInteger(Math.round(value.endMs))
      || value.startMs < 0 || value.endMs <= value.startMs || value.endMs > (duration + 10) * 1000
      || value.startMs < previousStart || typeof value.text !== 'string') throw invalid();
    previousStart = value.startMs;
    const text = value.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
    if (text) cues.push({ id: 'c' + (cues.length + 1), startMs: Math.round(value.startMs),
      endMs: Math.round(value.endMs), text });
  }
  return cues;
}

export function validatedVideoIdentity(video: VideoIdentity, parsed: ParsedVideo): VideoIdentity | null {
  if (!video || !Number.isFinite(video.duration) || video.duration <= 0
    || !Number.isSafeInteger(Math.round(video.duration * 1000)) || video.part !== parsed.part) return null;
  if (video.platform === 'youtube') {
    if (parsed.platform !== 'youtube' || video.videoId !== parsed.videoId) return null;
    return { ...parsed, duration: video.duration };
  }
  if (parsed.platform !== 'bilibili' || video.platform !== 'bilibili' || !/^BV[a-zA-Z0-9]{10}$/.test(video.bvid || '')
    || !integer(video.aid) || !integer(video.cid)
    || (parsed.bvid && parsed.bvid !== video.bvid) || (parsed.aid && parsed.aid !== video.aid)) return null;
  return { platform: 'bilibili', bvid: video.bvid, aid: video.aid, cid: video.cid, part: video.part, duration: video.duration };
}

export function validateVideoResult(value: unknown, expectedTarget?: PageTarget | null): VideoResult {
  if (!value || (value as VideoResult).version !== 1 || !['ready', 'unavailable'].includes((value as VideoResult).kind)) throw invalid();
  const target = videoTarget((value as VideoResult).target, { documentRequired: true });
  if (expectedTarget) assertPageTarget(expectedTarget, target);
  const parsed = parseVideoUrl(target.url)!, video = (value as VideoResult).video;
  const identity = validatedVideoIdentity(video, parsed);
  if (!identity || (identity.platform === 'youtube' && (video.partCount !== undefined || video.partTitle !== undefined))
    || (video.partCount !== undefined && (!integer(video.partCount) || video.partCount < video.part || video.partCount > 99999))
    || !field(video.title, 512) || !Number.isFinite(Date.parse((value as VideoResult).capturedAt))) throw invalid();
  const result: VideoResultBase & { kind: VideoResult['kind'] } = { version: 1, kind: (value as VideoResult).kind, target,
    video: { ...identity, title: field(video.title, 512),
      ...(video.partCount !== undefined ? { partCount: video.partCount } : {}),
      ...(field(video.partTitle, 256) ? { partTitle: field(video.partTitle, 256) } : {}) },
    capturedAt: (value as VideoResult).capturedAt };
  if ((value as VideoResult).kind === 'unavailable') {
    if (!['no-subtitles', 'empty-subtitles', 'non-speech'].includes((value as UnavailableVideo).reason)) throw invalid();
    return { ...result, reason: (value as UnavailableVideo).reason } as UnavailableVideo;
  }
  const track = (value as ReadyVideo).track;
  if (!track || !field(track.id, 120) || !/^(?:[a-z]{2,3})(?:-[a-z0-9]{2,8})*$/i.test(track.language || '')
    || (!['manual', 'auto', 'visual'].includes(track.kind) && !(identity.platform === 'youtube' && track.kind === 'transcript'))) throw invalid();
  if (track.kind === 'visual' && (!Array.isArray((value as ReadyVideo).cues) || (value as ReadyVideo).cues.length > 240
    || (value as ReadyVideo).cues.some(cue => typeof cue?.text !== 'string' || cue.text.length > 680))) throw invalid();
  const cues = normalizeVideoCues((value as ReadyVideo).cues, video.duration);
  if (!cues.length) throw invalid();
  const normalizedTrack = { id: field(track.id, 120), language: track.language,
    label: field(track.label, 64) || track.language, kind: track.kind };
  if (track.kind !== 'visual') return { ...result, track: normalizedTrack, cues } as ReadyVideo;
  const coverage = (value as ReadyVideo).visualCoverage, durationMs = Math.round(video.duration * 1000);
  const count = (number: number, max: number) => Number.isSafeInteger(number) && number >= 0 && number <= max;
  if (track.id !== 'visual' || track.language !== 'und' || !['subtitles', 'timeline'].includes(coverage?.mode!)
    || coverage!.version !== 1 || coverage!.stepMs !== 1000 || !count(coverage!.scannedMs, durationMs)
    || !count(coverage!.retainedFrames, 240) || !coverage!.retainedFrames || !count(coverage!.failedFrames, coverage!.retainedFrames)
    || !count(coverage!.omittedFrames, 7200) || !/^\d{2,4}×\d{2,4}$/.test(coverage!.resolution || '')) throw invalid();
  let cursor = 0, coveredMs = 0;
  const gaps = [];
  for (const cue of cues) {
    if (cue.startMs < cursor || cue.endMs > coverage!.scannedMs || cue.endMs <= cue.startMs) throw invalid();
    if (cursor < cue.startMs) gaps.push([cursor, cue.startMs]);
    coveredMs += cue.endMs - cue.startMs;
    cursor = cue.endMs;
  }
  if (cursor < durationMs) gaps.push([cursor, durationMs]);
  return { ...result, track: { ...normalizedTrack, label: '画面识别' }, cues,
    visualCoverage: { version: 1, mode: coverage!.mode, stepMs: 1000, scannedMs: coverage!.scannedMs,
      retainedFrames: coverage!.retainedFrames, failedFrames: coverage!.failedFrames, omittedFrames: coverage!.omittedFrames,
      resolution: coverage!.resolution, coveredMs, gaps: gaps.slice(0, 8), gapCount: gaps.length } } as ReadyVideo;
}

export function isMultiVideoTranscript(value: unknown): value is VideoBundle {
  return Boolean(value && (value as VideoBundle).version === 1 && (value as VideoBundle).kind === 'multi-ready');
}

function formatPartsShort(parts: readonly number[]) {
  const list = [...new Set(parts)].sort((a, b) => a - b);
  const groups = [];
  let start = list[0]!, end = list[0]!;
  for (let i = 1; i < list.length; i++) {
    if (list[i]! === end + 1) end = list[i]!;
    else {
      groups.push(start === end ? `P${start}` : `P${start}–P${end}`);
      start = end = list[i]!;
    }
  }
  groups.push(start === end ? `P${start}` : `P${start}–P${end}`);
  return groups.join('、');
}

export function validateVideoBundleResult(value: unknown, expectedTarget?: PageTarget | null): VideoBundle {
  if (!isMultiVideoTranscript(value) || !Array.isArray(value.episodes) || value.episodes.length < 1 || value.episodes.length > 5) throw invalid();
  const target = videoTarget(value.target, { documentRequired: true });
  if (expectedTarget) assertPageTarget(expectedTarget, target);
  const video = value.video;
  if (!video || video.platform !== 'bilibili' || !/^BV[a-zA-Z0-9]{10}$/.test(video.bvid || '')
    || !integer(video.aid) || !integer(video.part) || !field(video.title, 512)
    || (video.partCount !== undefined && (!integer(video.partCount) || video.partCount > 99999))
    || !Array.isArray(video.parts) || video.parts.length < 2 || video.parts.length > 5
    || !Number.isFinite(video.duration) || video.duration <= 0
    || !Number.isFinite(Date.parse(value.capturedAt))) throw invalid();
  const parts = video.parts.map(Number);
  const parsed = parseVideoUrl(target.url)!;
  if (parsed.platform !== 'bilibili' || (parsed.bvid && parsed.bvid !== video.bvid) || (parsed.aid && parsed.aid !== video.aid)
    || !parts.includes(parsed.part) || !parts.includes(video.part)
    || parts.some(p => !integer(p) || p > 99999) || new Set(parts).size !== parts.length) throw invalid();
  for (let i = 1; i < parts.length; i++) if (parts[i]! <= parts[i - 1]!) throw invalid();
  const seenParts = new Set();
  const episodes = value.episodes.map(entry => {
    const ep = validateVideoResult(entry);
    if (ep.kind !== 'ready' || ep.video.bvid !== video.bvid || ep.video.aid !== video.aid
      || !parts.includes(ep.video.part) || seenParts.has(ep.video.part)) throw invalid();
    seenParts.add(ep.video.part);
    return ep;
  });
  const missingEpisodes = [];
  if (value.missingEpisodes !== undefined) {
    if (!Array.isArray(value.missingEpisodes) || value.missingEpisodes.length > 5) throw invalid();
    for (const item of value.missingEpisodes) {
      if (!item || !integer(item.part) || !parts.includes(item.part) || seenParts.has(item.part)
        || !['no-subtitles', 'empty-subtitles', 'non-speech'].includes(item.reason)) throw invalid();
      seenParts.add(item.part);
      missingEpisodes.push({
        part: item.part,
        ...(field(item.title, 256) ? { title: field(item.title, 256) } : {}),
        reason: item.reason,
      });
    }
  }
  return {
    version: 1,
    kind: 'multi-ready',
    target,
    video: {
      platform: 'bilibili',
      bvid: video.bvid,
      aid: video.aid,
      part: video.part,
      parts,
      title: field(video.title, 512),
      duration: video.duration,
      ...(video.partCount !== undefined ? { partCount: video.partCount } : {}),
    },
    episodes,
    ...(missingEpisodes.length ? { missingEpisodes } : {}),
    capturedAt: value.capturedAt,
  };
}

export function hasVideoTranscript(attachments: readonly Attachment[] | null | undefined) {
  return Array.isArray(attachments) && attachments.some(item => item?.type === 'video-transcript');
}

export function selectedVideoTranscript(attachments: ContextProviderInput['attachments'] | null | undefined, { agentTask = false } = {}): VideoTranscript | null {
  const values = (Array.isArray(attachments) ? attachments : []).filter(item => item?.type === 'video-transcript');
  if (!values.length) return null;
  if (agentTask) throw videoError('VIDEO_AGENT_UNSUPPORTED', '视频字幕当前仅支持普通问答，请退出页面操作模式，或移除字幕附件。');
  if (values.length !== 1) throw invalid();
  const raw = (values[0] as VideoAttachment).videoTranscript;
  if (isMultiVideoTranscript(raw)) return validateVideoBundleResult(raw);
  const value = validateVideoResult(raw);
  if (value.kind !== 'ready') throw invalid();
  return value;
}

export function createVideoAttachment(value: unknown): VideoAttachment {
  const transcript = validateVideoResult(value);
  if (transcript.kind !== 'ready') throw invalid();
  const key = transcript.video.platform === 'youtube' ? 'youtube:' + transcript.video.videoId
    : transcript.video.bvid + ':' + transcript.video.cid;
  return { type: 'video-transcript',
    id: 'video:' + key + ':' + transcript.track.id + ':' + transcript.capturedAt,
    name: videoCaptionTitle(transcript.video, transcript.track.kind),
    size: new TextEncoder().encode(JSON.stringify(transcript)).byteLength, videoTranscript: transcript };
}

export function createVideoBundleAttachment(value: unknown): VideoAttachment {
  const bundle = validateVideoBundleResult(value);
  return { type: 'video-transcript',
    id: 'video-multi:' + bundle.video.bvid + ':' + bundle.video.parts.join('-') + ':' + bundle.capturedAt,
    name: videoCaptionTitle(bundle.video, 'multi'),
    size: new TextEncoder().encode(JSON.stringify(bundle)).byteLength, videoTranscript: bundle };
}

export function videoDisplayTitle(video: { partTitle?: string; title?: string }) {
  return field(video.partTitle, 256) || field(video.title, 512);
}

export function videoCaptionTitle(video: CaptionVideo, kind?: VideoTrackKind | 'multi') {
  if (Array.isArray(video.parts) && video.parts.length > 1) {
    return field(video.title, 512) + ' · ' + formatPartsShort(video.parts)
      + (video.partCount ? '/' + video.partCount : '') + ' 字幕';
  }
  if (video.platform === 'youtube') return videoDisplayTitle(video) + (kind === 'visual' ? ' · YouTube 画面识别' : ' · YouTube 字幕');
  return videoDisplayTitle(video) + ' · P' + video.part
    + (video.partCount ? '/' + video.partCount : '') + (kind === 'visual' ? ' 画面识别' : ' 字幕');
}

/** Shareable fallback; only the original video/P and subtitle time are encoded. */
export function videoPageUrl(video: PageReference) {
  if (video.platform === 'youtube') return 'https://www.youtube.com/watch?v=' + video.videoId;
  const id = video.bvid || (integer(video.aid!) ? 'av' + video.aid : '');
  return 'https://www.bilibili.com/video/' + id + '/?p=' + video.part;
}

export function videoTimestampUrl(video: PageReference, startMs: number) {
  return videoPageUrl(video) + '&t=' + Math.floor(startMs / 1000);
}

export function videoTimestamp(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000), minutes = Math.floor(seconds / 60);
  return (minutes >= 60 ? String(Math.floor(minutes / 60)).padStart(2, '0') + ':' : '')
    + String(minutes % 60).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}
