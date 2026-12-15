import type { PluginActiveContext, PluginEffectScope, PluginRegionId } from '../../../types/plugin-sdk.ts';
import { createPluginStyles, scopedAttribute } from './plugin-style-manager.ts';

export function createPluginRegions(shell: HTMLElement, id: string, scope: PluginEffectScope) {
  const styles = createPluginStyles(shell, id, scope);
  const view = scopedAttribute(scope, shell, 'data-plugin-view');
  const mounted = new Map<PluginRegionId, HTMLElement>();
  let closePane: (() => void) | undefined;
  function setWorkbenchVisible(visible: boolean) {
    scope.signal.throwIfAborted();
    if (visible && !mounted.has('workbench.pane')) throw new Error('工作台尚未挂载。');
    if (visible && !closePane) closePane = view('workbench');
    if (!visible) { closePane?.(); closePane = undefined; }
  }
  const mountRegion: PluginActiveContext['ui']['mountRegion'] = (region, render) => {
    scope.signal.throwIfAborted();
    if (!['mode.header', 'mode.welcome', 'composer.above', 'workbench.pane'].includes(region)) throw new Error('未知的工作台区域。');
    const anchor = shell.querySelector<HTMLElement>(`[data-plugin-slot="${region}"]`);
    if (!anchor || anchor.childElementCount || mounted.has(region)) throw new Error(`工作台区域不可用 ${region}`);
    const child = scope.fork(region);
    const root = shell.ownerDocument.createElement('div');
    root.className = 'unk-plugin-root';
    root.dataset.pluginId = id;
    mounted.set(region, root);
    anchor.append(root);
    child.onDispose(() => {
      root.remove();
      mounted.delete(region);
      if (region === 'workbench.pane') { closePane?.(); closePane = undefined; }
    });
    try { render(root, child); }
    catch (error) { void child.dispose(); throw error; }
    return () => { void child.dispose(); };
  };
  return { ...styles, mountRegion, setWorkbenchVisible, isWorkbenchVisible: () => Boolean(closePane),
    ownsEvent: (event: MouseEvent) => event.isTrusted && event.type === 'click' && event.eventPhase !== 0
      && [...mounted.values()].some(root => event.composedPath().includes(root)) };
}
