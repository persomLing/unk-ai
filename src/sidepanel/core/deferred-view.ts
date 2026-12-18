import { awaitWithTimeout } from '../../utils/abortable.ts';

type View<Args extends unknown[]> = { open(...args: Args): void | PromiseLike<void>; dispose(): void };

/** Lazy UI entry point: share the module, instantiate only for a current open.
 * View actions still belong to the original UI scope, not the loader. */
export function createDeferredView<Args extends unknown[]>({
  load, scope, onError, claim = () => () => true,
}: {
  load(): Promise<() => View<Args>>;
  scope(): string;
  claim?(): () => boolean;
  onError(error: unknown): void;
}) {
  let view: View<Args> | null = null;
  let loading: Promise<() => View<Args>> | null = null;
  let revision = 0;
  let disposed = false;
  const controller = new AbortController();
  return {
    async open(...args: Args): Promise<void> {
      if (disposed) return;
      const request = ++revision;
      const ownsOpen = claim();
      const owner = scope();
      const current = () => !disposed && request === revision && ownsOpen() && owner === scope();
      try {
        if (!view) {
          loading ??= awaitWithTimeout(Promise.resolve().then(load), {
            timeoutMs: 5000, signal: controller.signal,
          }).finally(() => { loading = null; });
          const create = await loading;
          if (!current()) return;
          view ??= create();
        }
        if (current()) await view.open(...args);
      } catch (error) {
        if (current()) onError(error);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      controller.abort();
      view?.dispose();
      view = null;
    },
  };
}
