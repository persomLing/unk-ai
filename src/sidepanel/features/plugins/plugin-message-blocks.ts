import type { Conversation, Message } from '../../../types/domain.ts';
import type { PluginActiveContext, PluginEffectScope } from '../../../types/plugin-sdk.ts';
import { validPluginId } from './plugin-context.ts';

type Register = PluginActiveContext['chat']['registerMessageBlock'];
type Render = Parameters<Register>[1];
const BLOCK_NAME = /^[a-z][a-z0-9-]{0,47}$/;
const MAX_BLOCK_CHARS = 16_001;
const MAX_VISIBLE_BLOCKS = 20;
const renderedBlockScopes = new WeakMap<Element, PluginEffectScope>();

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

export function pluginReplyId(conversation: Conversation | null | undefined, index: number): string | undefined {
  const id = conversation?.messages[index]?.pluginId;
  if (conversation && validPluginId(id) && replyBlockOwner(id, conversation, index)) return id;
}

function pluginFence(code: HTMLElement, id: string, content: string) {
  const prefix = `language-unk-plugin:${id}:`;
  const label = [...code.classList].find(token => token.startsWith(prefix));
  const name = label?.slice(prefix.length);
  const source = code.textContent ?? '';
  if (!label || !name || !BLOCK_NAME.test(name) || source.length > MAX_BLOCK_CHARS || !source.trim()
    || !hasOriginalPluginFence(content, label.slice('language-'.length), source)) return null;
  return { name, source };
}

/** Give the original, inert Markdown code node a readable treatment in chat and export. */
export function decoratePluginBlockFallbacks(fragment: DocumentFragment | HTMLElement, content: string, id: string | undefined,
  { hasCodeWrapper = false } = {}) {
  if (!id || !content.includes(`unk-plugin:${id}:`)) return;
  let count = 0;
  for (const code of fragment.querySelectorAll<HTMLElement>('pre > code')) {
    if (count >= MAX_VISIBLE_BLOCKS) break;
    const pre = code.parentElement;
    if (!pre || !pluginFence(code, id, content)) continue;
    const document = code.ownerDocument;
    let card = hasCodeWrapper ? pre.parentElement : null;
    if (card?.classList.contains('plugin-block-fallback')) continue;
    if (!card?.classList.contains('message-code-block')) {
      card = document.createElement('div');
      pre.before(card);
      card.append(pre);
    }
    card.classList.add('plugin-block-fallback');
    const heading = document.createElement('div');
    heading.className = 'plugin-block-label';
    heading.dataset.pluginDecoration = 'true';
    heading.textContent = '工作台内容';
    pre.before(heading);
    count++;
  }
}

/** Release plugin-owned nodes before the host reconciles the Markdown subtree. */
export function disposeRenderedPluginBlocks(container: HTMLElement) {
  for (const root of container.querySelectorAll('[data-plugin-decoration="true"]')) {
    void renderedBlockScopes.get(root)?.dispose();
  }
}

export function createMessageBlocks(id: string, scope: PluginEffectScope) {
  type Registration = { render: Render };
  const renderers = new Map<string, Registration>();
  type BlockIdentity = { owner: string; source: string; wrapper: HTMLElement; registration: Registration };
  type Mount = BlockIdentity & { child: PluginEffectScope; root: HTMLElement };
  const mounts = new Map<HTMLElement, Mount>();
  const failed = new WeakMap<HTMLElement, BlockIdentity>();
  const register: Register = (name, render) => {
    scope.signal.throwIfAborted();
    if (!BLOCK_NAME.test(name) || typeof render !== 'function' || renderers.has(name) || renderers.size >= 8) {
      throw new Error('工作台消息块名称无效、重复或超过上限。');
    }
    const registration = { render };
    renderers.set(name, registration);
    return () => {
      if (renderers.get(name) !== registration) return;
      renderers.delete(name);
      for (const mounted of mounts.values()) if (mounted.registration === registration) void mounted.child.dispose();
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
        if (seen.size >= MAX_VISIBLE_BLOCKS) break;
        const fence = pluginFence(code, id, entry.message.content);
        if (!fence) continue;
        const { name, source } = fence;
        const registration = renderers.get(name);
        const wrapper = code.closest<HTMLElement>('.message-code-block');
        if (!registration || !wrapper) continue;
        seen.add(code);
        const sameBlock = (identity: BlockIdentity | undefined) => identity?.owner === entry.owner && identity.source === source
          && identity.registration === registration && identity.wrapper === wrapper;
        const prior = mounts.get(code);
        if (prior && sameBlock(prior) && prior.root.parentNode === wrapper.parentNode) continue;
        void prior?.child.dispose();
        if (sameBlock(failed.get(code))) continue;
        failed.delete(code);
        const child = scope.fork('reply-block');
        const root = code.ownerDocument.createElement('div');
        const identity = { owner: entry.owner, source, wrapper, registration };
        root.className = 'unk-plugin-root';
        root.dataset.pluginDecoration = 'true';
        root.dataset.pluginId = id;
        child.onDispose(() => {
          renderedBlockScopes.delete(root);
          root.remove();
          mounts.delete(code);
        });
        try {
          registration.render(root, source.trim(), child);
          if (child.signal.aborted || !root.childElementCount) {
            failed.set(code, identity);
            void child.dispose();
            continue;
          }
          renderedBlockScopes.set(root, child);
          wrapper.before(root);
          mounts.set(code, { ...identity, child, root });
        } catch {
          failed.set(code, identity);
          void child.dispose();
        }
      }
    }
    for (const [code, mounted] of mounts) if (!seen.has(code)) void mounted.child.dispose();
  }
  return { register, sync };
}
