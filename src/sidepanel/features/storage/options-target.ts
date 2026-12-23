export type OptionsNavigationTarget = '' | 'storage' | 'model' | 'account' | 'api' | 'plugins' | 'plugins-discover' | 'fund' | 'topics';

interface OptionsTab {
  id?: number;
  url?: string;
  active?: boolean;
  windowId?: number;
}

interface OptionsTargetEnv {
  runtime?: {
    getURL?: (path: string) => string;
    openOptionsPage?: () => unknown;
  };
  tabs?: {
    query?: (queryInfo: { url: string }) => Promise<readonly OptionsTab[]>;
    update?: (tabId: number, updateProperties: { active?: boolean; url?: string }) => Promise<unknown>;
    create?: (createProperties: { url: string }) => Promise<unknown>;
    sendMessage?: (tabId: number, message: unknown) => Promise<unknown> | void;
  };
  windows?: {
    update?: (windowId: number, updateInfo: { focused: boolean }) => Promise<unknown>;
  };
}

const TARGET_PATHS: Record<OptionsNavigationTarget, string> = {
  '': 'src/options/index.html',
  storage: 'src/options/index.html#storage-section',
  model: 'src/options/index.html#account-section',
  account: 'src/options/index.html?mode=account#account-section',
  api: 'src/options/index.html?mode=api#connection-section',
  plugins: 'src/options/index.html#plugins-section',
  'plugins-discover': 'src/options/index.html?pluginTab=discover#plugins-section',
  fund: 'src/options/index.html#fund-section',
  topics: 'src/options/index.html#topics-section',
};

const TARGET_SECTIONS: Record<OptionsNavigationTarget, string> = {
  '': '',
  storage: 'storage-section',
  model: 'account-section',
  account: 'account-section',
  api: 'connection-section',
  plugins: 'plugins-section',
  'plugins-discover': 'plugins-section',
  fund: 'fund-section',
  topics: 'topics-section',
};

export function optionsPathForTarget(target: OptionsNavigationTarget): string {
  return TARGET_PATHS[target] ?? TARGET_PATHS[''];
}

export function sectionIdForTarget(target: OptionsNavigationTarget): string {
  return TARGET_SECTIONS[target] ?? '';
}

export function setupBannerTarget(storageKind: string | undefined): OptionsNavigationTarget {
  return storageKind === 'model' ? 'model' : 'storage';
}

function defaultOptionsTargetEnv(): OptionsTargetEnv {
  return (globalThis as { chrome?: OptionsTargetEnv }).chrome ?? {};
}

export async function openOptionsTarget(
  target: OptionsNavigationTarget = '',
  env: OptionsTargetEnv = defaultOptionsTargetEnv(),
): Promise<void> {
  const runtime = env.runtime;
  const tabs = env.tabs;
  const windows = env.windows;
  const baseUrl = runtime?.getURL?.('src/options/index.html');
  const targetUrl = runtime?.getURL?.(optionsPathForTarget(target));
  const sectionId = sectionIdForTarget(target);

  if (baseUrl && targetUrl && tabs?.query && tabs?.update) {
    try {
      const existingTabs = await tabs.query({ url: `${baseUrl}*` });
      const candidates = existingTabs.filter((tab): tab is OptionsTab & { id: number } => typeof tab.id === 'number');
      const existing = candidates.find(tab => tab.active) ?? candidates[0];
      if (existing) {
        const updateProps: { active?: boolean; url?: string } = target && existing.url !== targetUrl
          ? { active: true, url: targetUrl }
          : { active: true };
        await tabs.update(existing.id, updateProps);
        if (typeof existing.windowId === 'number' && windows?.update) {
          await Promise.resolve(windows.update(existing.windowId, { focused: true })).catch(() => {});
        }
        if (sectionId && tabs.sendMessage) {
          void Promise.resolve(
            tabs.sendMessage(existing.id, {
              type: 'UNK_FOCUS_OPTIONS_SECTION',
              sectionId,
              ...(target === 'plugins-discover' ? { pluginTab: 'discover' } : {}),
            }),
          ).catch(() => {});
        }
        return;
      }
    } catch {
      // Fall through to opening a new options tab or openOptionsPage.
    }
  }

  if (target && targetUrl && tabs?.create) {
    try {
      await tabs.create({ url: targetUrl });
      return;
    } catch {
      // Fall back to openOptionsPage below.
    }
  }

  runtime?.openOptionsPage?.();
}
