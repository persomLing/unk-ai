import { createPluginManagerView } from '../sidepanel/features/plugins/plugin-manager-view.ts';
import { detectBuiltExtensionUpdate } from '../sidepanel/features/plugins/plugin-build-check.ts';
import { pluginEntries } from '../sidepanel/features/plugins/plugin-vite-discovery.ts';
import { loadRuntimePluginEntries, mergePluginEntries } from '../sidepanel/features/plugins/plugin-runtime-discovery.ts';
import { createPluginRuntimeDirectory } from '../sidepanel/features/plugins/plugin-runtime-directory.ts';
import { createDefaultPluginRegistryClient } from '../sidepanel/features/plugins/plugin-registry.ts';
import { PLUGIN_SDK_GUIDE } from '../sidepanel/features/plugins/plugin-vite-sdk-guide.ts';
import { createPluginStore } from '../sidepanel/features/plugins/plugin-store.ts';
import { createPluginSourceDirectory } from '../sidepanel/features/plugins/plugin-source-directory.ts';
import { createLocalManualStore } from '../sidepanel/core/local-manual-store.ts';
import '../sidepanel/core/manual-preview.css';
import '../sidepanel/features/plugins/plugin-update-guide.css';
import '../sidepanel/features/plugins/plugin-manager.css';
import '../sidepanel/features/plugins/plugin-discover.css';

export async function installPluginSettings(document: Document) {
  const hostVersion = chrome.runtime?.getManifest?.().version;
  const loadEntries = async () => mergePluginEntries(pluginEntries, await loadRuntimePluginEntries({ hostVersion }));
  const moduleSelector = 'script[type="module"][src]';
  const loadedModule = document.querySelector(moduleSelector)?.getAttribute('src');
  const entries = await loadEntries();
  const initialTab = new URLSearchParams(document.defaultView?.location?.search ?? '').get('pluginTab') === 'discover'
    ? 'discover'
    : 'installed';
  return createPluginManagerView({
    root: document.querySelector<HTMLElement>('#plugins-section')!,
    entries,
    store: createPluginStore(chrome.storage.local, navigator.locks),
    changes: chrome.storage.onChanged,
    sourceDir: createPluginSourceDirectory(),
    runtimeDir: createPluginRuntimeDirectory(),
    registry: createDefaultPluginRegistryClient(),
    hostVersion,
    manualStore: createLocalManualStore(),
    sdkGuide: PLUGIN_SDK_GUIDE,
    initialTab,
    refreshEntries: loadEntries,
    checkBuiltUpdate: signal => detectBuiltExtensionUpdate({ page: 'options', loadedModule: loadedModule ?? null, signal }),
    onReloadExtension: () => { chrome.runtime?.reload?.(); },
  });
}
