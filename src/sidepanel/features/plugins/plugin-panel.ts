import type { Conversation, PluginSnapshot } from '../../../types/domain.ts';
import type { PluginEntry } from './plugin-discovery.ts';
import type { PluginPorts } from './plugin-host-context.ts';
import { createPluginHostContext } from './plugin-host-context.ts';
import { createPluginRuntime } from './plugin-runtime.ts';
import type { PluginSettings } from './plugin-store.ts';
import { readPluginSettings, settingsKey } from './plugin-store.ts';
import { icon } from '../../icons.ts';

interface PanelOptions {
  messages?: HTMLElement;
  entries: readonly PluginEntry[];
  ports: PluginPorts;
  changes: typeof chrome.storage.onChanged;
  getConversation(): Conversation | null | undefined;
  remember(conversation: Conversation): void;
  conflict(manifest?: PluginEntry['manifest']): string;
  canEnter(): boolean;
  onChange(): void;
}

/** A draft owns its activation until the first submission creates its record.
 * Navigating to any other record (even one using the same plugin) ends it. */
export function createPluginPanel({ entries, ports, changes, getConversation, remember, conflict, canEnter, onChange, messages }: PanelOptions) {
  const menu = ports.shell.querySelector<HTMLElement>('[data-plugin-slot="composer.add-menu"]')!;
  const document = menu.ownerDocument;
  const byKey = new Map(entries.map(entry => [settingsKey(entry.manifest.id), entry]));
  const removedIds = new Set<string>();
  let availableUpdates = new Map<string, string>();
  let generation = 0, disposed = false, restoring = false;
  let capture: (() => PluginSnapshot) | undefined;
  let adoptNewDraft: ReturnType<typeof createPluginHostContext>['adoptDraft'] | undefined;
  let syncBlocks: ReturnType<typeof createPluginHostContext>['syncBlocks'] | undefined;
  let notifyState: (() => void) | undefined;
  function syncMessages() {
    if (messages && !disposed && runtime.ready()) syncBlocks?.(messages, getConversation());
    if (!disposed && runtime.ready()) notifyState?.();
  }
  const runtime = createPluginRuntime({ entries, store: ports.store,
    createContext(manifest, scope, settings) {
      const host = createPluginHostContext(manifest, scope, settings, ports, exit, getConversation);
      capture = host.snapshot;
      adoptNewDraft = host.adoptDraft;
      syncBlocks = host.syncBlocks;
      notifyState = host.notifyChatState;
      scope.onDispose(() => {
        if (capture === host.snapshot) {
          capture = undefined;
          adoptNewDraft = undefined;
          syncBlocks = undefined;
          notifyState = undefined;
        }
      });
      return host.context;
    },
    onChange() {
      renderMenu();
      syncMessages();
      onChange();
    },
    onError() { ports.notify('工作台加载失败，请重新打开或检查插件设置。'); },
  });
  const started = runtime.start((id, settings) => {
    if (settings.removed) removedIds.add(id);
  });

  function rememberMode(id?: string) {
    const conversation = getConversation();
    if (!conversation || conversation.activePluginId === id) return;
    if (id) conversation.activePluginId = id;
    else delete conversation.activePluginId;
    remember(conversation);
  }

  function exit() {
    generation++;
    restoring = false;
    void runtime.deactivate();
    rememberMode();
  }

  async function toggle(id: string) {
    if (disposed) return;
    if (runtime.current()?.id === id) { exit(); return; }
    if (!canEnter()) { ports.notify('请等待当前任务准备完成。'); return; }
    const manifest = entries.find(entry => entry.manifest.id === id)?.manifest;
    const reason = conflict(manifest);
    if (reason) { ports.notify(reason); return; }
    const token = ++generation;
    restoring = false;
    const owner = getConversation();
    if (runtime.current()) rememberMode();
    const active = await runtime.activate(id);
    if (disposed || token !== generation || getConversation() !== owner || !active) return;
    if (conflict(manifest)) { exit(); return; }
    rememberMode(id);
  }

  function renderMenu() {
    menu.replaceChildren();
    const installed = runtime.list();
    if (!installed.length) return;
    for (const item of installed) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.pluginEntry = item.id;
      button.setAttribute('role', 'menuitem');
      const current = runtime.current()?.id === item.id;
      button.setAttribute('aria-pressed', String(current));
      button.innerHTML = icon(item.icon);
      const name = document.createElement('span'), detail = document.createElement('span');
      name.className = 'add-menu-name';
      name.textContent = current ? `退出${item.name}` : item.name;
      detail.className = 'add-menu-description';
      detail.textContent = item.slashCommand || item.description;
      button.title = item.description;
      button.append(name, detail);
      const nextVersion = availableUpdates.get(item.id);
      if (nextVersion) {
        const row = document.createElement('div');
        row.className = 'add-menu-plugin-row';
        const updateBtn = document.createElement('button');
        updateBtn.type = 'button';
        updateBtn.className = 'add-menu-plugin-update';
        updateBtn.dataset.pluginUpdate = item.id;
        updateBtn.setAttribute('role', 'menuitem');
        updateBtn.textContent = `有更新 v${nextVersion}`;
        updateBtn.title = `${item.name}有新版本 v${nextVersion}，点击前往插件中心更新`;
        updateBtn.setAttribute('aria-label', `${item.name}有新版本 v${nextVersion}，前往插件中心更新`);
        row.append(button, updateBtn);
        menu.append(row);
      } else {
        menu.append(button);
      }
    }
  }

  function setAvailableUpdates(updates: ReadonlyMap<string, string>): void {
    if (disposed) return;
    if (
      updates.size === availableUpdates.size
      && [...updates.entries()].every(([id, ver]) => availableUpdates.get(id) === ver)
    ) {
      return;
    }
    availableUpdates = new Map(updates);
    renderMenu();
  }

  function settingsChanged(items: Record<string, chrome.storage.StorageChange>, area: string) {
    if (area !== 'local' || disposed) return;
    for (const [key, change] of Object.entries(items)) {
      const entry = byKey.get(key);
      if (!entry) continue;
      const id = entry.manifest.id;
      const wasTombstoned = Boolean((change.oldValue as Partial<PluginSettings> | undefined)?.removed);
      if (removedIds.has(id) && !wasTombstoned) continue;
      const open = runtime.current()?.id === id;
      try {
        const next = readPluginSettings(entry.manifest, change.newValue);
        if (next.removed) {
          const wasRemoved = removedIds.has(id);
          removedIds.add(id);
          if (open) exit();
          runtime.configure(entry);
          if (open && !wasRemoved) ports.notify('工作台已移除，已退出当前工作台。');
          continue;
        }
        removedIds.delete(id);
        if (open) exit();
        runtime.configure(entry, next);
        if (open) ports.notify('工作台设置已改变，已退出当前工作台。');
      } catch {
        if (removedIds.has(id)) continue;
        if (open) exit();
        runtime.configure(entry);
        ports.notify('插件配置不兼容，已保留原数据。');
        if (open) ports.notify('工作台设置已改变，已退出当前工作台。');
      }
    }
  }
  changes.addListener(settingsChanged);

  async function showConversation(conversation: Conversation | null | undefined, adoptDraft = false) {
    const token = ++generation;
    restoring = false;
    if (adoptDraft && conversation && conversation === getConversation() && runtime.ready()) {
      const migration = adoptNewDraft?.(conversation);
      rememberMode(runtime.current()?.id);
      try { await migration; }
      catch (error) {
        if (disposed || token !== generation || conversation !== getConversation()) return;
        const detail = error instanceof Error ? error.message : '请重新核对本机存储。';
        ports.notify('工作台草稿转存失败，暂保留在当前工作台。' + detail);
      }
      return;
    }
    void runtime.deactivate();
    const id = conversation?.activePluginId;
    if (!id) return;
    restoring = true;
    try {
      await started;
      if (disposed || token !== generation || conversation !== getConversation()) return;
      if (!runtime.list().some(item => item.id === id)) {
        ports.notify('原插件已停用或移除，当前以标准视图浏览。');
        return;
      }
      const manifest = entries.find(entry => entry.manifest.id === id)?.manifest;
      const reason = conflict(manifest);
      if (reason) { ports.notify(reason); return; }
      await runtime.activate(id);
    } finally { if (token === generation) restoring = false; }
  }

  async function markRemoved(id: string): Promise<void> {
    removedIds.add(id);
    if (disposed) return;
    if (runtime.current()?.id === id) {
      generation++;
      restoring = false;
      rememberMode();
      await runtime.deactivate();
    }
    const entry = byKey.get(settingsKey(id));
    if (entry && !disposed) runtime.configure(entry);
  }

  function restoreRemoved(id: string): void {
    removedIds.delete(id);
  }

  return {
    toggle, showConversation, syncMessages, markRemoved, restoreRemoved, setAvailableUpdates,
    isRemoved: (id: string) => removedIds.has(id),
    notifyChatState() { if (!disposed && runtime.ready()) notifyState?.(); },
    current: runtime.current,
    interactionToken: () => `${generation}:${runtime.current()?.id ?? ''}`,
    commands: () => runtime.list().flatMap(item => item.slashCommand ? [{
      id: `plugin:${item.id}`, command: item.slashCommand, group: '工作台', icon: item.icon,
      label: runtime.current()?.id === item.id ? `退出${item.name}` : item.name, description: item.description,
    }] : []),
    snapshot() {
      if (restoring || (runtime.current() && (!runtime.ready() || !capture))) throw new Error('工作台正在加载，请稍后发送。');
      return capture?.();
    },
    dispose() {
      disposed = true;
      generation++;
      changes.removeListener(settingsChanged);
      menu.replaceChildren();
      return runtime.dispose();
    },
  };
}
