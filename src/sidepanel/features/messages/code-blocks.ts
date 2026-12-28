interface CodeCopyOptions {
  writeText: (text: string) => unknown;
  notify: (message: string, kind: 'error') => unknown;
}

import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { icon } from '../../icons.ts';
import { showCopied } from './copy-feedback.ts';

const pending = new WeakSet<HTMLButtonElement>();

function nextAdjacentElement(node: Element): Element | null {
  const siblings = node?.parentNode?.childNodes;
  if (!siblings) return node?.nextElementSibling || null;
  const list = [...siblings];
  const index = list.indexOf(node);
  if (index < 0) return null;
  for (let i = index + 1; i < list.length; i++) {
    const child = list[i]!;
    if (child.nodeType === 1) return child as Element;
    if (child.nodeType === 3 && /\S/.test(child.nodeValue ?? child.textContent ?? '')) return null;
  }
  return null;
}

export function decorateCodeBlocks(fragment: DocumentFragment | Element, { streaming = false } = {}): void {
  for (const code of fragment.querySelectorAll('pre > code')) {
    if (!code.textContent) continue;
    const pre = code.parentElement!;
    if (pre.closest?.('.mermaid-vis-source, .unk-chart-source, .svg-vis-source')) continue;
    const document = code.ownerDocument;
    const wrapper = document.createElement('div');
    wrapper.className = 'message-code-block';
    wrapper.dataset.language = /(?:^|\s)language-([\w.+#-]{1,32})(?:\s|$)/i.exec(code.className)?.[1] || '代码';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'message-code-copy';
    button.dataset.action = 'copy-code';
    if (streaming) {
      button.setAttribute('hidden', '');
      button.setAttribute('disabled', '');
    }
    button.title = '复制代码';
    button.setAttribute('aria-label', '复制代码');
    button.innerHTML = icon('copy');
    pre.replaceWith(wrapper);
    wrapper.append(pre, button);
    const next = nextAdjacentElement(wrapper);
    if (next?.classList?.contains('reading-code-source')) {
      pre.classList?.add('has-code-source');
      wrapper.append(next);
    }
  }
}

export async function copyCodeBlock(button: HTMLButtonElement, { writeText, notify }: CodeCopyOptions): Promise<void> {
  const code = button.parentElement?.querySelector(':scope > pre > code');
  const text = code?.textContent;
  if (!text || pending.has(button) || button.disabled || button.dataset?.copied === 'true') return;
  pending.add(button);
  try {
    await awaitWithTimeout(writeText(text), { timeoutMs: 3000, message: '复制等待超时，请检查剪贴板。' });
    if (!button.isConnected || button.closest('[inert]') || code!.textContent !== text) return;
    showCopied(button, { lock: true });
  } catch (error) {
    if (button.isConnected && !button.closest('[inert]')) notify((error as Error | null)?.name === 'TimeoutError' ? (error as Error).message : '复制失败，请手动选择代码。', 'error');
  } finally { pending.delete(button); }
}
