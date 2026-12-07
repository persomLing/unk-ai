interface WatchOptions {
  storage: Pick<chrome.storage.StorageArea, 'get'>;
  changes: Pick<typeof chrome.storage.onChanged, 'addListener' | 'removeListener'>;
  onChange: (value: boolean) => void;
  onError: (error: unknown) => void;
}

type ExplorationPreference = { version?: number; enabled?: boolean };

import { awaitWithTimeout } from '../../../utils/abortable.ts';

export const NEXT_EXPLORATION_KEY = 'nextExploration';

export function readNextExploration(value: unknown): boolean {
  if (value === undefined) return true;
  if ((value as ExplorationPreference | null)?.version === 1 && typeof (value as ExplorationPreference).enabled === 'boolean') return (value as Required<ExplorationPreference>).enabled;
  throw new Error('下一步探索的设置格式无法读取。');
}

export function watchNextExploration({ storage, changes, onChange, onError }: WatchOptions): () => void {
  const controller = new AbortController();
  let receivedChange = false;
  function publish(value: unknown): void {
    if (controller.signal.aborted) return;
    try { onChange(readNextExploration(value)); }
    catch (error) { onError(error); }
  }
  function changed(values: Record<string, chrome.storage.StorageChange>, area: string): void {
    if (area !== 'local' || !Object.hasOwn(values, NEXT_EXPLORATION_KEY)) return;
    receivedChange = true;
    publish(values[NEXT_EXPLORATION_KEY]!.newValue);
  }
  changes.addListener(changed);
  const initial = awaitWithTimeout(Promise.resolve().then(() => storage.get(NEXT_EXPLORATION_KEY)), {
    signal: controller.signal, timeoutMs: 2500, message: '读取下一步探索设置超时。',
  });
  void initial.then(result => {
    if (!receivedChange) publish(result[NEXT_EXPLORATION_KEY]);
  }).catch(error => {
    if (!receivedChange && !controller.signal.aborted) onError(error);
  });
  return function dispose() {
    controller.abort();
    changes.removeListener(changed);
  };
}
