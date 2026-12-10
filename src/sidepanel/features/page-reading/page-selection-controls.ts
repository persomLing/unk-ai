import type { ConversationState } from '../../../app/conversation-service.ts';
import type { SelectionSource } from '../../../types/domain.ts';
import type { ReadableTab } from './page-control-state.ts';

import { normalizePageSelection, pageSelectionMatches } from '../../../utils/selection.ts';
import { pageSelectionBelongsToTab } from './page-selection-sync.ts';

type SelectionInput = Parameters<typeof normalizePageSelection>[0];
type SelectionReply = { selection?: SelectionSource; error?: string };
type WebSelection = ConversationState['webpageSelection'];
type SelectionState = Pick<ConversationState, 'pageSelection' | 'webpageSelection' | 'suppressedWebSelection' | 'conversation' | 'activePageSignal'> & {
  articleQuoteDraftOwnerId?: string | null;
  selectionPoll?: ReturnType<typeof setInterval> | null;
  restoredWebSelection?: boolean;
};
type SetSelectionOptions = { restored?: boolean; fromSync?: boolean };
type SelectionPorts = {
  state: SelectionState;
  document: Document;
  window: Window;
  browser: Pick<typeof chrome, 'runtime' | 'tabs'>;
  isClearing(): boolean;
  setClearing(value: boolean): void;
  hasActiveTab(): boolean;
  renderPageSelection(): void;
  updateComposer(): void;
  syncActivePageSignal(tab?: ReadableTab | null): unknown;
  updatePageToolbar(): void;
  pageReadState: { invalidate(tabId: number): void };
  pageQuestionChoice: { clear(): void };
  visualPreparation: { cancel(): void };
  setTimeout?: typeof globalThis.setTimeout;
  setInterval?: typeof globalThis.setInterval;
  clearInterval?: typeof globalThis.clearInterval;
};

export function createPageSelectionControls({ state, document, window, browser: chrome, isClearing, setClearing, hasActiveTab,
  renderPageSelection, updateComposer, syncActivePageSignal, updatePageToolbar, pageReadState, pageQuestionChoice, visualPreparation,
  setTimeout = globalThis.setTimeout, setInterval = globalThis.setInterval, clearInterval = globalThis.clearInterval }: SelectionPorts) {
  let selectionSyncGeneration = 0;

  function setPageSelection(value: SelectionInput, options: SetSelectionOptions = {}) {
    if (isClearing() && value && value.source !== 'conversation') return;
    let next = normalizePageSelection(value);
    if (options.fromSync && !next && state.restoredWebSelection) return;
    if (next?.source === 'conversation') {
      const { webpageSelection: attachedWeb, ...quoteOnly } = next;
      if (attachedWeb) {
        state.webpageSelection = attachedWeb;
        state.suppressedWebSelection = null;
        if (options.restored) state.restoredWebSelection = true;
      } else if (state.pageSelection && state.pageSelection.source !== 'conversation') {
        state.webpageSelection = state.pageSelection;
      }
      state.pageSelection = attachedWeb ? quoteOnly : next;
      state.articleQuoteDraftOwnerId = state.conversation?.id || '';
      renderPageSelection();
      updateComposer();
      return;
    }
    const canCheckTabOwnership = hasActiveTab();
    if (!options.restored && canCheckTabOwnership && next && !pageSelectionBelongsToTab(next, state.activePageSignal)) {
      next = null;
    }
    if (options.fromSync && !next && state.restoredWebSelection) return;
    if (!next && !state.restoredWebSelection && canCheckTabOwnership && state.webpageSelection
      && !pageSelectionBelongsToTab(state.webpageSelection, state.activePageSignal)) {
      state.webpageSelection = null;
      state.suppressedWebSelection = null;
      if (state.pageSelection?.source !== 'conversation') {
        state.pageSelection = null;
        state.articleQuoteDraftOwnerId = null;
      }
      renderPageSelection();
      updateComposer();
      return;
    }
    if (!next) {
      state.suppressedWebSelection = null;
      state.restoredWebSelection = false;
    } else if (state.suppressedWebSelection) {
      if (pageSelectionMatches(next, state.suppressedWebSelection)) return;
      state.suppressedWebSelection = null;
    }
    if (next) state.restoredWebSelection = Boolean(options.restored);
    if (state.pageSelection?.source === 'conversation') {
      if (JSON.stringify(next) === JSON.stringify(state.webpageSelection || null)) return;
      state.webpageSelection = next as WebSelection;
      renderPageSelection();
      updateComposer();
      return;
    }
    if (JSON.stringify(next) === JSON.stringify(state.pageSelection)) return;
    state.pageSelection = next;
    state.webpageSelection = next as WebSelection;
    state.articleQuoteDraftOwnerId = null;
    renderPageSelection();
    updateComposer();
  }

  function activeWebSelection() {
    if (state.pageSelection?.source === 'conversation') return state.webpageSelection || null;
    return state.pageSelection?.text ? state.pageSelection : (state.webpageSelection?.text ? state.webpageSelection : null);
  }

  function clearWebSelection(targetSelection: SelectionInput | Event = null) {
    const submittedTarget = targetSelection && typeof targetSelection === 'object' && !('preventDefault' in targetSelection)
      ? normalizePageSelection(targetSelection)
      : null;
    setClearing(true);
    state.restoredWebSelection = false;
    state.webpageSelection = null;
    state.suppressedWebSelection = (submittedTarget || null) as WebSelection;
    if (state.pageSelection?.source !== 'conversation') {
      state.pageSelection = null;
      state.articleQuoteDraftOwnerId = null;
    }
    renderPageSelection();
    updateComposer();
    try {
      chrome.runtime.sendMessage({ type: 'CLEAR_PAGE_SELECTION' }).catch(() => {});
      if (Number.isInteger(submittedTarget?.tabId)) {
        chrome.tabs.sendMessage(submittedTarget!.tabId!, { type: 'CLEAR_PAGE_SELECTION' }).catch(() => {});
      } else {
        chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
          if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: 'CLEAR_PAGE_SELECTION' }).catch(() => {});
        });
      }
    } finally {
      setTimeout(() => { setClearing(false); }, 700);
    }
  }

  function clearPageSelection() {
    const wasArticle = state.pageSelection?.source === 'conversation';
    if (wasArticle) {
      setClearing(true);
      state.pageSelection = state.webpageSelection || null;
      state.articleQuoteDraftOwnerId = null;
      renderPageSelection();
      updateComposer();
      setClearing(false);
      return;
    }
    clearWebSelection();
  }

  function startSelectionSync() {
    clearInterval(state.selectionPoll!);
    const refreshTabSelection = async (tab: ReadableTab | null | undefined) => {
      const generation = ++selectionSyncGeneration;
      if (!tab?.id || !/^https?:/i.test(tab.url || '')) {
        setPageSelection(null, { fromSync: true });
        return;
      }
      try {
        const result = await chrome.runtime.sendMessage({
          type: 'GET_PAGE_SELECTION',
          tabId: tab.id,
          expectedUrl: tab.url,
        }) as SelectionReply | undefined;
        if (generation !== selectionSyncGeneration) return;
        if (state.activePageSignal?.tabId !== tab.id || state.activePageSignal?.url !== tab.url) return;
        if (result?.error === 'PAGE_CHANGED') {
          setPageSelection(null, { fromSync: true });
          return;
        }
        const selection = result?.selection || null;
        if (!selection || !pageSelectionBelongsToTab(selection, tab)) {
          setPageSelection(null, { fromSync: true });
          return;
        }
        setPageSelection(selection, { fromSync: true });
      } catch {
        // A transient worker restart is not proof that the selection is gone.
        // Keep the last good selection if it still belongs to the active tab.
      }
    };
    const syncCurrentTab = async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        syncActivePageSignal(tab);
        updatePageToolbar();
        await refreshTabSelection(tab);
      } catch {}
    };
    chrome.tabs?.onActivated?.addListener(() => { void syncCurrentTab(); });
    chrome.tabs?.onUpdated?.addListener((tabId, changeInfo, tab) => {
      if (changeInfo.status === 'loading') {
        pageReadState.invalidate(tabId);
        if (tabId === state.activePageSignal?.tabId) {
          pageQuestionChoice.clear();
          if (state.pageSelection && state.pageSelection.source !== 'conversation') {
            setPageSelection(null, { fromSync: true });
          }
        }
      }
      if (tabId === state.activePageSignal?.tabId && (changeInfo.url || changeInfo.status === 'loading')) visualPreparation.cancel();
      if (tab?.active && (changeInfo.url || changeInfo.title || changeInfo.favIconUrl || changeInfo.status === 'complete')) {
        syncActivePageSignal(tab);
        updatePageToolbar();
        if (changeInfo.url || changeInfo.status === 'complete') {
          void refreshTabSelection(tab);
        }
      }
    });
    window.addEventListener('focus', () => { void syncCurrentTab(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void syncCurrentTab();
    });
    void syncCurrentTab();

    state.selectionPoll = setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        syncActivePageSignal(tab);
        updatePageToolbar();
        await refreshTabSelection(tab);
      } catch {
        // A transient worker restart is not proof that the selection is gone.
        // Keep the last good selection; the next user interaction retries.
      }
    }, 700);
  }

  function watchSelectionInteractions() {
    const resync = () => setTimeout(async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id || !/^https?:/i.test(tab.url || '')) {
          setPageSelection(null, { fromSync: true });
          return;
        }
        const result = await chrome.runtime.sendMessage({ type: 'GET_PAGE_SELECTION', tabId: tab.id }) as SelectionReply | undefined;
        setPageSelection(result?.selection || null, { fromSync: true });
      } catch {
        // Keep the last good capture if the tab is mid-navigation.
      }
    }, 140);
    document.addEventListener('pointerdown', (event) => {
      if (!(event.target as Element).closest('#composer') && !(event.target as Element).closest('#model-switcher')) resync();
    }, true);
    window.addEventListener('focus', resync, true);
  }

  return { setPageSelection, activeWebSelection, clearWebSelection, clearPageSelection, startSelectionSync, watchSelectionInteractions };
}
