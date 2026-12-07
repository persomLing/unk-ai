/** Source favicons are optional presentation; failure never changes evidence. */
export function createSourceIconFallback({ root = globalThis.document }: { root?: Document | Element } = {}) {
  const document = (root?.ownerDocument || root) as Document;
  let disposed = false;
  function update(image: unknown): void {
    if (disposed || !(image as HTMLImageElement | null | undefined)?.matches?.('img[data-source-favicon]')
      || (image as HTMLImageElement).isConnected === false || !root.contains(image as HTMLImageElement)) return;
    const fallback = (image as HTMLImageElement).parentElement?.querySelector<HTMLElement>('[data-source-favicon-fallback]');
    if (!fallback) return;
    const loaded = (image as HTMLImageElement).complete === true && (image as HTMLImageElement).naturalWidth > 0;
    (image as HTMLImageElement).hidden = !loaded;
    fallback.hidden = loaded;
  }
  function sync(container: Node = root): void {
    if (disposed) return;
    update(container);
    (container as ParentNode)?.querySelectorAll?.('img[data-source-favicon]').forEach(update);
  }
  const onResult = (event: Event) => update(event.target);
  root.addEventListener('load', onResult, true);
  root.addEventListener('error', onResult, true);
  const Observer = document.defaultView?.MutationObserver;
  const observer = Observer ? new Observer(records => {
    if (disposed) return;
    for (const record of records) {
      if (record.type === 'attributes') update(record.target);
      else record.addedNodes?.forEach(node => sync(node));
    }
  }) : null;
  observer?.observe((root as Document).documentElement || root, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  sync();
  return Object.freeze({ sync, dispose() {
    if (disposed) return;
    disposed = true;
    root.removeEventListener('load', onResult, true);
    root.removeEventListener('error', onResult, true);
    observer?.disconnect();
  } });
}
