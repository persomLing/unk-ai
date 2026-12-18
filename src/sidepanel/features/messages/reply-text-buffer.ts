import type { Conversation, Message } from '../../../types/domain.ts';

type ReplyMessage = Pick<Message, 'id' | 'runId' | 'role' | 'status' | 'content'>;
type ReplyConversation = Pick<Conversation, 'id' | 'messages'>;

interface BufferedReply {
  conversationId: string;
  messageId: string;
  runId: string;
  visible: string;
  target: string;
  batchStart: number;
  deadline: number;
  nextPaint: number;
}

const PAINT_INTERVAL_MS = 32;
const CATCH_UP_MS = 224;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Owns the visible prefix of one reply in a view. The message keeps its full text. */
export function createReplyTextBuffer({
  view, getConversation, paint, isVisible = () => true,
}: {
  view: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame' | 'matchMedia' | 'performance'>;
  getConversation: () => ReplyConversation | null | undefined;
  paint: (messageId: string) => void;
  isVisible?: () => boolean;
}) {
  const reducedMotion = view.matchMedia('(prefers-reduced-motion: reduce)');
  let current: BufferedReply | null = null;
  let frame: number | null = null;

  function cancelFrame() {
    if (frame !== null) view.cancelAnimationFrame(frame);
    frame = null;
  }

  function reset() {
    cancelFrame();
    current = null;
  }

  function schedule(reply: BufferedReply) {
    if (frame !== null) return;
    const scheduled = view.requestAnimationFrame(now => {
      if (current !== reply || frame !== scheduled) return;
      frame = null;
      const conversation = getConversation();
      const message = conversation?.id === reply.conversationId
        ? conversation.messages.find(item => item.id === reply.messageId && item.runId === reply.runId)
        : null;
      if (!message || !isVisible()) { reset(); return; }
      if (message.status === 'streaming' && !reducedMotion.matches && now < Math.min(reply.nextPaint, reply.deadline)) {
        schedule(reply);
        return;
      }
      paint(message.id);
    });
    frame = scheduled;
  }

  function display(conversationId: string, message: ReplyMessage, immediate = false): string | undefined {
    const full = message.content;
    if (message.role !== 'assistant' || message.status !== 'streaming' || !message.runId) {
      if (current?.conversationId === conversationId && current.messageId === message.id) reset();
      return full;
    }

    if (current?.conversationId !== conversationId || current.messageId !== message.id || current.runId !== message.runId) {
      reset();
      current = {
        conversationId, messageId: message.id, runId: message.runId,
        visible: '', target: '', batchStart: 0, deadline: 0, nextPaint: 0,
      };
    }
    const reply = current;
    // A provider can split a UTF-16 surrogate pair across chunks.
    const target = (full || '').replace(/[\uD800-\uDBFF]$/u, '');
    if (immediate || reducedMotion.matches || !isVisible() || !target.startsWith(reply.target)) {
      cancelFrame();
      reply.visible = reply.target = target;
      reply.nextPaint = 0;
      return full;
    }

    const now = view.performance.now();
    if (reply.visible === reply.target && target !== reply.target) {
      reply.batchStart = reply.visible.length;
      reply.deadline = now + CATCH_UP_MS;
    }
    reply.target = target;
    if (reply.visible !== target && (now >= reply.nextPaint || now >= reply.deadline)) {
      const pending = target.slice(reply.visible.length);
      const elapsed = CATCH_UP_MS - (reply.deadline - now);
      const fraction = Math.min(1, (elapsed + PAINT_INTERVAL_MS) / (CATCH_UP_MS + PAINT_INTERVAL_MS));
      const offset = reply.batchStart + Math.ceil((target.length - reply.batchStart) * fraction);
      const length = Math.min(pending.length, Math.max(3, offset - reply.visible.length));
      const last = graphemes.segment(pending).containing(length - 1);
      reply.visible += pending.slice(0, last ? last.index + last.segment.length : length);
      reply.nextPaint = now + PAINT_INTERVAL_MS;
    }
    if (reply.visible !== target) schedule(reply);
    else cancelFrame();
    return reply.visible;
  }

  return { display, reset };
}
