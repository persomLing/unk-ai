import type { Message } from '../../../types/domain.ts';

type WindowMessage = Pick<Message, 'id' | 'role'>;
type WindowConversation<T extends WindowMessage = WindowMessage> = { id?: string; messages?: T[] };
export type TurnSpan = { startIndex: number; endIndex: number; userId: string; messageIds: string[] };

export const INITIAL_TURN_WINDOW = 5;
export const TURN_LOAD_BATCH = 5;
export const MAX_RENDERED_TURNS = 10;

/** Group conversation messages by user question turn while keeping any leading non-user items. */
export function groupConversationTurns(messages: WindowMessage[] | null | undefined): TurnSpan[] {
  const list = Array.isArray(messages) ? messages : [];
  const turns: TurnSpan[] = [];
  let current: TurnSpan | null = null;
  for (let index = 0; index < list.length; index += 1) {
    const message = list[index];
    if (!message) continue;
    if (message.role === 'user') {
      current = {
        startIndex: index,
        endIndex: index + 1,
        userId: message.id,
        messageIds: [message.id],
      };
      turns.push(current);
      continue;
    }
    if (!current) {
      current = {
        startIndex: index,
        endIndex: index + 1,
        userId: message.id,
        messageIds: [message.id],
      };
      turns.push(current);
      continue;
    }
    current.endIndex = index + 1;
    current.messageIds.push(message.id);
  }
  return turns;
}

/** Sliding-window turn controller for lazy-loading long conversations without huge DOM scrollbars. */
export function createMessageWindow({
  initialTurns = INITIAL_TURN_WINDOW,
  batchTurns = TURN_LOAD_BATCH,
  maxTurns = MAX_RENDERED_TURNS,
} = {}) {
  let conversationId: string | null = null;
  let startTurn = 0;
  let endTurn = 0;
  let totalTurns = 0;
  let turns: TurnSpan[] = [];

  function snapshot() {
    const startMessageIndex = startTurn < endTurn && turns[startTurn] ? turns[startTurn]!.startIndex : 0;
    const endMessageIndex = startTurn < endTurn && turns[endTurn - 1] ? turns[endTurn - 1]!.endIndex : 0;
    return {
      conversationId,
      totalTurns,
      startTurn,
      endTurn,
      renderedTurns: Math.max(0, endTurn - startTurn),
      olderCount: startTurn,
      newerCount: Math.max(0, totalTurns - endTurn),
      hasOlder: startTurn > 0,
      hasNewer: endTurn < totalTurns,
      startMessageIndex,
      endMessageIndex,
    };
  }

  function sync(conversation: WindowConversation | null | undefined) {
    const nextTurns = groupConversationTurns(conversation?.messages);
    const nextId = conversation?.id || null;
    if (!nextId || !nextTurns.length) {
      conversationId = nextId;
      startTurn = 0;
      endTurn = 0;
      totalTurns = 0;
      turns = [];
      return snapshot();
    }
    if (nextId !== conversationId) {
      conversationId = nextId;
      endTurn = nextTurns.length;
      startTurn = Math.max(0, endTurn - initialTurns);
    } else {
      const wasAtTail = endTurn === totalTurns;
      if (nextTurns.length > totalTurns && wasAtTail) {
        endTurn = nextTurns.length;
        if (endTurn - startTurn > maxTurns) startTurn = endTurn - maxTurns;
      } else if (nextTurns.length < totalTurns) {
        endTurn = Math.min(endTurn, nextTurns.length);
        startTurn = Math.min(startTurn, endTurn);
        const minNeeded = Math.min(initialTurns, nextTurns.length);
        if (endTurn - startTurn < minNeeded) startTurn = Math.max(0, endTurn - minNeeded);
        if (endTurn - startTurn < minNeeded) endTurn = Math.min(nextTurns.length, startTurn + minNeeded);
      }
      startTurn = Math.max(0, Math.min(startTurn, nextTurns.length));
      endTurn = Math.max(startTurn, Math.min(endTurn, nextTurns.length));
    }
    turns = nextTurns;
    totalTurns = nextTurns.length;
    return snapshot();
  }

  function sliceMessages<T extends WindowMessage>(conversation: WindowConversation<T> | null | undefined) {
    const snap = sync(conversation);
    const list = Array.isArray(conversation?.messages) ? conversation.messages : [];
    const items = [];
    for (let index = snap.startMessageIndex; index < snap.endMessageIndex; index += 1) {
      if (list[index]) items.push({ index, message: list[index]! });
    }
    return { snapshot: snap, items };
  }

  function loadOlder(conversation: WindowConversation | null | undefined) {
    sync(conversation);
    if (startTurn <= 0) return { changed: false, trimmedNewer: false, snapshot: snapshot() };
    const nextStart = Math.max(0, startTurn - batchTurns);
    const trimmedNewer = endTurn - nextStart > maxTurns;
    const nextEnd = trimmedNewer ? Math.min(totalTurns, nextStart + maxTurns) : endTurn;
    startTurn = nextStart;
    endTurn = nextEnd;
    return { changed: true, trimmedNewer, snapshot: snapshot() };
  }

  function loadNewer(conversation: WindowConversation | null | undefined) {
    sync(conversation);
    if (endTurn >= totalTurns) return { changed: false, trimmedOlder: false, snapshot: snapshot() };
    const nextEnd = Math.min(totalTurns, endTurn + batchTurns);
    const trimmedOlder = nextEnd - startTurn > maxTurns;
    const nextStart = trimmedOlder ? Math.max(0, nextEnd - maxTurns) : startTurn;
    startTurn = nextStart;
    endTurn = nextEnd;
    return { changed: true, trimmedOlder, snapshot: snapshot() };
  }

  function focusMessage(conversation: WindowConversation | null | undefined, messageId: string) {
    sync(conversation);
    const turnIndex = turns.findIndex(turn => turn.messageIds.includes(messageId));
    if (turnIndex < 0) return { found: false, changed: false, snapshot: snapshot() };
    if (turnIndex >= startTurn && turnIndex < endTurn) {
      return { found: true, changed: false, snapshot: snapshot() };
    }
    const desiredStart = turnIndex === 0
      ? 0
      : Math.max(0, Math.min(turnIndex - 1, totalTurns - initialTurns));
    startTurn = desiredStart;
    endTurn = Math.min(totalTurns, desiredStart + initialTurns);
    return { found: true, changed: true, snapshot: snapshot() };
  }

  function snapToLatest(conversation: WindowConversation | null | undefined) {
    sync(conversation);
    const nextEnd = totalTurns;
    const nextStart = Math.max(0, nextEnd - initialTurns);
    const changed = nextStart !== startTurn || nextEnd !== endTurn;
    startTurn = nextStart;
    endTurn = nextEnd;
    return { changed, snapshot: snapshot() };
  }

  return Object.freeze({
    sync,
    sliceMessages,
    loadOlder,
    loadNewer,
    focusMessage,
    snapToLatest,
    current: () => snapshot(),
  });
}
