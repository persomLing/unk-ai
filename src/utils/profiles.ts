import type { ModelProfile, ModelRoute, ProviderConfig, RequestProfile } from '../types/domain.ts';

interface RawProfile {
  id?: unknown;
  model?: unknown;
  kind?: unknown;
  endpointUrl?: unknown;
  name?: unknown;
  description?: unknown;
  contextLength?: unknown;
  maxOutputTokens?: unknown;
  maxTokens?: unknown;
  temperature?: unknown;
  supportsReasoning?: unknown;
  reasoningEnabled?: unknown;
  supportsVision?: unknown;
  supportsTools?: unknown;
  visionEnabled?: unknown;
  reasoningEfforts?: unknown;
  reasoningDefaultEffort?: unknown;
  reasoningEffort?: unknown;
}

type GenerationSettings = Pick<RawProfile, 'contextLength' | 'maxOutputTokens' | 'temperature' | 'reasoningEnabled' | 'visionEnabled' | 'reasoningEffort'>;

interface RawProviderConfig extends RawProfile {
  routes?: ProviderConfig['routes'];
  version?: number;
  apiKey?: unknown;
  temperature?: string | number | null;
  webSearchEndpoint?: unknown;
  webFetchEndpoint?: unknown;
  webSearchEnabled?: unknown;
  webFetchEnabled?: unknown;
  models?: readonly (RawProfile | null)[];
  selectedModelId?: unknown;
  selectedModelName?: unknown;
  selectedEffort?: unknown;
  selectedImageModelId?: unknown;
}

interface RequestOverrides {
  exactModel?: boolean;
  modelId?: string;
  reasoningEnabled?: boolean | null;
  effort?: string;
  contextLength?: number | string | null;
  maxTokens?: number | string | null;
  temperature?: number | null;
}

const DEFAULT_REASONING_EFFORTS = ['low', 'medium', 'high'];
export const DEFAULT_WEB_SEARCH_ENDPOINT = 'web_search';
export const DEFAULT_WEB_FETCH_ENDPOINT = 'web_fetch';

function endpointName(value: unknown, fallback: string): string {
  const normalized = String(value || '').trim().replace(/^\/+|\/+$/g, '');
  return normalized || fallback;
}

function capability(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

const ROUTED_PURPOSES = new Set(['compression', 'suggestions', 'conversation-title']);

function validBaseUrl(value: unknown, independent = false): string | null {
  try {
    const url = new URL(String(value || '').trim());
    const allowedHttp = url.protocol === 'http:' && (!independent || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
    return !url.username && !url.password && !url.search && !url.hash && (url.protocol === 'https:' || allowedHttp)
      ? url.href.replace(/\/$/, '') : null;
  } catch { return null; }
}

function normalizeRoute(route: ModelRoute | null | undefined, profileIds: Set<string>): ModelRoute | null {
  if (!route || typeof route !== 'object') return null;
  const endpointUrl = validBaseUrl(route.endpointUrl, true);
  if (route.version !== 1 || !/^unk-route:[a-z0-9-]+$/i.test(route.id) || !profileIds.has(route.id)
    || route.id.length > 200 || typeof route.remote !== 'string' || !route.remote.trim() || route.remote.length > 180
    || typeof route.apiKey !== 'string' || route.apiKey.length > 4096 || !endpointUrl || endpointUrl.length > 2048) return null;
  const purposes = Array.isArray(route.purposes)
    ? [...new Set(route.purposes.filter(purpose => ROUTED_PURPOSES.has(purpose)))] : [];
  return { version: 1, id: route.id, remote: route.remote.trim(), endpointUrl, apiKey: route.apiKey, ...(purposes.length ? { purposes } : {}) };
}

/** A library is usable with a shared endpoint or with one explicit route per model. */
export function providerConfigUsable(config: Pick<RawProviderConfig, 'endpointUrl' | 'models' | 'routes'> | null | undefined): boolean {
  if (!config || !Array.isArray(config.models)) return false;
  const models = config.models.map(normalizeProfile).filter((model): model is ModelProfile => model !== null);
  if (!models.length || !models.some(model => model.kind === 'chat')) return false;
  const routed = new Set(normalizeRoutes(config.routes, models).map(route => route.id));
  const shared = Boolean(validBaseUrl(config.endpointUrl));
  return models.every(model => model.id.startsWith('unk-route:') ? routed.has(model.id) : shared);
}

function normalizeRoutes(input: ModelRoute[] | undefined, models: ModelProfile[]): ModelRoute[] {
  if (!Array.isArray(input) || !input.length) return [];
  const ids = new Set(models.map(model => model.id));
  const ambiguous = new Set<string>();
  const seen = new Set<string>();
  for (const group of [models, input]) {
    seen.clear();
    for (const item of group) {
      if (typeof item?.id !== 'string') continue;
      if (seen.has(item.id)) ambiguous.add(item.id);
      seen.add(item.id);
    }
  }
  const chatIds = new Set(models.filter(model => model.kind === 'chat').map(model => model.id));
  const routes = input.map(route => normalizeRoute(route, ids))
    .filter((route): route is ModelRoute => Boolean(route && !ambiguous.has(route.id)));
  for (const route of routes) if (!chatIds.has(route.id)) delete route.purposes;
  for (const purpose of ROUTED_PURPOSES) {
    const matches = routes.filter(route => route.purposes?.includes(purpose));
    if (matches.length > 1) for (const route of matches) {
      route.purposes = route.purposes?.filter(value => value !== purpose);
    }
  }
  return routes;
}

export function modelKey(model: Pick<RawProfile, 'endpointUrl' | 'id' | 'model'> | null | undefined): string {
  return `${model?.endpointUrl || ''}\u0000${model?.id || model?.model || ''}`;
}

export function normalizeEffort(value: unknown, fallback = 'default'): string {
  const normalized = String(value || '').trim();
  return normalized || fallback;
}

/** Normalize one saved model, keeping old single-model configs compatible. */
export function normalizeProfile(profile: RawProfile | null | undefined): ModelProfile | null {
  if (!profile || typeof profile !== 'object') return null;
  const id = String(profile.id || profile.model || '').trim();
  if (!id) return null;
  const efforts = Array.isArray(profile.reasoningEfforts)
    ? [...new Set(profile.reasoningEfforts.map((effort: unknown) => String(effort).trim()).filter(Boolean))]
    : [];
  return {
    id,
    kind: profile.kind === 'image' ? 'image' : 'chat',
    endpointUrl: String(profile.endpointUrl || ''),
    name: String(profile.name || id),
    description: String(profile.description || ''),
    contextLength: Number(profile.contextLength) || null,
    maxOutputTokens: Number(profile.maxOutputTokens ?? profile.maxTokens) || null,
    temperature: profile.temperature !== undefined && profile.temperature !== null && profile.temperature !== ''
      ? Number(profile.temperature)
      : null,
    supportsReasoning: capability(profile.supportsReasoning ?? profile.reasoningEnabled),
    supportsVision: capability(profile.supportsVision ?? profile.visionEnabled),
    ...(profile.kind !== 'image' && profile.supportsTools === true ? { supportsTools: true } : {}),
    reasoningEfforts: efforts.length ? efforts : DEFAULT_REASONING_EFFORTS,
    reasoningDefaultEffort: normalizeEffort(profile.reasoningDefaultEffort || profile.reasoningEffort),
  };
}

/** Convert editable controls to canonical fields, including explicit false. */
export function updateProfileGenerationSettings(profile: RawProfile, settings: GenerationSettings): ModelProfile | null {
  return normalizeProfile({
    ...profile,
    contextLength: settings.contextLength ?? null,
    maxOutputTokens: settings.maxOutputTokens ?? null,
    temperature: settings.temperature ?? null,
    supportsReasoning: Boolean(settings.reasoningEnabled),
    supportsVision: Boolean(settings.visionEnabled),
    reasoningDefaultEffort: normalizeEffort(settings.reasoningEffort),
  });
}

export function credentialForModel(endpointUrl: unknown, apiKey: unknown): string {
  return `${String(endpointUrl || '').trim()}\u0000${String(apiKey || '')}`;
}

/** Read models from either the new library or the previous single-model shape. */
export function normalizeProviderConfig(config: RawProviderConfig | null | undefined): ProviderConfig | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  const hasExplicitLibrary = Array.isArray(config.models) && config.models.length > 0;
  let profiles: ModelProfile[] = hasExplicitLibrary
    ? config.models!.map(normalizeProfile).filter(Boolean) as ModelProfile[]
    : [];
  if (!profiles.length && config.model) profiles = [normalizeProfile(config)!];
  const routes = normalizeRoutes(config.routes, profiles);
  profiles = profiles.map((profile) => ({ ...profile, endpointUrl: routes.find(r=>r.id===profile.id)?.endpointUrl || profile.endpointUrl || String(config.endpointUrl || '') }));
  const chatProfiles = profiles.filter((profile) => profile.kind !== 'image');
  const selected = chatProfiles.find((profile) => profile.id === config.selectedModelId)
    || chatProfiles.find((profile) => profile.id === config.model)
    || chatProfiles[0]
    || null;
  const selectedImage = profiles.find((profile) => profile.kind === 'image' && profile.id === config.selectedImageModelId) || null;
  return {
    version: 4,
    ...(routes.length?{routes}:{}),
    endpointUrl: String(config.endpointUrl || ''),
    apiKey: String(config.apiKey || ''),
    webSearchEndpoint: endpointName(config.webSearchEndpoint, DEFAULT_WEB_SEARCH_ENDPOINT),
    webFetchEndpoint: endpointName(config.webFetchEndpoint, DEFAULT_WEB_FETCH_ENDPOINT),
    webSearchEnabled: config.webSearchEnabled !== false,
    webFetchEnabled: config.webFetchEnabled !== false,
    temperature: config.temperature,
    contextLength: hasExplicitLibrary ? (selected?.contextLength || null) : (Number(config.contextLength) || selected?.contextLength || null),
    maxTokens: hasExplicitLibrary ? (selected?.maxOutputTokens || null) : (Number(config.maxTokens) || selected?.maxOutputTokens || null),
    selectedModelId: selected?.id || '',
    selectedModelName: String(config.selectedModelName || selected?.name || selected?.id || ''),
    selectedEffort: normalizeEffort(config.selectedEffort || selected?.reasoningDefaultEffort),
    selectedImageModelId: selectedImage?.id || '',
    models: profiles,
  };
}

export function selectedModel(config: RawProviderConfig | null | undefined): ModelProfile | null {
  const normalized = normalizeProviderConfig(config);
  if (!normalized) return null;
  return normalized.models.find((model) => model.kind !== 'image' && model.id === normalized.selectedModelId)
    || normalized.models.find((model) => model.kind !== 'image') || null;
}

/** The configured image-generation model, or null when none is selected. */
export function selectedImageModel(config: RawProviderConfig | null | undefined): ModelProfile | null {
  const normalized = normalizeProviderConfig(config);
  if (!normalized) return null;
  return normalized.models.find((model) => model.kind === 'image' && model.id === normalized.selectedImageModelId) || null;
}

/** Build request-level settings for the selected model without mutating config. */
export function requestProfile(config: RawProviderConfig | null | undefined, overrides: RequestOverrides = {}): RequestProfile | null {
  const normalized = normalizeProviderConfig(config);
  if (!normalized) return null;
  const chatModels = normalized.models.filter((item) => item.kind !== 'image');
  const selectedId = overrides.exactModel ? overrides.modelId : overrides.modelId || normalized.selectedModelId;
  const model = chatModels.find((item) => item.id === selectedId) || (overrides.exactModel ? null : chatModels[0]);
  if (!model) return null;
  const reasoningEnabled = overrides.reasoningEnabled ?? model.supportsReasoning;
  const effort = normalizeEffort(overrides.effort || normalized.selectedEffort || model.reasoningDefaultEffort);
  const storedTemperature = normalized.temperature !== undefined && normalized.temperature !== null
    && normalized.temperature !== ''
    ? Number(normalized.temperature)
    : null;
  const temperature = overrides.temperature ?? model.temperature ?? storedTemperature;
  const imageModel = normalized.models.find((item) => item.kind === 'image' && item.id === normalized.selectedImageModelId) || null;
  const isSelected = model.id === normalized.selectedModelId;
  const fallbackContextLength = isSelected ? normalized.contextLength : null;
  const fallbackMaxTokens = isSelected ? normalized.maxTokens : null;
  const route=normalized.routes?.find(r=>r.id===model.id);
  if (model.id.startsWith('unk-route:') && !route) return null;
  const image=normalized.routes?.find(r=>r.id===imageModel?.id);
  if (imageModel?.id.startsWith('unk-route:') && !image) return null;
  return {
    endpointUrl: route?.endpointUrl ?? normalized.endpointUrl,
    apiKey: route?.apiKey ?? normalized.apiKey,
    ...(route?{remoteModel:route.remote}:{}),
    ...(normalized.routes?.some(item=>item.purposes?.length)?{auxiliary:normalized.routes.filter(item=>item.purposes?.length)}:{}),
    webSearchEndpoint: normalized.webSearchEndpoint,
    webFetchEndpoint: normalized.webFetchEndpoint,
    webSearchEnabled: normalized.webSearchEnabled,
    webFetchEnabled: normalized.webFetchEnabled,
    model: model.id,
    temperature,
    contextLength: Number(overrides.contextLength) || Number(model.contextLength) || fallbackContextLength || 128000,
    maxTokens: Number(overrides.maxTokens) || Number(model.maxOutputTokens) || fallbackMaxTokens || undefined,
    reasoningEnabled,
    reasoningEffort: effort,
    reasoningEfforts: model.reasoningEfforts.slice(),
    supportsVision: model.supportsVision,
    ...(imageModel ? { imageProfile: { model: imageModel.id, ...(image || route ? {
      endpointUrl:image?.endpointUrl ?? normalized.endpointUrl,apiKey:image?.apiKey ?? normalized.apiKey,
      remoteModel:image?.remote || imageModel.id,
    }:{}) } } : {}),
  };
}
