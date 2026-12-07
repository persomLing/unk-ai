import type { ModelProfile, ProviderConfig, RequestProfile } from '../types/domain.ts';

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
  visionEnabled?: unknown;
  reasoningEfforts?: unknown;
  reasoningDefaultEffort?: unknown;
  reasoningEffort?: unknown;
}

type GenerationSettings = Pick<RawProfile, 'contextLength' | 'maxOutputTokens' | 'temperature' | 'reasoningEnabled' | 'visionEnabled' | 'reasoningEffort'>;

interface RawProviderConfig extends RawProfile {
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
  profiles = profiles.map((profile) => ({ ...profile, endpointUrl: profile.endpointUrl || String(config.endpointUrl || '') }));
  const chatProfiles = profiles.filter((profile) => profile.kind !== 'image');
  const selected = chatProfiles.find((profile) => profile.id === config.selectedModelId)
    || chatProfiles.find((profile) => profile.id === config.model)
    || chatProfiles[0]
    || null;
  const selectedImage = profiles.find((profile) => profile.kind === 'image' && profile.id === config.selectedImageModelId) || null;
  return {
    version: 4,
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
  return {
    endpointUrl: normalized.endpointUrl,
    apiKey: normalized.apiKey,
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
    ...(imageModel ? { imageProfile: { model: imageModel.id } } : {}),
  };
}
