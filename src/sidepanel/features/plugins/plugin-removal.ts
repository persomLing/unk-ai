import type { PluginEntry } from './plugin-discovery.ts';
import { PLUGIN_RESTORE_WINDOW_MS, formatRemainingRestoreTime } from './plugin-store.ts';

export type RemovedPlugin = { entry: PluginEntry; removedAt: number };

export function removalPrompt(name: string, bundled: boolean, origin?: 'bundled' | 'runtime' | 'disk-source'): string {
  if (origin === 'runtime') {
    return '确认卸载「' + name + '」？将清除本机设置与草稿，并从扩展目录移除插件文件，历史对话和成图会保留。';
  }
  return bundled
    ? '确认删除「' + name + '」？将立即停用并清除设置和草稿。2 天内可恢复插件并按默认权限启用，无法恢复草稿与偏好。源码、历史对话和成图会保留。'
    : '确认删除未加载插件「' + name + '」？将清除设置与缓存。如果已有目录写权限，还会删除对应的源码目录。';
}

/** One timer per view. Refresh at the next displayed hour or expiry, with the
 * storage transaction remaining authoritative even when timers are throttled. */
export function createRemovalList(list: HTMLElement, view: 'manager' | 'library', now: () => number, refresh: () => void) {
  const manager = view === 'manager';
  const prefix = manager ? 'plugin' : 'plugins';
  const doc = list.ownerDocument;
  const buttons = new Map<HTMLElement, RemovedPlugin>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clear() {
    clearTimeout(timer);
    buttons.clear();
  }

  function render(items: RemovedPlugin[]) {
    clear();
    if (!items.length) return;
    const time = now();
    const hour = 3600000;
    let delay = hour;
    for (const item of items) {
      const { entry: { manifest }, removedAt } = item;
      const remaining = removedAt + PLUGIN_RESTORE_WINDOW_MS - time;
      delay = Math.min(delay, remaining <= 0 ? 1 : remaining % hour || hour);
      const row = doc.createElement('div');
      row.className = prefix + '-removed-bar';
      const summary = doc.createElement('span');
      summary.textContent = '已删除「' + manifest.name + '」 · 剩余 ' + formatRemainingRestoreTime(removedAt, time) + '可恢复。仅恢复插件，草稿和偏好已清除。';
      const actions = doc.createElement('div');
      actions.className = prefix + '-removed-actions';
      for (const action of ['purge-removed', 'restore-bundled'] as const) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.dataset.pluginAction = action;
        button.textContent = action === 'purge-removed' ? '立即彻底删除' : '恢复';
        button.setAttribute('aria-label', button.textContent + manifest.name);
        button.className = action === 'purge-removed' ? (manager ? 'button plugin-manager-purge' : 'button plugins-purge')
          : manager ? 'button button-secondary' : 'button';
        buttons.set(button, item);
        actions.append(button);
      }
      row.append(summary, actions);
      list.append(row);
    }
    timer = setTimeout(refresh, delay);
  }
  return { render, clear, target: (button: HTMLElement) => buttons.get(button) };
}
