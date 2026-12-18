import type { ModelProfile } from '../../../types/domain.ts';

type ModelSwitcherOptions = { config: Parameters<typeof normalizeProviderConfig>[0]; selectedModelId?: string; selectedEffort: string; generating: boolean; onClose?: () => void };

import { includes, map } from 'lodash-es';
import { normalizeProviderConfig } from '../../../utils/profiles.ts';
import { $, escapeHtml } from '../../core/dom.ts';
import { syncSlidingIndicator } from '../../core/sliding-indicator.ts';
import { hydrateIcons, icon } from '../../icons.ts';

const EFFORT_LABELS: Readonly<Record<string, string>> = Object.freeze({
  default: '默认',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
});

export function activeModel(config: Parameters<typeof normalizeProviderConfig>[0], selectedModelId?: string): ModelProfile | null {
  return selectModelOption(config, selectedModelId);
}

export function syncEffortIndicator(dropdown: ParentNode | null | undefined, animate = false): void {
  if (!dropdown) return;
  syncSlidingIndicator(
    dropdown.querySelector<HTMLElement>('.dropdown-effort-pills'),
    dropdown.querySelector<HTMLElement>('.effort-pill.is-active'),
    { animate },
  );
}

export function renderModelSwitcher({
  config,
  selectedModelId,
  selectedEffort,
  generating,
  onClose,
}: ModelSwitcherOptions) {
  const normalized = normalizeProviderConfig(config);
  const switcher = $('#model-switcher') as HTMLElement | null;
  const trigger = $('#model-trigger') as HTMLButtonElement | null;
  const dropdown = $('#model-dropdown') as HTMLElement | null;
  const select = $('#chat-model') as HTMLSelectElement | null;
  const effort = $('#chat-effort') as HTMLSelectElement | null;
  const displayName = $('#model-display-name') as HTMLElement | null;
  const effortBadge = $('#effort-display-badge') as HTMLElement | null;
  if (!switcher) return null;
  const chatModels = normalized?.models?.filter((model) => model.kind !== 'image') || [];
  switcher.hidden = false;
  const active = chatModels.find(item => item.id === selectedModelId) || null;
  const modelIndex = (item: ModelProfile) => String(chatModels.indexOf(item));
  if (select) {
    select.innerHTML = '<option value="">选择模型</option>' + map(chatModels, (item) =>
      `<option value="${escapeHtml(modelIndex(item))}">${escapeHtml(item.name)}</option>`).join('');
    select.value = active ? modelIndex(active) : '';
  }
  const efforts = active?.reasoningEfforts?.length
    ? active.reasoningEfforts
    : ['low', 'medium', 'high'];
  if (effort) {
    if (active?.supportsReasoning) {
      effort.disabled = generating;
      effort.hidden = false;
      effort.innerHTML = '<option value="default">默认</option>' + map(efforts, (item) =>
        `<option value="${escapeHtml(item)}">${escapeHtml(EFFORT_LABELS[item] || item)}</option>`).join('');
      effort.value = includes(['default', ...efforts], selectedEffort) ? selectedEffort : 'default';
    } else {
      effort.hidden = true;
      effort.disabled = true;
    }
  }
  if (trigger) {
    trigger.disabled = generating;
    if (generating) onClose?.();
  }
  if (displayName) {
    displayName.textContent = active?.name || '选择模型';
    displayName.title = active?.name || '';
  }
  if (effortBadge) {
    effortBadge.hidden = !active?.supportsReasoning;
    if (active?.supportsReasoning) {
      effortBadge.textContent = selectedEffort === 'default'
        ? '思考'
        : `思考 · ${EFFORT_LABELS[selectedEffort] || selectedEffort}`;
      effortBadge.title = `思考强度：${EFFORT_LABELS[selectedEffort] || selectedEffort}`;
    }
  }
  if (dropdown) {
    const modelIdsKey = chatModels.map(item => item.id).join(',');
    const effortsKey = active?.supportsReasoning ? ['default', ...efforts].join(',') : '';
    const activeId = active?.id ?? '';
    if (
      !dropdown.hidden &&
      dropdown.dataset.renderedModelId === activeId &&
      dropdown.dataset.renderedModels === modelIdsKey &&
      dropdown.dataset.renderedEfforts === effortsKey &&
      active?.supportsReasoning
    ) {
      for (const pill of dropdown.querySelectorAll<HTMLElement>('.effort-pill')) {
        const isSelected = pill.dataset.effort === selectedEffort;
        pill.classList.toggle('is-active', isSelected);
        pill.setAttribute('aria-checked', String(isSelected));
      }
      syncEffortIndicator(dropdown, true);
    } else {
      const modelItems = map(chatModels, (item) => {
        const isActive = item.id === active?.id;
        return `
          <button type="button" class="dropdown-model-item ${isActive ? 'is-active' : ''}" role="option" aria-selected="${isActive}" data-model-id="${escapeHtml(item.id)}">
            <div class="dropdown-model-info"><span class="dropdown-model-name">${escapeHtml(item.name)}</span>
              <div class="dropdown-model-tags">
                ${item.supportsReasoning ? '<span class="model-tag reasoning">思考</span>' : ''}
                ${item.supportsVision ? '<span class="model-tag vision">视觉</span>' : ''}
              </div>
            </div>${isActive ? `<span class="dropdown-check">${icon('check')}</span>` : ''}
          </button>`;
      }).join('') || '<p class="dropdown-model-empty">请在设置中添加对话模型。</p>';
      const effortHtml = active?.supportsReasoning
        ? `<div class="dropdown-section"><span class="dropdown-section-title">思考强度</span><div class="dropdown-effort-pills" role="radiogroup" aria-label="思考强度">${
          map(['default', ...efforts], (item) => {
            const isSelected = selectedEffort === item;
            return `<button type="button" class="effort-pill ${isSelected ? 'is-active' : ''}" role="radio" aria-checked="${isSelected}" data-effort="${escapeHtml(item)}">${escapeHtml(EFFORT_LABELS[item] || item)}</button>`;
          }).join('')
        }</div></div>`
        : '';
      dropdown.innerHTML = `<div class="dropdown-header"><span>选择模型</span><button type="button" class="dropdown-settings-link" id="dropdown-open-settings" title="管理模型"><i data-icon="settings"></i></button></div><div class="dropdown-model-list">${modelItems}</div>${effortHtml}`;
      dropdown.dataset.renderedModelId = activeId;
      dropdown.dataset.renderedModels = modelIdsKey;
      dropdown.dataset.renderedEfforts = effortsKey;
      (hydrateIcons as (container: ParentNode) => void)(dropdown);
      syncEffortIndicator(dropdown, false);
    }
  }
  return { model: active, config: normalized };
}

export function toggleModelDropdown(force?: boolean): void {
  const dropdown = $('#model-dropdown') as HTMLElement | null;
  const trigger = $('#model-trigger') as HTMLButtonElement | null;
  if (!dropdown || !trigger) return;
  const show = force !== undefined ? Boolean(force) : dropdown.hidden;
  dropdown.hidden = !show;
  trigger.setAttribute('aria-expanded', String(show));
  if (show) {
    dropdown.ownerDocument?.defaultView?.requestAnimationFrame?.(() => {
      if (!dropdown.hidden) syncEffortIndicator(dropdown, false);
    });
  }
}

export function selectModelOption(config: Parameters<typeof normalizeProviderConfig>[0], modelId?: string): ModelProfile | null {
  const normalized = normalizeProviderConfig(config);
  return normalized?.models?.find((model) => model.kind !== 'image' && model.id === modelId) || null;
}
