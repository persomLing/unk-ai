import type { Appearance, AppearanceInput } from '../utils/appearance-preferences.ts';
import { DEFAULT_APPEARANCE } from '../utils/appearance-preferences.ts';
import { DEFAULT_WEB_FETCH_ENDPOINT, DEFAULT_WEB_SEARCH_ENDPOINT } from '../utils/profiles.ts';
import { DEFAULT_AGENT_SETTINGS } from '../utils/agent-permissions.ts';
import { DEFAULT_YINGMI_ENDPOINT } from '../sidepanel/features/fund-mode/fund-mode-config.ts';
import { icon } from '../sidepanel/icons.ts';

const appearanceFields = {
  'appearance-font': 'font', 'appearance-body-font-size': 'bodyFontSize',
  'appearance-density': 'density', 'appearance-companion': 'companion',
  'appearance-seasonal': 'seasonalTheme', 'appearance-texture': 'texture', 'appearance-accent': 'accent',
} as const;

const defaults: Record<string, string> = {
  'context-length': '', 'max-tokens': '', 'temperature': '', 'reasoning-effort': 'default',
  'web-search-endpoint': DEFAULT_WEB_SEARCH_ENDPOINT, 'web-fetch-endpoint': DEFAULT_WEB_FETCH_ENDPOINT,
  'image-model-select': '', 'route-purpose-compression': '', 'route-purpose-suggestions': '', 'route-purpose-title': '',
  'fund-endpoint': DEFAULT_YINGMI_ENDPOINT,
  'agent-max-steps': String(DEFAULT_AGENT_SETTINGS.maxSteps), 'agent-max-minutes': String(DEFAULT_AGENT_SETTINGS.maxMinutes),
  'rate-input': '', 'rate-cached': '', 'rate-output': '', 'rate-image': '', 'rate-currency': 'CNY',
};

export function previewAppearance(doc: Document, value: Appearance) {
  const text = (id: string) => doc.querySelector<HTMLSelectElement>('#' + id)?.selectedOptions[0]?.textContent;
  const theme = doc.querySelector('.seasonal-options [aria-pressed="true"] strong')?.textContent;
  doc.getElementById('appearance-sample-caption')!.textContent =
    [theme, text('appearance-font'), value.bodyFontSize + ' px', text('appearance-density')].join(' · ');
  for (const [id, key] of Object.entries(appearanceFields)) {
    const button = doc.querySelector<HTMLButtonElement>(`[data-default-for="${id}"]`);
    if (button) button.disabled = value[key] === DEFAULT_APPEARANCE[key];
  }
}

// Only expose defaults with defined meaning. No credentials, model IDs,
// capability guesses, accounts or site grants are changed by these controls.
export function installSettingDefaults(doc: Document, updateAppearance: (value: AppearanceInput) => Promise<void>) {
  const controller = new AbortController();
  function attach(id: string, run: () => void) {
    const label = doc.querySelector<HTMLElement>(`label[for="${id}"]`)
      ?? doc.querySelector<HTMLElement>(`.${id}-fieldset legend`);
    if (!label) return;
    const button = doc.createElement('button');
    const name = label.firstChild?.textContent?.trim() || label.querySelector('span')?.textContent || '';
    button.type = 'button';
    button.className = 'setting-default';
    button.dataset.defaultFor = id;
    const hint = ['context-length', 'max-tokens', 'temperature', 'reasoning-effort'].includes(id)
      ? '跟随服务商默认' : '恢复默认值';
    button.title = name + ' · ' + hint;
    button.setAttribute('aria-label', '恢复' + name + '默认值');
    button.innerHTML = icon('undo');
    button.addEventListener('click', run, { signal: controller.signal });
    if (label.tagName === 'LEGEND') label.append(button);
    else {
      // Sibling buttons avoid putting interactive descendants in a label.
      const row = doc.createElement('div');
      row.className = 'setting-field-title';
      label.before(row);
      row.append(label, button);
    }
  }
  for (const [id, key] of Object.entries(appearanceFields)) {
    attach(id, () => void updateAppearance({ [key]: DEFAULT_APPEARANCE[key] }));
  }
  for (const [id, value] of Object.entries(defaults)) {
    const control = doc.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (!control) continue;
    attach(id, () => {
      if (control.matches(':disabled')) return;
      control.focus({ preventScroll: true });
      if (control.value === value && !control.validity.badInput) return;
      control.value = value;
      control.removeAttribute('aria-invalid');
      control.classList.remove('is-autofilled');
      control.dispatchEvent(new Event('input', { bubbles: true }));
      control.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  return { dispose: () => controller.abort() };
}
