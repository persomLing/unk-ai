import type { YouTubeFrameMedia } from '../sidepanel/features/video-notes/video-scan-protocol.ts';
import { captureYouTubeFrame, scanYouTubeFrames } from './youtube-frame-decoder.ts';
import type { FrameScanBlock, VideoDecoderRequest } from './video-frame-decoder.ts';

type DecoderStart = Omit<VideoDecoderRequest, 'signal' | 'fetcher' | 'media'> & { media: VideoDecoderRequest['media'] | YouTubeFrameMedia; type: 'scan' | 'still'; requestId: string };
type DecoderAck = { type: 'ack'; requestId: string; scannedMs: number };
type DecoderInput = DecoderStart | DecoderAck;
type DecoderResult =
  | { type: 'frame'; result: Awaited<ReturnType<typeof captureVideoStreamFrame>> }
  | ({ type: 'block'; width?: number; height?: number } & FrameScanBlock)
  | ({ type: 'done' } & Awaited<ReturnType<typeof scanVideoFrames>>)
  | { type: 'error'; code: string };

import { captureVideoStreamFrame, scanVideoFrames } from './video-frame-decoder.ts';
import { VIDEO_DECODER_PORT, bilibiliHostOrigin, isYouTubeFramePage, isScanToken } from '../sidepanel/features/video-notes/video-scan-protocol.ts';
import { awaitWithAbort } from '../utils/abortable.ts';

if (!globalThis.unkAiFrameDecoderInstalled && (bilibiliHostOrigin(location.href) || isYouTubeFramePage(location.href))) {
  globalThis.unkAiFrameDecoderInstalled = true;
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== VIDEO_DECODER_PORT || port.sender?.id !== chrome.runtime.id || port.sender?.tab) return;
    const controller = new AbortController(), { signal } = controller;
    const origin = location.origin;
    let requestId: string | undefined, awaiting: { cursor: number; resolve(): void } | null | undefined;
    const disconnected = () => { controller.abort(); port.onMessage.removeListener(message); };
    const message = (input: DecoderInput | null | undefined) => {
      if (requestId) {
        if (input?.requestId === requestId && input.type === 'ack' && input.scannedMs === awaiting?.cursor) awaiting!.resolve();
        return;
      }
      if (!['scan', 'still'].includes(input?.type!) || !isScanToken(input!.requestId)) { port.disconnect(); return; }
      requestId = input!.requestId;
      const send = (value: DecoderResult) => { signal.throwIfAborted(); port.postMessage({ requestId, ...value }); };
      const { type, media, durationMs, startMs } = input as DecoderStart;
      const youtube = 'platform' in media && media.platform === 'youtube';
      const validPage = () => location.origin === origin && (youtube
        ? location.href === media.url && isYouTubeFramePage(media.url, media.videoId)
        : Boolean(bilibiliHostOrigin(location.href)));
      if (!validPage()) { port.disconnect(); return; }
      const onBlock = async (block: FrameScanBlock) => {
        if (!validPage()) throw new Error('Video page changed');
        const ack = new Promise<void>(resolve => { awaiting = { cursor: block.scannedMs, resolve }; });
        send({ type: 'block', ...block, ...(youtube ? { width: media.width, height: media.height } : {}) });
        await awaitWithAbort(ack, signal);
        awaiting = null;
      };
      const run = async () => {
        const options = { durationMs, startMs, signal };
        if (type === 'still') {
          const result = 'platform' in media ? await captureYouTubeFrame({ ...options, media })
            : await captureVideoStreamFrame({ ...options, media });
          send({ type: 'frame', result });
        } else {
          const result = 'platform' in media ? await scanYouTubeFrames({ ...options, media }, onBlock)
            : await scanVideoFrames({ ...options, media, onBlock });
          send({ type: 'done', ...result });
        }
      };
      const pending = run();
      void pending.catch(error => {
        if (!signal.aborted) send({ type: 'error', code: error.code || 'VIDEO_DECODE_UNSUPPORTED' });
      }).catch(() => {});
    };
    port.onMessage.addListener(message);
    port.onDisconnect.addListener(disconnected);
  });
}
