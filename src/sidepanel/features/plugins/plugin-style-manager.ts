import type { PluginEffectScope, PluginLayout } from '../../../types/plugin-sdk.ts';
import { validPluginId } from './plugin-context.ts';

/** Keep the previous value even if individual registrations are removed out of order. */
export function scopedAttribute(scope: PluginEffectScope, element: HTMLElement, name: string) {
  const initial = element.getAttribute(name);
  const values = new Map<symbol, string>();
  function update() {
    const value = [...values.values()].at(-1) ?? initial;
    if (value === null) element.removeAttribute(name);
    else element.setAttribute(name, value);
  }
  scope.onDispose(() => { values.clear(); update(); });
  return (value: string) => {
    scope.signal.throwIfAborted();
    const key = Symbol();
    values.set(key, value);
    update();
    return () => { if (values.delete(key)) update(); };
  };
}

export function createPluginStyles(shell: HTMLElement, id: string, scope: PluginEffectScope) {
  if (!validPluginId(id)) throw new Error('插件标识无效。');
  scopedAttribute(scope, shell, 'data-active-plugin')(id);
  const layout = scopedAttribute(scope, shell, 'data-plugin-layout');
  function mountStyle(css: string) {
    scope.signal.throwIfAborted();
    if (typeof css !== 'string' || !css.trim() || css.length > 65536 || /@(?:import|font-face|property|keyframes|namespace|page)\b|url\s*\(/i.test(css)) {
      throw new Error('工作台样式仅允许本地样式规则，最多 64 Ki 字符。');
    }
    // Parse as a separate stylesheet before wrapping so stray closing braces
    // cannot end the scope. Native modules are still reviewed, trusted code.
    const document = shell.ownerDocument;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    const rules = Array.from(sheet.cssRules, rule => rule.cssText);
    if (!rules.length) throw new Error('工作台样式为空或无效。');
    const style = document.createElement('style');
    style.dataset.pluginStyle = id;
    style.textContent = `@scope ([data-active-plugin="${id}"]) {\n${rules.join('\n')}\n}`;
    document.head.append(style);
    const unregister = scope.onDispose(() => style.remove());
    return () => { unregister(); style.remove(); };
  }
  return { mountStyle, setShellLayout: (value: PluginLayout) => layout(value) };
}
