import type { VisualSlot } from '../../../types/slots.ts';

import { awaitWithAbort } from '../../../utils/abortable.js';

type AutoVisualState = { autoVisualRunning: boolean };
type VisualPage = Parameters<VisualSlot['resolve']>[1];
type VisualRun = NonNullable<NonNullable<Parameters<VisualSlot['resolve']>[2]>['modelRun']>;

export function createAutoVisualAttachments(state: AutoVisualState, autoVisualSlot: Pick<VisualSlot, 'resolve'>) {
  return async function autoVisualAttachments(question: string, page: VisualPage, signal: AbortSignal | null = null, modelRun: VisualRun | null = null) {
    signal?.throwIfAborted();
    if (state.autoVisualRunning) return [];
    state.autoVisualRunning = true;
    try {
      return await awaitWithAbort(autoVisualSlot.resolve(question, page, { signal: signal!, modelRun: modelRun! }), signal);
    } catch {
      signal?.throwIfAborted();
      return [];
    } finally {
      state.autoVisualRunning = false;
    }
  };
}
