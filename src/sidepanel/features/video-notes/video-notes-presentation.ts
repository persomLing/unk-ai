import type { Attachment, Message } from '../../../types/domain.ts';

import { assertPageTarget } from '../../../utils/page-target.ts';
import { captureVideoRequest, isMultiVideoTranscript, selectedVideoTranscript, videoCaptionTitle,
  validateVideoResult, validateVideoBundleResult } from './video-request.ts';
import { appendVideoNotesScope, upgradeVideoAnswer, videoNotesScope } from './transcript-context.ts';

export function videoTranscriptForMessage(message: Message | null | undefined, messages: readonly Message[] | null | undefined) {
  if (message?.role !== 'assistant' || message.videoNotesVersion !== 1) return null;
  const index = (messages || []).findIndex(item => item.id === message.id);
  const user = index > 0 ? messages![index - 1] : null;
  if (user?.role !== 'user' || (message.turnId && message.turnId !== user.turnId)) return null;
  try {
    const request = captureVideoRequest(user.pageCommand);
    if (request.rejectionReason) return null;
    const transcript = selectedVideoTranscript(user.attachments);
    if (!transcript) return null;
    assertPageTarget(request.target, transcript.target);
    if (isMultiVideoTranscript(transcript) && JSON.stringify(request.parts) !== JSON.stringify(transcript.video.parts)) return null;
    return transcript;
  } catch { return null; } // An old/corrupt snapshot must not break message display.
}

export function videoAttachmentName(attachment: Attachment | null | undefined) {
  if (attachment?.type === 'video-transcript') {
    try {
      if (isMultiVideoTranscript(attachment.videoTranscript)) {
        const bundle = validateVideoBundleResult(attachment.videoTranscript);
        return videoCaptionTitle(bundle.video, 'multi');
      }
      const transcript = validateVideoResult(attachment.videoTranscript);
      return videoCaptionTitle(transcript.video, transcript.track!.kind);
    } catch {}
  }
  return attachment?.name;
}

/** Project saved metadata into the view/copy/export without rewriting history. */
export function presentVideoNotesMessage(message: Message, messages: readonly Message[] | null | undefined, { includeScope = false } = {}) {
  const transcript = videoTranscriptForMessage(message, messages);
  if (!transcript) return message;
  const { videoNotesContext: info } = message;
  const multi = isMultiVideoTranscript(transcript);
  const scope = message.videoNotesOutcome === 'notes' && (info?.version === 1 || multi)
    ? videoNotesScope(transcript, info || {}) : null;
  const content = upgradeVideoAnswer(transcript, message.content);
  return { ...message, content: scope && includeScope ? appendVideoNotesScope(content, scope) : content,
    ...(scope && !includeScope ? { videoNotesScope: scope } : {}),
    ...(Array.isArray(message.sources) ? { sources: message.sources.map(source =>
      source.kind === 'video-transcript' && source.url === transcript.target.url
        ? { ...source, title: videoCaptionTitle(transcript.video, multi ? 'multi' : transcript.track!.kind) } : source) } : {}) };
}
