const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;
const COMMENT_NODE = 8;

function syncAttributes(current: Element, next: Element): void {
  const nextNames = new Set(next.getAttributeNames?.() || []);
  for (const name of current.getAttributeNames?.() || []) {
    if (!nextNames.has(name)) current.removeAttribute?.(name);
  }
  for (const name of nextNames) {
    const value = next.getAttribute(name);
    if (current.getAttribute(name) !== value) current.setAttribute(name, value!);
  }
}

/** Patch a freshly rendered subtree into an existing one, reusing every
 * compatible node. Streaming markdown grows incrementally, so replacing the
 * whole message on each delta causes avoidable layout and paint churn. */
export function syncNode(current: Node | null | undefined, next: Node | null | undefined): boolean {
  if (!current || !next || current.nodeType !== next.nodeType) return false;
  if (current.nodeType === ELEMENT_NODE) {
    if (current.nodeName !== next.nodeName) return false;
    const currentMermaidPending = (current as Element).getAttribute('data-mermaid-pending');
    const nextMermaidPending = (next as Element).getAttribute('data-mermaid-pending');
    if ((currentMermaidPending !== null || nextMermaidPending !== null)
      && currentMermaidPending !== nextMermaidPending) return false;
    syncAttributes(current as Element, next as Element);
    syncChildren(current, next);
    return true;
  }
  if ([TEXT_NODE, CDATA_SECTION_NODE, COMMENT_NODE].includes(current.nodeType)) {
    const before = current.nodeValue;
    const after = next.nodeValue;
    if (before === after) return true;
    // Replacing a text node's whole value collapses live Ranges inside it.
    // A growing Markdown tail can keep the existing selection intact.
    if (current.nodeType === TEXT_NODE && before && after?.startsWith(before)
      && typeof (current as Text).appendData === 'function') {
      (current as Text).appendData(after.slice(before.length));
    } else {
      current.nodeValue = after;
    }
  }
  return true;
}

export function syncChildren(current: Node, next: Node, start: ChildNode | null = current.firstChild): void {
  let currentNode = start;
  let nextNode = next.firstChild;
  while (nextNode) {
    const following = nextNode.nextSibling;
    if (!currentNode) {
      current.appendChild(nextNode);
    } else {
      const followingCurrent = currentNode.nextSibling;
      if (syncNode(currentNode, nextNode)) {
        currentNode = followingCurrent;
      } else {
        current.replaceChild(nextNode, currentNode);
        currentNode = followingCurrent;
      }
    }
    nextNode = following;
  }
  while (currentNode) {
    const following = currentNode.nextSibling;
    currentNode.remove();
    currentNode = following;
  }
}
