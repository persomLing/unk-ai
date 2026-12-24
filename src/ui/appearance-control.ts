import type { Appearance, AppearanceInput } from '../utils/appearance-preferences.ts';
import { normalizeAppearance, APPEARANCE_STORAGE_KEY } from '../utils/appearance-preferences.ts';
import {
  PIXEL_DAY_THEME_ID,
  applyPixelDayTokens,
  clearPixelDayTokens,
  readStoredPixelDayHour,
} from '../sidepanel/features/welcome/pixel-day-palette.ts';
export { normalizeAppearance, APPEARANCE_STORAGE_KEY, DEFAULT_APPEARANCE, type Appearance, type SeasonalTheme } from '../utils/appearance-preferences.ts';

export function applyAppearance(document: Pick<Document, 'documentElement' | 'defaultView'>, value: unknown): Appearance {
  const appearance = normalizeAppearance(value as AppearanceInput | null | undefined);
  const root = document.documentElement;
  root.dataset.font = appearance.font;
  root.dataset.bodyFontSize = String(appearance.bodyFontSize);
  root.dataset.density = appearance.density;
  root.dataset.accent = appearance.accent;
  root.dataset.texture = appearance.texture;
  root.dataset.seasonal = appearance.seasonalTheme;
  if (appearance.seasonalTheme === PIXEL_DAY_THEME_ID) {
    applyPixelDayTokens(document, readStoredPixelDayHour(document.defaultView?.localStorage));
  } else {
    clearPixelDayTokens(document);
  }
  if (appearance.leafSeed != null) root.style?.setProperty('--leaf-seed', String(appearance.leafSeed));
  else root.style?.removeProperty('--leaf-seed');
  root.dataset.companion = appearance.companion;
  for (const key of ['companionDoze', 'companionScroll', 'companionAccents'] as const) {
    root.dataset[key] = appearance[key] ? 'on' : 'off';
  }
  root.dataset.showContextMeter = appearance.showContextMeter ? 'on' : 'off';
  root.dataset.grain = appearance.texture === 'grain' ? 'on' : 'off';
  try { document.defaultView!.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance)); } catch {}
  return appearance;
}
