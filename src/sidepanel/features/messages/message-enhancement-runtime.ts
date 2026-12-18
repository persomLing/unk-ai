import { awaitWithTimeout } from '../../../utils/abortable.ts';

/** One local module load per renderer. Failure releases the cache for retry. */
export function createEnhancementRuntime<T>(loadModule: () => Promise<T>, timeoutMs = 5000) {
  let current: T | null = null;
  let pending: Promise<T> | null = null;
  return {
    current: () => current,
    load(): Promise<T> {
      if (current) return Promise.resolve(current);
      if (pending) return pending;
      pending = awaitWithTimeout(Promise.resolve().then(loadModule), { timeoutMs })
        .then(module => { current = module; return module; })
        .finally(() => { pending = null; });
      return pending;
    },
  };
}

export const mathRuntime = createEnhancementRuntime(() => import('katex').then(module => module.default));
export const codeRuntime = createEnhancementRuntime(() => import('highlight.js/lib/common').then(module => module.default));
