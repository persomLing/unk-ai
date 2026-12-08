type SourceSelection = Extract<NonNullable<ReturnType<typeof normalizeConversationSelection>>, { sourceVersion: 1 }>;
type SelectionInput = Parameters<typeof normalizeConversationSelection>[0];
type AnchorRect = Partial<DOMRectReadOnly> | null;
type SelectionResult = true | false | { accepted: boolean; reason?: string };
interface FollowUpChat {
  acceptSelection(source: SourceSelection, anchorRect?: AnchorRect): SelectionResult;
  setHostVisible(visible: boolean): unknown;
}
interface SessionOptions<T extends FollowUpChat> {
  getConversationId?: () => string | null | undefined;
  createChat?: (source: SourceSelection, anchorRect?: AnchorRect) => T | null | undefined;
}

import { normalizeConversationSelection } from '../../../utils/selection.ts';

const rejected = <T extends FollowUpChat>(reason: string, chat: T | null = null, reused = false) => ({ chat, reused, accepted: false, reason });

/** Keep one follow-up per source conversation and show only the active source. */
export function createSelectionChatSessions<T extends FollowUpChat>({ getConversationId, createChat }: SessionOptions<T> = {}) {
  if (typeof getConversationId !== 'function' || typeof createChat !== 'function') {
    throw new TypeError('追问会话需要主对话来源与窗口工厂。');
  }
  const sessions = new Map<string, T>();
  const opening = new Set<string>();
  let activeConversationId: string | null = null;
  let syncing = false;
  let disposed = false;

  function setVisible(chat: T, visible: boolean): boolean {
    try { chat.setHostVisible(visible); return true; }
    catch { return false; }
  }

  function syncConversation(currentId: string | null | undefined) {
    if (disposed) return false;
    activeConversationId = currentId || null;
    if (syncing) return false;
    syncing = true;
    try {
      let nextId: string | null;
      let visible = true;
      do {
        nextId = activeConversationId;
        // Hide every other host before restoring the current host. A view
        // callback may synchronously select a newer host or close a window.
        for (const [originId, chat] of sessions) {
          if (disposed || activeConversationId !== nextId) break;
          if (originId !== nextId) setVisible(chat, false);
        }
        if (disposed || activeConversationId !== nextId) continue;
        const active = nextId ? sessions.get(nextId) : undefined;
        visible = !active || setVisible(active, true);
      } while (!disposed && activeConversationId !== nextId);
      return !disposed && visible;
    } finally { syncing = false; }
  }

  function open(selection: SelectionInput, anchorRect?: AnchorRect) {
    if (disposed) return rejected('disposed');
    let currentId;
    try { currentId = getConversationId!(); } catch { return rejected('conversation-unavailable'); }
    if (typeof currentId !== 'string' || !currentId) {
      syncConversation(null);
      return rejected('conversation-unavailable');
    }
    if (syncing || opening.has(currentId)) return rejected('open-pending');
    opening.add(currentId);
    try {
      const visible = syncConversation(currentId);
      if (disposed) return rejected('disposed');
      let source;
      try { source = normalizeConversationSelection(selection); } catch { return rejected('invalid-selection'); }
      if (!source || source.sourceVersion !== 1) return rejected('invalid-selection');
      if (source.conversationId !== currentId || activeConversationId !== currentId) return rejected('source-mismatch');

      let chat = sessions.get(currentId);
      if (chat) {
        if (!visible) return rejected('visibility-update-failed', chat, true);
        try {
          const result = chat.acceptSelection(source, anchorRect);
          if (result === true || (result && typeof result === 'object' && result.accepted === true)) {
            return { chat, reused: true, accepted: true };
          }
          const reason = result && typeof result === 'object' ? result.reason : '';
          return rejected(typeof reason === 'string' && reason ? reason : 'selection-rejected', chat, true);
        } catch { return rejected('accept-failed', chat, true); }
      }

      try { chat = createChat!(source, anchorRect) ?? undefined; } catch { return rejected('create-failed'); }
      if (disposed) return rejected('disposed');
      if (!chat || typeof chat.acceptSelection !== 'function' || typeof chat.setHostVisible !== 'function') {
        return rejected('invalid-chat');
      }
      sessions.set(currentId, chat);
      if (!setVisible(chat, activeConversationId === currentId)) return rejected('visibility-update-failed', chat);
      if (disposed) return rejected('disposed');
      if (sessions.get(currentId) !== chat) return rejected('selection-rejected');
      return { chat, reused: false, accepted: true };
    } finally { opening.delete(currentId); }
  }

  function forget(chat: T): boolean {
    for (const [originId, owner] of sessions) {
      if (owner === chat) return sessions.delete(originId);
    }
    return false;
  }

  return Object.freeze({ open, syncConversation, forget, dispose() {
    if (disposed) return;
    disposed = true;
    activeConversationId = null;
    sessions.clear();
    opening.clear();
  } });
}
