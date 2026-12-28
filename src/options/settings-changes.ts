import type { ModelProfile, ProviderConfig } from '../types/domain.ts';

type ModelCapabilities = Pick<ModelProfile, 'supportsReasoning' | 'supportsVision' | 'supportsTools'> & { kind: string };
export function capabilityLabels(model: ModelCapabilities): string[] {
  if (model.kind === 'image') return ['生图'];
  return [
    model.supportsVision === true ? '视觉' : '',
    model.supportsReasoning === true ? '推理' : '',
    model.supportsTools === true ? '工具调用' : '',
  ].filter(Boolean);
}

type Config = Pick<ProviderConfig, 'endpointUrl' | 'apiKey' | 'models' | 'routes' | 'webSearchEnabled'
  | 'webSearchEndpoint' | 'webFetchEndpoint' | 'selectedImageModelId' | 'selectedModelId'>;

export function generationFields(model: ModelProfile) {
  return {
    'model-kind': model.kind,
    'context-length': model.contextLength,
    'max-tokens': model.maxOutputTokens,
    'temperature': model.temperature,
    'reasoning-enabled': Boolean(model.supportsReasoning),
    'vision-enabled': Boolean(model.supportsVision),
    'reasoning-effort': model.reasoningDefaultEffort || 'default',
  };
}

function commonFields(config: Config) {
  const routeFor = (purpose: 'compression' | 'suggestions' | 'conversation-title') =>
    config.routes?.find(route => route.purposes?.includes(purpose))?.id ?? '';
  return {
    'endpoint-url': config.endpointUrl,
    'api-key': config.apiKey,
    'web-search-endpoint': config.webSearchEndpoint,
    'web-fetch-endpoint': config.webFetchEndpoint,
    'web-research-enabled': config.webSearchEnabled,
    'image-model-select': config.selectedImageModelId || '',
    'route-purpose-compression': routeFor('compression'),
    'route-purpose-suggestions': routeFor('suggestions'),
    'route-purpose-title': routeFor('conversation-title'),
  };
}

/** Compare the submitted draft, not a later read of whichever model is open.
 * Only field names and model IDs leave this comparison. */
export function settingsChanges(saved: Config, draft: Config) {
  const fields = new Set<string>();
  const models = new Set<string>();
  const previous = commonFields(saved);
  const common = commonFields(draft);
  for (const key of Object.keys(common) as (keyof typeof common)[]) {
    if (previous[key] !== common[key]) fields.add(key);
  }
  const byId = new Map(saved.models.map(item => [item.id, item]));
  for (const [index, item] of draft.models.entries()) {
    const original = byId.get(item.id);
    if (saved.models[index]?.id !== item.id) models.add(item.id);
    if (!original) continue;
    const before = generationFields(original);
    const after = generationFields(item);
    for (const key of Object.keys(after) as (keyof typeof after)[]) {
      if (before[key] === after[key]) continue;
      models.add(item.id);
      if (draft.selectedModelId === item.id) fields.add(key);
    }
  }
  const routes = (saved.routes?.length ?? 0) !== (draft.routes?.length ?? 0)
    || (draft.routes ?? []).some((route, index) => saved.routes?.[index]?.id !== route.id);
  const library = models.size > 0 || draft.models.length !== saved.models.length || saved.selectedModelId !== draft.selectedModelId;
  return { fields, models, library, routes, dirty: fields.size > 0 || library || routes };
}

export function paintSettingsChanges(doc: Document, changes: ReturnType<typeof settingsChanges> | null, managed: boolean) {
  for (const label of doc.querySelectorAll<HTMLLabelElement>('#settings-form label[for]')) {
    label.toggleAttribute('data-setting-modified', !!changes?.fields.has(label.htmlFor));
  }
  for (const card of doc.querySelectorAll<HTMLElement>('[data-library-model-id]')) {
    card.toggleAttribute('data-setting-modified', !!changes?.models.has(card.dataset.libraryModelId!));
  }
  for (const detail of doc.querySelectorAll<HTMLDetailsElement>('.advanced-controls')) {
    detail.querySelector('summary')?.toggleAttribute('data-setting-modified', !!detail.querySelector('label[data-setting-modified]'));
  }
  for (const badge of doc.querySelectorAll<HTMLElement>('[data-save-mode]')) {
    const section = badge.closest('section')!;
    const dirty = (section.id === 'models-section' && changes?.library)
      || (section.id === 'providers-section' && changes?.routes)
      || !!section.querySelector('label[data-setting-modified]');
    const text = managed ? '账号托管 · 只读' : dirty ? '有修改待保存' : '保存后生效';
    if (badge.textContent !== text) badge.textContent = text;
    badge.toggleAttribute('data-setting-modified', !!dirty);
  }
}
