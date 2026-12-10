export interface Appearance {
  version: 1;
  font: 'system' | 'humanist' | 'serif' | 'rounded';
  bodyFontSize: 12 | 13 | 14 | 16 | 18 | 20;
  density: 'compact' | 'comfortable' | 'spacious';
  accent: 'forest' | 'matcha' | 'parchment' | 'ocean' | 'dusk' | 'wine';
  texture: 'none' | 'grain' | 'dots' | 'grid' | 'wood' | 'leaves' | 'ripple';
  leafSeed?: number;
  companion: 'dynamic' | 'static' | 'off';
  companionDoze: boolean;
  companionScroll: boolean;
  companionAccents: boolean;
  showContextMeter: boolean;
}

type AppearanceInput = Partial<Record<keyof Appearance | 'grain', unknown>>;

export const APPEARANCE_STORAGE_KEY = 'interfacePreferences';

export const DEFAULT_APPEARANCE: Readonly<Appearance> = Object.freeze({
  version: 1,
  font: 'system',
  bodyFontSize: 13,
  density: 'comfortable',
  accent: 'forest',
  texture: 'none',
  companion: 'dynamic',
  companionDoze: true,
  companionScroll: true,
  companionAccents: true,
  showContextMeter: false,
});

const FONTS = new Set(['system', 'humanist', 'serif', 'rounded']);
const BODY_FONT_SIZES = new Set([12, 13, 14, 16, 18, 20]);
const DENSITIES = new Set(['compact', 'comfortable', 'spacious']);
const ACCENTS = new Set(['forest', 'matcha', 'parchment', 'ocean', 'dusk', 'wine']);
const LEGACY_ACCENT_MAP = Object.freeze({ amber: 'parchment', tiffany: 'ocean', sage: 'matcha' });
const TEXTURES = new Set(['none', 'grain', 'dots', 'grid', 'wood', 'leaves', 'ripple']);

function normalizeAccent(value: unknown): Appearance['accent'] {
  if (ACCENTS.has(value as string)) return value as Appearance['accent'];
  if (Object.prototype.hasOwnProperty.call(LEGACY_ACCENT_MAP, value as PropertyKey)) return LEGACY_ACCENT_MAP[value as keyof typeof LEGACY_ACCENT_MAP] as Appearance['accent'];
  return DEFAULT_APPEARANCE.accent;
}

export function normalizeAppearance(value: AppearanceInput | null | undefined): Appearance {
  if (!value || typeof value !== 'object' || value.version !== 1) return { ...DEFAULT_APPEARANCE };
  return {
    version: 1,
    font: FONTS.has(value.font as string) ? value.font as Appearance['font'] : DEFAULT_APPEARANCE.font,
    bodyFontSize: BODY_FONT_SIZES.has(value.bodyFontSize as number) ? value.bodyFontSize as Appearance['bodyFontSize'] : DEFAULT_APPEARANCE.bodyFontSize,
    density: DENSITIES.has(value.density as string) ? value.density as Appearance['density'] : DEFAULT_APPEARANCE.density,
    accent: normalizeAccent(value.accent),
    texture: TEXTURES.has(value.texture as string) ? value.texture as Appearance['texture'] : value.texture == null && value.grain === true ? 'grain' : DEFAULT_APPEARANCE.texture,
    ...(Number.isInteger(value.leafSeed) && (value.leafSeed as number) >= 0 && (value.leafSeed as number) < 65536 ? { leafSeed: value.leafSeed as number } : {}),
    companion: ['dynamic', 'static', 'off'].includes(value.companion as string) ? value.companion as Appearance['companion'] : DEFAULT_APPEARANCE.companion,
    companionDoze: value.companionDoze !== false,
    companionScroll: value.companionScroll !== false,
    companionAccents: value.companionAccents !== false,
    showContextMeter: value.showContextMeter === true,
  };
}

export function applyAppearance(document: Pick<Document, 'documentElement' | 'defaultView'>, value: unknown): Appearance {
  const appearance = normalizeAppearance(value as AppearanceInput | null | undefined);
  const root = document.documentElement;
  root.dataset.font = appearance.font;
  root.dataset.bodyFontSize = String(appearance.bodyFontSize);
  root.dataset.density = appearance.density;
  root.dataset.accent = appearance.accent;
  root.dataset.texture = appearance.texture;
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
