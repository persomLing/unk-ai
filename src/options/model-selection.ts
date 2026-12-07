import type { ModelProfile } from '../types/domain.ts';
export interface ModelGenerationSettings {
  kind?: ModelProfile['kind'];
  contextLength?: number | null;
  maxOutputTokens?: number | null;
  temperature?: number | null;
  reasoningEnabled?: boolean;
  visionEnabled?: boolean;
  reasoningEffort?: string;
}
interface ModelSelectionOptions {
  getProfiles: () => readonly ModelProfile[];
  setProfiles: (profiles: ModelProfile[]) => void;
  readGeneration: () => ModelGenerationSettings;
}

import { updateProfileGenerationSettings } from '../utils/profiles.js';

export function updateModelDraft(profile: ModelProfile, settings: ModelGenerationSettings): ModelProfile {
  return { ...updateProfileGenerationSettings(profile, settings)!,
    kind: settings.kind === 'image' ? 'image' : 'chat',
    contextLength: settings.contextLength ?? null,
    maxOutputTokens: settings.maxOutputTokens ?? null,
    temperature: settings.temperature ?? null };
}

/** Keep the model being edited independent of the model discovery dropdown. */
export function createModelSelection({ getProfiles, setProfiles, readGeneration }: ModelSelectionOptions) {
  let selectedId = '';
  const current = () => getProfiles().find(profile => profile.id === selectedId) || getProfiles()[0] || null;
  function remember() {
    const profile = current();
    if (!profile) return;
    const settings = readGeneration();
    setProfiles(getProfiles().map(item => item.id === profile.id ? updateModelDraft(item, settings) : item));
  }
  function reset(id?: string) {
    selectedId = getProfiles().some(profile => profile.id === id) ? id! : getProfiles()[0]?.id || '';
    return current();
  }
  function select(id?: string) {
    if (!getProfiles().some(profile => profile.id === id)) return null;
    remember();
    return reset(id);
  }
  return Object.freeze({ current, remember, reset, select });
}
