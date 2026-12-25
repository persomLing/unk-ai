/** Each block contains one root. A group owns its own keyed list of visible rows. */
export interface HistoryBlock {
  key: string;
  html: string;
  rows?: HistoryBlock[];
  expanded?: boolean;
}

interface Mounted {
  node: HTMLElement;
  html: string;
  children?: Map<string, Mounted>;
}

export function createHistoryList(list: HTMLElement) {
  const mounted = new Map<string, Mounted>();
  const parser = list.ownerDocument.createElement('div');

  function patch(parent: HTMLElement, previous: Map<string, Mounted>, blocks: HistoryBlock[]) {
    const keys = new Set(blocks.map(block => block.key));
    for (const [key, item] of previous) {
      if (!keys.has(key)) {
        item.node.remove();
        previous.delete(key);
      }
    }
    for (const [index, block] of blocks.entries()) {
      let item = previous.get(block.key);
      if (!item || item.html !== block.html) {
        parser.innerHTML = block.html;
        const node = parser.firstElementChild as HTMLElement;
        item?.node.remove();
        item = { node, html: block.html, children: item?.children };
        previous.set(block.key, item);
      }
      if (block.rows) {
        const body = item.node.querySelector<HTMLElement>('[data-history-rows]')!;
        if (block.expanded !== undefined) {
          const toggle = item.node.querySelector('[aria-expanded]');
          if (toggle && toggle.getAttribute('aria-expanded') !== String(block.expanded)) {
            toggle.setAttribute('aria-expanded', String(block.expanded));
          }
          body.hidden = !block.expanded;
        }
        patch(body, item.children ??= new Map(), block.rows);
      }
      if (parent.children[index] !== item.node) parent.insertBefore(item.node, parent.children[index] ?? null);
    }
  }
  return (blocks: HistoryBlock[]) => patch(list, mounted, blocks);
}
