import type { Attachment, Message, PageTarget } from '../../../types/domain.ts';
import type { ParsedVideo, VideoIllustrationMode, VideoRequest } from './video-request.ts';

type DraftTarget = PageTarget & { id?: number };
type DraftOptions = { baseTarget?: DraftTarget | null; illustration?: VideoIllustrationMode; explicitTarget?: boolean; splitQueueItem?: boolean };
type DraftItem = { text: string; displayContent: string; pageCommand: Omit<VideoRequest, 'target'> & { target: DraftTarget } };
type VideoDraftPlan = { parts: number[]; explicitUrl: boolean; pillHint: string } & (
  { ok: false; warning: true; mode: 'merge' | 'queue'; fallbackTarget: DraftTarget | null; rejectionReason: string }
  | { ok: true; warning: false; mode: 'single' | 'merge' | 'queue'; explicitParts: boolean; items: DraftItem[] }
);

import { videoInputLinks, withoutVideoLink } from '../../../utils/video-source-text.ts';
import { hasVideoTranscript, parseVideoUrl, videoPageUrl, videoTarget } from './video-request.ts';

export const VIDEO_MULTI_MERGE_LIMIT = 5;
export const VIDEO_MULTI_QUEUE_LIMIT = 10;
const VIDEO_NOTES_DEFAULT_TEXT = '整理当前视频的笔记';
const MAX_SAFE_PART = 99999;
const MAX_EXPAND_PARTS = 50;

const QUEUE_INTENT_RE = /(?:依次|逐集|逐节|逐个|分集|分别|各自|每集(?:单独|分别|各)?|一集一集|挨个|按顺序(?:整理|总结|生成|分别)?|分别整理|分别总结|单独整理|单独总结)/;
const NON_EPISODE_UNIT = String.raw`(?:分钟|分(?!集)|秒|小时|时|段|页|章|部分|小节|字|个|条|点|句|步|行|天|年|月|日|%|％|元|块)`;
const NON_EPISODE_UNIT_SUFFIX = String.raw`(?!\s*${NON_EPISODE_UNIT}|\.\d)`;
// Mask the whole phrase so a later single-episode match cannot take the
// leading ordinal from “第1到第3页”.
const NON_EPISODE_RANGE = new RegExp(
  String.raw`(?:第\s*)?\d{1,5}\s*(?:-|~|～|—|–|到|至)\s*(?:第\s*)?\d{1,5}\s*${NON_EPISODE_UNIT}`, 'g',
);
const RANGE_RE = new RegExp(
  String.raw`(?<![\d.-])(?:第\s*|p\s*)?(\d{1,5})(?!\d)(?:\s*(?:集|节|讲|课|期|p))?\s*(?:-|~|～|—|–|到|至)\s*(?:第\s*|p\s*)?(\d{1,5})(?!\d)(?:\s*(?:集|节|讲|课|期))?${NON_EPISODE_UNIT_SUFFIX}(?!\s*[-./]\s*\d)`,
  'gi',
);
const LIST_ITEM_RE = String.raw`(?:第\s*|p\s*)?\d{1,5}(?!\d)(?:\s*(?:集|节|讲|课|期))?`;
const LIST_RE = new RegExp(
  String.raw`(?<![\d.])(${LIST_ITEM_RE}(?:\s*[、,，和与及]\s*${LIST_ITEM_RE})+)${NON_EPISODE_UNIT_SUFFIX}`,
  'gi',
);
const SINGLE_EPISODE_RE = new RegExp(
  String.raw`(?<![\d.])(?:(?:第\s*|p\s*)(\d{1,5})(?!\d)(?:\s*(?:集|节|讲|课|期))?|(\d{1,5})(?!\d)\s*(?:集|节|讲|课|期))${NON_EPISODE_UNIT_SUFFIX}`,
  'gi',
);
const EPISODE_MARKER_RE = /(?:第|p|集|节|讲|课|期)/i;

export function formatPartRange(parts: readonly number[] | null | undefined) {
  const list = [...new Set((Array.isArray(parts) ? parts : []).filter(n => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b);
  if (!list.length) return '';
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

function normalizedUrl(raw: unknown) {
  const cleaned = String(raw || '').trim().replace(/[.,;!?，。；！？、]+$/, '');
  return 'https://' + cleaned.replace(/^https?:\/\//i, '');
}

function canonicalVideoUrl(parsed: ParsedVideo, part: number) {
  if (parsed.platform === 'youtube') return videoPageUrl(parsed);
  if (parsed.bvid) return videoPageUrl({ bvid: parsed.bvid, part });
  return `https://www.bilibili.com/video/av${parsed.aid}/?p=${part}`;
}

function maskSpan(text: string, start: number, length: number) {
  return text.slice(0, start) + ' '.repeat(length) + text.slice(start + length);
}

function parseEpisodeSpecs(text: string) {
  let working = String(text || '').replace(NON_EPISODE_RANGE, ' ').replace(/\b\d{1,2}[:：]\d{2}(?:[:：]\d{2})?\b/g, ' ');
  const parts = new Set<number>();
  let invertedRange = false;
  let overflowCount = 0;

  working = working.replace(RANGE_RE, (whole, rawStart, rawEnd, offset: number) => {
    const start = Number(rawStart), end = Number(rawEnd);
    const prevChar = working[offset - 1] || '';
    if (prevChar === '-' || prevChar === '.') return whole;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < 1 || start > MAX_SAFE_PART || end > MAX_SAFE_PART) {
      return whole;
    }
    if (end < start) {
      invertedRange = true;
      return ' '.repeat(whole.length);
    }
    const span = end - start + 1;
    if (span > MAX_EXPAND_PARTS) {
      overflowCount = Math.max(overflowCount, span);
      return ' '.repeat(whole.length);
    }
    for (let p = start; p <= end; p++) parts.add(p);
    return ' '.repeat(whole.length);
  });

  working = working.replace(LIST_RE, (whole, group: string) => {
    if (!EPISODE_MARKER_RE.test(group)) return whole;
    const nums = [...group.matchAll(/\d{1,5}/g)].map(m => Number(m[0]))
      .filter(n => Number.isSafeInteger(n) && n >= 1 && n <= MAX_SAFE_PART);
    if (nums.length < 2) return whole;
    for (const n of nums) parts.add(n);
    return ' '.repeat(whole.length);
  });

  for (const match of working.matchAll(SINGLE_EPISODE_RE)) {
    const num = Number(match[1] || match[2]);
    if (Number.isSafeInteger(num) && num >= 1 && num <= MAX_SAFE_PART) {
      parts.add(num);
      working = maskSpan(working, match.index, match[0].length);
    }
  }

  return {
    parts: [...parts].sort((a, b) => a - b),
    invertedRange,
    overflowCount,
  };
}

function tabIdFromTarget(target: DraftTarget | null) {
  if (Number.isInteger(target?.tabId) && target!.tabId! >= 0) return target!.tabId!;
  if (Number.isInteger(target?.id) && target!.id! >= 0) return target!.id!;
  return 0;
}

function buildTarget(baseTarget: DraftTarget | null, parsed: ParsedVideo, part: number, sameAsCurrent: boolean): DraftTarget {
  if (sameAsCurrent && baseTarget) return baseTarget;
  return {
    tabId: tabIdFromTarget(baseTarget),
    url: canonicalVideoUrl(parsed, part),
  };
}

function queueItemQuestion(part: number, note: string) {
  return `请整理 P${part} 的视频笔记。用户要求：${note}`;
}

function queueItemTitle(text: string) {
  const match = /^整理 P([1-9]\d{0,4}) 视频笔记 · ([\s\S]+)$/.exec(text);
  return match ? { part: Number(match[1]), note: match[2]! } : null;
}

// Existing split turns store the per-episode title and model question separately.
export function isSplitVideoQueueItem(message: Pick<Message, 'content' | 'displayContent'>, request: VideoRequest) {
  const title = queueItemTitle(message.displayContent || '');
  if (!title || request.parts || title.part !== parseVideoUrl(request.target?.url)?.part) return false;
  const question = queueItemQuestion(title.part, title.note);
  return message.content === question || Boolean(message.content?.endsWith('\n\n本次笔记的补充要求：\n' + question));
}

/** Restore a validated command for editing from a queued or persisted turn. */
export function editableVideoDraft(message: Pick<Message, 'content' | 'displayContent'>, request: VideoRequest | undefined,
  attachments: readonly Attachment[] | undefined) {
  if (!request?.target || request.rejectionReason || hasVideoTranscript(attachments)) return null;
  if (request.youtubeHost && videoInputLinks(message.displayContent || '').length) {
    return { target: structuredClone(request.youtubeHost), illustration: request.illustration };
  }
  return {
    target: structuredClone(request.target), illustration: request.illustration,
    ...(request.explicitTarget ? { explicitTarget: true as const } : {}),
    ...(isSplitVideoQueueItem(message, request) ? { splitQueueItem: true as const } : {}),
  };
}

/** Parse user composer draft + video state into an actionable single, merge, queue, or rejection plan. */
export function parseVideoDraftIntent(text: unknown, { baseTarget = null, illustration = 'off', explicitTarget = false,
  splitQueueItem = false }: DraftOptions = {}): VideoDraftPlan {
  const raw = String(text ?? '');
  const trimmed = raw.trim();
  const links = videoInputLinks(raw);
  if (links.length > 1) {
    return { ok: false, warning: true, mode: 'merge', parts: [], explicitUrl: true,
      fallbackTarget: baseTarget, pillHint: '请保留一个视频链接',
      rejectionReason: '视频笔记每次整理一个视频，请分别发送链接。' };
  }
  const urlMatch = links[0];
  if (urlMatch && /^(?:https?:\/\/)?(?:www\.)?b23\.tv\//i.test(urlMatch[0])) {
    return { ok: false, warning: true, mode: 'merge', parts: [], explicitUrl: true,
      fallbackTarget: baseTarget, pillHint: '请粘贴完整的 B 站视频链接',
      rejectionReason: '请打开 b23.tv 短链接后复制完整的视频地址，再整理笔记。' };
  }
  const explicitUrl = urlMatch ? normalizedUrl(urlMatch[0]) : '';
  const explicitParsed = explicitUrl ? parseVideoUrl(explicitUrl) : null;
  const baseUrl = String(baseTarget?.url || '');
  const baseParsed = baseUrl ? parseVideoUrl(baseUrl) : null;
  const parsedVideo = explicitUrl ? explicitParsed : baseParsed;

  const textWithoutUrl = withoutVideoLink(raw, urlMatch);

  const queueTitle = splitQueueItem ? queueItemTitle(trimmed) : null;
  const episodeSpec = queueTitle ? `P${queueTitle.part}` : textWithoutUrl;
  const queueIntent = QUEUE_INTENT_RE.test(episodeSpec);
  const mode = queueIntent ? 'queue' : 'merge';
  const modeSuffix = illustration === 'frame' ? ' · 截帧' : illustration === 'generate' ? ' · 生图' : '';

  if (!parsedVideo) {
    return {
      ok: false,
      warning: true,
      mode,
      parts: [],
      explicitUrl: Boolean(explicitUrl),
      fallbackTarget: baseTarget || null,
      pillHint: '未识别到视频 · 请粘贴 B 站或 YouTube 视频链接',
      rejectionReason: '请打开 B 站或 YouTube 视频页，或在视频笔记模式下粘贴完整的单个视频链接。',
    };
  }

  if (parsedVideo.platform === 'youtube') {
    const explicit = Boolean(explicitParsed || explicitTarget);
    const target = explicitParsed ? buildTarget(baseTarget, parsedVideo, 1, false) : baseTarget!;
    const mode = explicit && illustration === 'frame' ? 'off' : illustration;
    const scope = explicit ? '指定链接' : '当前视频';
    const youtubeHost = explicitParsed && !explicitTarget && baseParsed?.platform === 'youtube' && baseTarget
      ? videoTarget(baseTarget) : undefined;
    return {
      ok: true, warning: false, mode: 'single', parts: [1], explicitParts: false, explicitUrl: Boolean(explicitParsed),
      pillHint: `YouTube · ${scope} · 字幕笔记${mode === 'frame' ? ' · 截帧（临时静音播放，可能留下观看记录）' : explicit && illustration === 'frame' ? ' · 请打开视频页后截帧' : modeSuffix}`,
      items: [{
        text: textWithoutUrl || VIDEO_NOTES_DEFAULT_TEXT,
        displayContent: trimmed || VIDEO_NOTES_DEFAULT_TEXT,
        pageCommand: { kind: 'video-notes', version: 1, target, illustration: mode,
          ...(explicit ? { explicitTarget: true } : {}), ...(youtubeHost ? { youtubeHost } : {}) },
      }],
    };
  }

  const parsedSpecs = parseEpisodeSpecs(episodeSpec);
  if (parsedSpecs.invertedRange) {
    return {
      ok: false,
      warning: true,
      mode,
      parts: [],
      explicitUrl: Boolean(explicitParsed),
      fallbackTarget: baseTarget || buildTarget(baseTarget, parsedVideo, parsedVideo.part, false),
      pillHint: '分 P 范围无效 · 起始集数大于结束集数',
      rejectionReason: '无法整理：指定的分 P 范围无效，起始集数大于结束集数，请检查后重新输入。',
    };
  }

  const explicitParts = parsedSpecs.parts.length > 0 || parsedSpecs.overflowCount > 0;
  const parts = parsedSpecs.parts.length > 0 ? parsedSpecs.parts : [parsedVideo.part];
  const partCount = Math.max(parts.length, parsedSpecs.overflowCount);
  const delivery = partCount > 1 ? mode : 'single';
  const rangeLabel = formatPartRange(parts) || `共 ${partCount} 集`;
  const videoTag = explicitParsed ? `${explicitParsed.bvid || `av${explicitParsed.aid}`} · ` : '';

  if (delivery === 'merge' && partCount > VIDEO_MULTI_MERGE_LIMIT) {
    const overBoth = partCount > VIDEO_MULTI_QUEUE_LIMIT;
    return {
      ok: false,
      warning: true,
      mode: delivery,
      parts,
      explicitUrl: Boolean(explicitParsed),
      fallbackTarget: buildTarget(baseTarget, parsedVideo, parts[0] || parsedVideo.part, false),
      pillHint: overBoth
        ? `已选 ${partCount} 集，超出上限 · 合并最多 ${VIDEO_MULTI_MERGE_LIMIT} 集，依次排队最多 ${VIDEO_MULTI_QUEUE_LIMIT} 集`
        : `已选 ${partCount} 集，超合并上限 ${VIDEO_MULTI_MERGE_LIMIT} 集 · 加“依次”可排队（≤${VIDEO_MULTI_QUEUE_LIMIT}集）`,
      rejectionReason: overBoth
        ? `不支持一次整理超过 ${VIDEO_MULTI_QUEUE_LIMIT} 集（你选了 ${partCount} 集）。合并整理最多 ${VIDEO_MULTI_MERGE_LIMIT} 集，逐集排队最多 ${VIDEO_MULTI_QUEUE_LIMIT} 集，请分批整理。`
        : `不支持一次合并超过 ${VIDEO_MULTI_MERGE_LIMIT} 集（你选了 ${partCount} 集）。请缩小到 ${VIDEO_MULTI_MERGE_LIMIT} 集以内，或在输入中加上“依次”（如“${rangeLabel}依次总结”）改为逐集排队（最多 ${VIDEO_MULTI_QUEUE_LIMIT} 集）。`,
    };
  }

  if (delivery === 'queue' && partCount > VIDEO_MULTI_QUEUE_LIMIT) {
    return {
      ok: false,
      warning: true,
      mode: delivery,
      parts,
      explicitUrl: Boolean(explicitParsed),
      fallbackTarget: buildTarget(baseTarget, parsedVideo, parts[0] || parsedVideo.part, false),
      pillHint: `已选 ${partCount} 集，超出上限 · 逐集排队最多 ${VIDEO_MULTI_QUEUE_LIMIT} 集`,
      rejectionReason: `不支持单次排队超过 ${VIDEO_MULTI_QUEUE_LIMIT} 集（你选了 ${partCount} 集），请分批整理。`,
    };
  }

  const isSameAsCurrentPart = (part: number) => Boolean(
    !explicitParsed
    && baseParsed
    && baseTarget
    && parsedVideo.bvid === baseParsed.bvid
    && parsedVideo.aid === baseParsed.aid
    && part === baseParsed.part,
  );

  if (delivery === 'single') {
    const part = parts[0]!;
    const sameAsCurrent = isSameAsCurrentPart(part);
    const activeIllustration = sameAsCurrent ? illustration : (illustration === 'generate' ? 'generate' : 'off');
    const displayContent = trimmed || (sameAsCurrent ? VIDEO_NOTES_DEFAULT_TEXT : `整理 P${part} 视频笔记`);
    const itemIllustrationSuffix = activeIllustration === 'frame' ? ' · 截帧' : activeIllustration === 'generate' ? ' · 生图' : '';
    const pillHint = !trimmed
      ? `${explicitTarget ? '原视频' : '当前'} P${part}${itemIllustrationSuffix} · 合并≤${VIDEO_MULTI_MERGE_LIMIT}集 · 写“依次”排队≤${VIDEO_MULTI_QUEUE_LIMIT}集`
      : `${videoTag}P${part}${itemIllustrationSuffix} · 单集整理`;

    return {
      ok: true,
      warning: false,
      mode: 'single',
      parts,
      explicitParts,
      explicitUrl: Boolean(explicitParsed),
      pillHint,
      items: [{
        text: queueTitle ? queueItemQuestion(part, queueTitle.note) : textWithoutUrl || VIDEO_NOTES_DEFAULT_TEXT,
        displayContent,
        pageCommand: {
          kind: 'video-notes',
          version: 1,
          target: buildTarget(baseTarget, parsedVideo, part, sameAsCurrent),
          illustration: activeIllustration,
          ...(explicitTarget || !sameAsCurrent ? { explicitTarget: true } : {}),
        },
      }],
    };
  }

  if (delivery === 'merge') {
    const mergeIllustration = illustration === 'generate' ? 'generate' : 'off';
    const mergeIllustSuffix = mergeIllustration === 'generate' ? ' · 生图' : '';
    const displayContent = trimmed || `整理 ${rangeLabel} 视频笔记`;
    return {
      ok: true,
      warning: false,
      mode: 'merge',
      parts,
      explicitParts: true,
      explicitUrl: Boolean(explicitParsed),
      pillHint: `${videoTag}${rangeLabel}${mergeIllustSuffix} · 合并整理（${parts.length}/${VIDEO_MULTI_MERGE_LIMIT}集）`,
      items: [{
        text: textWithoutUrl || `整理 ${rangeLabel} 视频笔记`,
        displayContent,
        pageCommand: {
          kind: 'video-notes',
          version: 1,
          target: buildTarget(baseTarget, parsedVideo, parts[0]!, false),
          explicitTarget: true,
          parts,
          illustration: mergeIllustration,
        },
      }],
    };
  }

  const queueIllustrationNote = modeSuffix && parts.some(p => !isSameAsCurrentPart(p)) && illustration === 'frame'
    ? ' · 生图/关' : modeSuffix;
  const items = parts.map((part): DraftItem => {
    const sameAsCurrent = isSameAsCurrentPart(part);
    const itemIllustration = sameAsCurrent ? illustration : (illustration === 'generate' ? 'generate' : 'off');
    const noteText = textWithoutUrl || '';
    return {
      text: noteText ? queueItemQuestion(part, noteText) : VIDEO_NOTES_DEFAULT_TEXT,
      displayContent: `整理 P${part} 视频笔记${noteText ? ` · ${noteText}` : ''}`,
      pageCommand: {
        kind: 'video-notes',
        version: 1,
        target: buildTarget(baseTarget, parsedVideo, part, sameAsCurrent),
        illustration: itemIllustration,
        ...(explicitTarget || !sameAsCurrent ? { explicitTarget: true } : {}),
      },
    };
  });

  return {
    ok: true,
    warning: false,
    mode: 'queue',
    parts,
    explicitParts: true,
    explicitUrl: Boolean(explicitParsed),
    pillHint: `${videoTag}${rangeLabel}${queueIllustrationNote} · 逐集排队（${parts.length}/${VIDEO_MULTI_QUEUE_LIMIT}集）`,
    items,
  };
}
