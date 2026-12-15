import type { Conversation, Message } from '../../../types/domain.ts';
import type { PluginActiveContext, PluginEffectScope } from '../../../types/plugin-sdk.ts';

type Register = PluginActiveContext['chat']['registerMessageBlock'];
type Render = Parameters<Register>[1];

const OPENING_FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`~]+)[ \t]*$/;
const OTHER_BACKTICK_FENCE = /^( {0,3})(`{3,})[^`]*$/;
const OTHER_TILDE_FENCE = /^( {0,3})(~{3,}).*$/;
const CLOSING_FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*$/;

/** Verify a DOM code block came from a genuine fenced plugin block in content. */
export function hasOriginalPluginFence(content: string, infoTag: string, source: string): boolean {
  if (!content || !infoTag) return false;
  const normalizedSource = source.replace(/\r\n?/g, '\n');
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  let active: { indent: number; char: string; len: number; matching: boolean; body: string[] } | undefined;
  const matchesBody = (bodyLines: string[]) => {
    const body = bodyLines.join('\n');
    return body === normalizedSource || `${body}\n` === normalizedSource;
  };
  for (const line of lines) {
    if (active) {
      const close = CLOSING_FENCE.exec(line);
      if (close && close[2]![0] === active.char && close[2]!.length >= active.len) {
        if (active.matching && matchesBody(active.body)) return true;
        active = undefined;
        continue;
      }
      if (active.matching) {
        let strip = 0;
        while (strip < active.indent && line[strip] === ' ') strip++;
        active.body.push(line.slice(strip));
      }
      continue;
    }
    const open = OPENING_FENCE.exec(line);
    if (open && open[3] === infoTag) {
      active = { indent: open[1]!.length, char: open[2]![0]!, len: open[2]!.length, matching: true, body: [] };
      continue;
    }
    const other = OTHER_BACKTICK_FENCE.exec(line) ?? OTHER_TILDE_FENCE.exec(line);
    if (other) {
      active = { indent: other[1]!.length, char: other[2]![0]!, len: other[2]!.length, matching: false, body: [] };
    }
  }
  return Boolean(active?.matching && matchesBody(active.body));
}

/** Only a matching, completed turn may contribute a block. Keep the original
 * Markdown available even when rendering fails or the plugin goes away. */
export function replyBlockOwner(id: string, conversation: Conversation, index: number) {
  const reply = conversation.messages[index], user = conversation.messages[index - 1];
  if (!reply || reply.role !== 'assistant' || reply.pluginId !== id || reply.status !== 'complete'
    || !reply.turnId || !reply.runId || reply.runId !== reply.terminalRunId
    || user?.role !== 'user' || user.pluginId !== id || user.turnId !== reply.turnId) return;
  return JSON.stringify([conversation.id, user.id, reply.id, reply.turnId, reply.runId]);
}

export function createMessageBlocks(id: string, scope: PluginEffectScope) {
  const renderers = new Map<string, Render>();
  type Mount = { child: PluginEffectScope; owner: string; source: string; root: HTMLElement; render: Render };
  const mounts = new Map<HTMLElement, Mount>();
  const register: Register = (name, render) => {
    scope.signal.throwIfAborted();
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(name) || typeof render !== 'function' || renderers.has(name) || renderers.size >= 8) {
      throw new Error('工作台消息块名称无效、重复或超过上限。');
    }
    renderers.set(name, render);
    return () => {
      if (renderers.get(name) !== render) return;
      renderers.delete(name);
      for (const mounted of mounts.values()) if (mounted.render === render) void mounted.child.dispose();
    };
  };
  scope.onDispose(() => renderers.clear());

  function sync(container: HTMLElement, conversation?: Conversation | null) {
    if (scope.signal.aborted || !renderers.size) return;
    const seen = new Set<HTMLElement>();
    const messages = new Map<string, { message: Message; owner: string }>();
    conversation?.messages.forEach((message, index) => {
      const owner = replyBlockOwner(id, conversation, index);
      if (owner) messages.set(message.id, { message, owner });
    });
    for (const article of container.children) {
      const entry = messages.get((article as HTMLElement).dataset.messageId ?? '');
      if (!entry || !entry.message.content?.includes('unk-plugin:')) continue;
      for (const code of article.querySelectorAll<HTMLElement>(':scope > [data-message-content] .message-code-block > pre > code')) {
        const prefix = `language-unk-plugin:${id}:`;
        const label = Array.from(code.classList).find(token => token.startsWith(prefix));
        const render = label && renderers.get(label.slice(prefix.length));
        const source = code.textContent ?? '';
        const wrapper = code.closest<HTMLElement>('.message-code-block');
        if (!render || !source.trim() || source.length > 16_001 || !wrapper || seen.size >= 20) continue;
        if (!hasOriginalPluginFence(entry.message.content, label.slice(9), source)) continue;
        seen.add(code);
        const prior = mounts.get(code);
        if (prior && prior.owner === entry.owner && prior.source === source && prior.root.parentNode === wrapper.parentNode) continue;
        void prior?.child.dispose();
        const child = scope.fork('reply-block');
        const root = code.ownerDocument.createElement('div');
        root.className = 'unk-plugin-root';
        root.dataset.pluginDecoration = 'true';
        root.dataset.pluginId = id;
        child.onDispose(() => { root.remove(); mounts.delete(code); });
        try {
          render(root, source.trim(), child);
          if (child.signal.aborted || !root.childElementCount) { void child.dispose(); continue; }
          wrapper.before(root);
          mounts.set(code, { child, owner: entry.owner, source, root, render });
        } catch { void child.dispose(); }
      }
    }
    for (const [code, mounted] of mounts) if (!seen.has(code)) void mounted.child.dispose();
  }
  return { register, sync };
}
