import type { PluginEffectScope } from '../../../types/plugin-sdk.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';

type Cleanup = () => void | Promise<void>;

/** Begin every teardown synchronously in reverse order. Slow user cleanups
 * cannot hold DOM ownership or prevent aborting another child. */
export function createPluginEffectScope({ cleanupTimeoutMs = 1000 } = {}): PluginEffectScope {
  const controller = new AbortController();
  const stack = new Set<Cleanup>();
  let pending: Promise<void> | undefined;
  function invoke(cleanup: Cleanup) {
    try {
      const end = cleanup();
      if (end) return awaitWithTimeout(end, { timeoutMs: cleanupTimeoutMs }).catch(() => {});
    } catch { /* One broken cleanup must not prevent the remaining releases. */ }
  }
  function onDispose(cleanup: Cleanup) {
    const entry = () => cleanup();
    if (pending) void invoke(entry);
    else stack.add(entry);
    return () => { stack.delete(entry); };
  }
  function dispose(): Promise<void> {
    if (pending) return pending;
    let finish!: () => void;
    pending = new Promise(resolve => { finish = resolve; });
    controller.abort();
    const waits = [...stack].reverse().map(invoke);
    stack.clear();
    void Promise.all(waits).then(finish);
    return pending;
  }
  function fork() {
    controller.signal.throwIfAborted();
    const child = createPluginEffectScope({ cleanupTimeoutMs });
    child.onDispose(onDispose(child.dispose));
    return child;
  }
  return Object.freeze({ signal: controller.signal, onDispose, fork, dispose });
}
