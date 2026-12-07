import type { ReadableTab } from './page-control-state.ts';

type PageReadTarget = ReadableTab & { conversationId?: string };

type PageReadStatus = 'reading' | 'read' | 'failed' | 'stopped';
export type PageReadActivity = { target: PageReadTarget; status: PageReadStatus };

import { awaitWithAbort } from '../../../utils/abortable.js';

/** Presentation state belongs to one read; a late completion cannot replace a newer read. */
export function createPageReadState({ onChange = () => {} }: { onChange?: (activity: PageReadActivity | null) => void } = {}) {
  let current: PageReadActivity | null = null;
  return {
    current: () => current,
    invalidate(tabId: number | null | undefined) {
      if (current && (current.target.tabId ?? current.target.id) === tabId) {
        current = null;
        onChange(null);
      }
    },
    async run<T>(target: PageReadTarget | null | undefined, signal: AbortSignal | null | undefined, operation: () => T): Promise<Awaited<T>> {
      signal?.throwIfAborted();
      const activity: PageReadActivity = { target: { ...target }, status: 'reading' };
      current = activity;
      onChange(activity);
      const update = (status: PageReadStatus) => {
        if (current !== activity) return;
        activity.status = status;
        onChange(activity);
      };
      try {
        const result = await awaitWithAbort(Promise.resolve().then(() => {
          signal?.throwIfAborted();
          return operation();
        }), signal);
        signal?.throwIfAborted();
        update('read');
        return result;
      } catch (error) {
        update((error as Error)?.name === 'AbortError' ? 'stopped' : 'failed');
        throw error;
      }
    },
  };
}
