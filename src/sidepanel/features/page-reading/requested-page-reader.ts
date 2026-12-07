import type { PageContext } from '../../../types/domain.ts';
import type { ReadingSlot } from '../../../types/slots.ts';
import type { createPageReadState } from './page-read-state.js';
import type { ReadableTab as PanelReadableTab } from './page-control-state.js';

type PanelPage = PageContext;
type PanelReadOptions = { deep?: boolean; lazyLoad?: boolean; repository?: boolean;
  target?: PanelReadableTab | null; signal?: AbortSignal | null; timeoutMs?: number };

interface RequestedPageReaderOptions {
  queryActiveTab(): Promise<PanelReadableTab | undefined>;
  getConversationId(): string | undefined;
  activeContextWindow(): number;
  pageReadState: Pick<ReturnType<typeof createPageReadState>, 'run'>;
  pageReaderSlot: Pick<ReadingSlot, 'read'>;
}

export function createRequestedPageReader({ queryActiveTab, getConversationId, activeContextWindow, pageReadState,
  pageReaderSlot }: RequestedPageReaderOptions) {
  return async function readCurrentPageForRequest(_request: unknown, { deep = false, lazyLoad = deep, repository = false, target = null, signal = null, timeoutMs }: PanelReadOptions = {}): Promise<PanelPage | null> {
    const tab: PanelReadableTab | undefined = target || await queryActiveTab();
    const tabId = tab?.id ?? tab?.tabId;
    if (!tabId) return null;
    const maxBudget = Math.min(50000, Math.max(3000, Math.floor(activeContextWindow() * 0.45)));
    return pageReadState.run({ ...tab, conversationId: getConversationId() } as PanelReadableTab & { conversationId?: string }, signal, () => pageReaderSlot.read({ maxBudget, deep, source: repository ? 'repository' : 'page', tabId, expectedUrl: tab!.url || tab!.expectedUrl, documentId: tab!.documentId, forceRefresh: true, lazyLoad, signal: signal!, timeoutMs, quiet: false, throwOnError: true }));
  };
}
