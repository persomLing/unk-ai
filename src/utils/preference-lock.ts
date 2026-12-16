import { awaitWithAbort } from './abortable.ts';

// Keep the lock through an in-flight write, even when the caller has stopped waiting.
export function withPreferenceLock<T>(name: string, work: (signal: AbortSignal) => Promise<T>) {
  const signal = AbortSignal.timeout(8000);
  const pending = navigator.locks.request(name, {signal}, () => work(signal));
  return awaitWithAbort(pending, signal);
}

