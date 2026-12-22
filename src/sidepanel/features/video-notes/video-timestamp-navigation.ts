import type { Conversation, ImageAttachment, Message } from '../../../types/domain.ts';
import type { VideoTarget, VideoTranscript } from './video-request.ts';

type NavigationPorts = {
  root: HTMLElement;
  getConversation(): Conversation | null | undefined;
  getPlaybackTarget?: () => VideoTarget | null | undefined;
  connect: Parameters<typeof navigateVideoTimestamp>[0];
  onNotice?: (message: string, level?: 'error') => void;
  navigate?: typeof navigateVideoTimestamp;
};
type NavigationEntry = { conversation: Conversation; message: Message; runId?: string; action: 'seek' | 'open'; target: VideoTarget; controller: AbortController };

import { videoTranscriptForMessage } from './video-notes-presentation.ts';
import { videoEpisodeTimeForLink, videoTimeForLink } from './video-timestamps.ts';
import { isMultiVideoTranscript, videoTimestamp, videoDisplayTitle } from './video-request.ts';
import { matchesVideoPage } from './video-navigation-request.ts';
import { navigateVideoTimestamp } from './video-navigation-client.ts';

const TRANSCRIPT_UNAVAILABLE = '这条笔记的字幕记录不可用，暂时无法控制播放进度。';

/** Owns user clicks only, never conversation generation or persistence. */
export function createVideoTimestampNavigation({ root, getConversation, getPlaybackTarget = () => null, connect,
  onNotice = () => {}, navigate = navigateVideoTimestamp }: NavigationPorts) {
  let pending: NavigationEntry | null = null, disposed = false;
  const current = (entry: NavigationEntry) => {
    const page = entry.action === 'seek' ? getPlaybackTarget() : null;
    return !disposed && getConversation() === entry.conversation
      && (entry.action !== 'seek' || (page?.tabId === entry.target.tabId && page?.url === entry.target.url))
      && entry.conversation.messages.some(message => message === entry.message && message.runId === entry.runId);
  };
  function sync() {
    if (pending && !current(pending)) { pending.controller.abort(); pending = null; }
  }
  async function click(event: MouseEvent) {
    if (disposed || event.defaultPrevented || event.button > 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return false;
    const link = (event.target as Element).closest('a');
    const control = link || (event.target as Element).closest<HTMLElement>('[data-action="seek-video-frame"]');
    if (!control || !root.contains(control) || (link && !link.closest('[data-message-content], .video-notes-source-details'))) return false;
    const conversation = getConversation();
    const id = control.closest<HTMLElement>('[data-message-id]')?.dataset.messageId;
    const message = conversation?.messages.find(item => item.id === id);
    const transcript = videoTranscriptForMessage(message, conversation?.messages);
    const multi = isMultiVideoTranscript(transcript);
    let episodeMatch: ReturnType<typeof videoEpisodeTimeForLink> | undefined, startMs: number | null, title: boolean | null = false;
    if (link) {
      episodeMatch = multi ? videoEpisodeTimeForLink(transcript, link.href, link.textContent!) : null;
      startMs = transcript ? (multi ? episodeMatch?.startMs ?? null : videoTimeForLink(transcript, link.href, link.textContent!)) : null;
      title = transcript && matchesVideoPage(link.href, transcript.video)
        && [videoDisplayTitle(transcript.video), transcript.video.title, '原视频'].includes(link.textContent!.trim());
      if (startMs === null && !title) {
        // A missing old snapshot must not turn a time-control click into a link
        // navigation. Keep ordinary links and title links usable.
        if (message?.videoNotesVersion === 1 && /^\[(?:P\d+\s+)?(?:\d{2,}:)?\d{2}:\d{2}\]$/.test(link.textContent!)) {
          event.preventDefault(); onNotice(TRANSCRIPT_UNAVAILABLE, 'error'); return true;
        }
        return false;
      }
    } else {
      const illustrationId = control.closest<HTMLElement>('[data-illustration-id]')?.dataset.illustrationId;
      if (!id || !illustrationId || !Array.isArray(message?.attachments)) return false;
      const attachment = message.attachments.find((item): item is ImageAttachment => (item?.id === illustrationId && item.type === 'image' && item.videoFrame) as unknown as boolean);
      if (!attachment) return false;
      const { time } = attachment.videoFrame!;
      startMs = Number.isFinite(time) && time >= 0 ? Math.round(time * 1000) : null;
      if (!transcript || multi || startMs === null || startMs >= transcript.video.duration * 1000) {
        event.preventDefault(); onNotice(TRANSCRIPT_UNAVAILABLE, 'error'); return true;
      }
    }
    event.preventDefault(); sync();
    if (pending) return true;
    const action = title ? 'open' : 'seek';
    let source: VideoTranscript | null | undefined = transcript;
    if (multi) {
      source = title ? transcript.episodes.find(ep => ep.video.part === transcript.video.part) : episodeMatch?.episode;
      if (!source) { onNotice('这条笔记缺少对应分集的资料，暂时无法定位。', 'error'); return true; }
    }
    const page = getPlaybackTarget();
    const matchingPage = page && matchesVideoPage(page.url, source!.video);
    if (action === 'seek' && !matchingPage) {
      if (source!.video.platform === 'youtube') {
        onNotice('请先点击笔记标题回到对应的 YouTube 视频，再点击时间码。');
        return true;
      }
      onNotice((multi ? '请先打开原视频并切到第 ' : '请先点击笔记标题，回到这个视频的第 ') + source!.video.part + ' 集，再调整播放进度。'); return true;
    }
    const target = { ...(matchingPage ? page : source!.target) };
    const entry: NavigationEntry = { conversation: conversation!, message: message!, runId: message!.runId, action, target, controller: new AbortController() };
    pending = entry;
    try {
      const result = await navigate(connect, { version: 1, action, target, video: source!.video as Parameters<typeof navigateVideoTimestamp>[1]['video'],
        ...(action === 'seek' ? { startMs: startMs! } : {}), conversationId: conversation!.id, messageId: message!.id, turnId: message!.turnId }, { signal: entry.controller.signal });
      if (current(entry) && pending === entry) onNotice(action === 'seek' ? '已定位到 ' + videoTimestamp(startMs!)
        : result.outcome === 'focused' ? '已切回对应视频，播放进度保持不变' : '已打开对应视频');
    } catch (error) {
      if (current(entry) && pending === entry && !entry.controller.signal.aborted) onNotice((error as Error).message || '视频定位失败，请核对原视频。', 'error');
    } finally { if (pending === entry) pending = null; }
    return true;
  }
  const listener = (event: MouseEvent) => { void click(event); };
  root.addEventListener('click', listener);
  return Object.freeze({ click, sync, dispose() {
    if (disposed) return;
    disposed = true; pending?.controller.abort(); pending = null; root.removeEventListener('click', listener);
  } });
}
