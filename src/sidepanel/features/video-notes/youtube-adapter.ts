import type { BoundVideoTarget, VideoTrack, VideoResult } from './video-request.ts';
import { normalizeVideoCues, parseVideoUrl, validateVideoResult, videoError, videoPageUrl } from './video-request.ts';

type ReadText = (url: string, body?: string) => Promise<string>;
type Row = Record<string, unknown>;
type Segment = { startMs: number; endMs?: number; text: string };

const invalid = () => videoError('VIDEO_API_INVALID', 'YouTube 未返回可核对的完整文字稿，请稍后重试。');
const changed = () => videoError('PAGE_CHANGED', 'YouTube 返回的文字稿与原视频不一致，请重新整理。');
const panelId = 'PAmodern_transcript_view';

function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}

function list(value: unknown): Row[] {
  if (!Array.isArray(value)) throw invalid();
  return value.map(row);
}

function parseObject(text: string): Row {
  try { return row(JSON.parse(text)); }
  catch { throw invalid(); }
}

// Parse inert JSON assignments only. Page script and command objects are never executed.
function watchData(html: string, name: 'ytInitialData' | 'ytInitialPlayerResponse'): Row {
  const match = new RegExp('\\b' + name + '\\s*=\\s*(\\{[^<]*?\\})\\s*;?\\s*</script>').exec(html);
  return match ? parseObject(match[1]!) : {};
}

function panelParameters(data: Row): string | null {
  if (!Array.isArray(data.engagementPanels)) return null;
  for (const entry of list(data.engagementPanels)) {
    const content = row(row(entry.engagementPanelSectionListRenderer).content);
    const items = row(content.structuredDescriptionContentRenderer).items;
    if (!Array.isArray(items)) continue;
    for (const item of list(items)) {
      const section = row(item.videoDescriptionTranscriptSectionRenderer);
      const button = row(row(section.primaryButton).buttonRenderer);
      const commands = row(row(button.command).commandExecutorCommand).commands;
      if (!Array.isArray(commands)) continue;
      for (const command of list(commands)) {
        const panel = row(command.showEngagementPanelEndpoint ?? command.updateEngagementPanelContentCommand);
        const params = row(panel.globalConfiguration).params;
        if (row(panel.identifier ?? panel.contentSourcePanelIdentifier).tag === panelId && typeof params === 'string' && params.length <= 4096) return params;
      }
    }
  }
  return null;
}

function panelSegments(response: Row, videoId: string): Segment[] {
  const panel = row(row(response.content).engagementPanelSectionListRenderer);
  const sections = row(row(panel.content).sectionListRenderer);
  if (sections.continuations) throw invalid();
  const result: Segment[] = [];
  for (const section of list(sections.contents)) {
    const group = row(section.itemSectionRenderer);
    if (group.continuations) throw invalid();
    // Some chapters (e.g. an end card) have only a heading and no spoken text.
    if (group.contents === undefined && row(group.header).macroMarkersPanelItemViewModel) continue;
    for (const entry of list(group.contents)) {
      const marker = row(entry.macroMarkersPanelItemViewModel);
      const item = row(row(marker.item).timelineItemViewModel);
      const endpoint = row(row(row(marker.onTap).innertubeCommand).watchEndpoint);
      if (endpoint.videoId !== videoId) throw changed();
      if (typeof endpoint.startTimeSeconds !== 'number') throw invalid();
      const text = list(item.contentItems).map(content => {
        const segment = row(content.transcriptSegmentViewModel);
        if (typeof segment.simpleText !== 'string') throw invalid();
        return segment.simpleText;
      }).join(' ');
      result.push({ startMs: Math.round(endpoint.startTimeSeconds * 1000), text });
    }
  }
  return result;
}

function captionTrack(tracks: Row[], videoId: string) {
  const candidates = tracks.map(entry => {
    const language = entry.languageCode;
    if (typeof language !== 'string' || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(language)) throw invalid();
    const kind = entry.kind === 'asr' ? 'auto' : 'manual';
    const track: VideoTrack = { id: kind + ':' + language, language, label: language, kind };
    const score = (/^zh(?:-|$)/i.test(language) ? 0 : 2) + (kind === 'auto' ? 1 : 0);
    return { track, score, baseUrl: entry.baseUrl };
  });
  const selected = candidates.sort((a, b) => a.score - b.score)[0]!;
  const url = URL.canParse(String(selected.baseUrl)) ? new URL(String(selected.baseUrl)) : null;
  if (!url || url.origin !== 'https://www.youtube.com' || url.username || url.password || url.hash
    || url.pathname !== '/api/timedtext' || url.href.length > 8192
    || url.searchParams.getAll('v').length !== 1 || url.searchParams.get('v') !== videoId
    || url.searchParams.get('lang') !== selected.track.language) {
    throw videoError('VIDEO_SUBTITLE_URL_DENIED', 'YouTube 字幕地址或视频编号不匹配，已停止读取。');
  }
  url.searchParams.set('fmt', 'json3');
  return { url: url.href, track: selected.track };
}

function captionSegments(response: Row): Segment[] {
  const segments: Segment[] = [];
  for (const event of list(response.events)) {
    if (!event.segs && event.id !== undefined) continue;
    const text = list(event.segs).map(segment => {
      if (typeof segment.utf8 !== 'string') throw invalid();
      return segment.utf8;
    }).join('').trim();
    if (!text) continue;
    const startMs = event.tStartMs;
    if (typeof startMs !== 'number') throw invalid();
    const duration = event.dDurationMs;
    segments.push({ startMs, text, ...(typeof duration === 'number' && duration > 0 ? { endMs: startMs + duration } : {}) });
  }
  return segments;
}

export async function readYouTubeTranscript(target: BoundVideoTarget, readText: ReadText): Promise<VideoResult> {
  const parsed = parseVideoUrl(target.url);
  if (parsed?.platform !== 'youtube') throw invalid();
  const html = await readText(videoPageUrl(parsed));
  const player = watchData(html, 'ytInitialPlayerResponse');
  const status = row(player.playabilityStatus).status;
  if (status && status !== 'OK') throw videoError('VIDEO_ACCESS_DENIED', 'YouTube 未开放此视频，请确认视频可公开播放。');
  const details = row(player.videoDetails);
  if (!details.videoId) throw invalid();
  if (details.videoId !== parsed.videoId) throw changed();
  if (details.isLive === true) throw videoError('VIDEO_LIVE', '直播尚未结束，请在回放的文字稿可用后再整理。');
  const duration = Number(details.lengthSeconds);
  if (!Number.isFinite(duration) || duration <= 0 || typeof details.title !== 'string' || !details.title.trim()) throw invalid();
  const video = { ...parsed, title: details.title, duration };
  const base = { version: 1, video, target, capturedAt: new Date().toISOString() };
  const data = watchData(html, 'ytInitialData');
  const current = row(row(data.currentVideoEndpoint).watchEndpoint).videoId;
  if (current && current !== parsed.videoId) throw changed();
  const params = panelParameters(data);
  const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([\w.-]{1,80})"/)?.[1];
  const captions = row(row(player.captions).playerCaptionsTracklistRenderer).captionTracks;
  const tracks = captions === undefined ? [] : list(captions);
  let segments: Segment[];
  let track: VideoTrack;
  if (params && clientVersion) {
    const client = { clientName: 'WEB', clientVersion, hl: 'zh-CN' };
    const body = JSON.stringify({ context: { client }, panelId, params });
    const text = await readText('https://www.youtube.com/youtubei/v1/get_panel?prettyPrint=false', body);
    segments = panelSegments(parseObject(text), parsed.videoId);
    track = { id: 'youtube-transcript', language: 'und', label: '平台文字稿', kind: 'transcript' };
  } else if (tracks.length) {
    const selected = captionTrack(tracks, parsed.videoId);
    track = selected.track;
    segments = captionSegments(parseObject(await readText(selected.url)));
  } else {
    if (params || !Array.isArray(data.engagementPanels) || (player.captions && !Array.isArray(captions))) throw invalid();
    return validateVideoResult({ ...base, kind: 'unavailable', reason: 'no-subtitles' });
  }

  const cues = normalizeVideoCues(segments.map((segment, index) => ({
    ...segment, endMs: segment.endMs ?? segments[index + 1]?.startMs ?? duration * 1000,
  })), duration);
  if (!cues.length) return validateVideoResult({ ...base, kind: 'unavailable', reason: 'empty-subtitles' });
  if (cues.every(cue => /^(?:\[(?:music|applause|silence|音乐|掌声|音效)\]|[♪♫♬\s]+)$/i.test(cue.text))) {
    return validateVideoResult({ ...base, kind: 'unavailable', reason: 'non-speech' });
  }
  return validateVideoResult({ ...base, kind: 'ready', cues, track });
}
