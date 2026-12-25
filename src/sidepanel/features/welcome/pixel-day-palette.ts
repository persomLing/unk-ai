export type PixelWeatherCondition = 'mist' | 'sunny' | 'cloudy' | 'rain' | 'sunset' | 'night';

export interface PixelHourSlot {
  hour: number;
  temp: number;
  condition: PixelWeatherCondition;
  label: string;
  rain: number;
  cloud: number;
}

export interface PixelSceneColors {
  skyTop: string;
  skyMid: string;
  skyHorizon: string;
  mountainFar: string;
  mountainNear: string;
  trees: string;
  cabinWall: string;
  cabinRoof: string;
  cabinWindow: string;
  waterTop: string;
  waterBottom: string;
  celestial: string;
  reflection: string;
  cloud: string;
  rain: string;
}

export interface PixelUiTokens {
  isNight: boolean;
  surface: string;
  surfaceAlt: string;
  surfaceCard: string;
  surfaceGlass: string;
  rail: string;
  ink: string;
  inkSecondary: string;
  muted: string;
  subtle: string;
  line: string;
  lineStrong: string;
  teal: string;
  tealDark: string;
  tealLight: string;
  onTeal: string;
  accentSwatch: string;
  pixelGround: string;
  pixelScrim: string;
  pixelSkyTop: string;
  pixelSkyMid: string;
  pixelSkyHorizon: string;
  pixelAmbientGlow: string;
}

export interface PixelDayState {
  hour: number;
  slotIndex: number;
  slot: PixelHourSlot;
  caption: string;
  scene: PixelSceneColors;
  ui: PixelUiTokens;
  starOpacity: number;
  windowGlow: number;
  rainIntensity: number;
  cloudDensity: number;
  birdOpacity: number;
}

export const PIXEL_DAY_THEME_ID = 'pixel-day';
export const PIXEL_DAY_HOUR_STORAGE_KEY = 'pixelDayHour';
export const DEFAULT_PIXEL_DAY_HOUR = 11;
export const DEFAULT_PIXEL_NIGHT_HOUR = 22;
export const OVERCAST_RAIN_INTENSITY = .45;

export const PIXEL_DAY_SCHEDULE: readonly PixelHourSlot[] = Object.freeze([
  { hour: 0, temp: 7, condition: 'night', label: '深夜星河', rain: 0, cloud: 0.08 },
  { hour: 1, temp: 6, condition: 'night', label: '深夜星河', rain: 0, cloud: 0.08 },
  { hour: 2, temp: 6, condition: 'night', label: '静谧子夜', rain: 0, cloud: 0.1 },
  { hour: 3, temp: 6, condition: 'night', label: '静谧子夜', rain: 0, cloud: 0.12 },
  { hour: 4, temp: 6, condition: 'night', label: '微明前夜', rain: 0, cloud: 0.16 },
  { hour: 5, temp: 7, condition: 'mist', label: '破晓晨雾', rain: 0, cloud: 0.25 },
  { hour: 6, temp: 8, condition: 'mist', label: '晨雾微光', rain: 0, cloud: 0.28 },
  { hour: 7, temp: 9, condition: 'mist', label: '日出晨雾', rain: 0, cloud: 0.24 },
  { hour: 8, temp: 11, condition: 'sunny', label: '晴朗清晨', rain: 0, cloud: 0.18 },
  { hour: 9, temp: 13, condition: 'sunny', label: '晴空初暖', rain: 0, cloud: 0.16 },
  { hour: 10, temp: 15, condition: 'sunny', label: '澄澈晴空', rain: 0, cloud: 0.18 },
  { hour: 11, temp: 16, condition: 'sunny', label: '日光和煦', rain: 0, cloud: 0.2 },
  { hour: 12, temp: 18, condition: 'sunny', label: '晴午潋滟', rain: 0, cloud: 0.22 },
  { hour: 13, temp: 18, condition: 'cloudy', label: '云影漫山', rain: 0, cloud: 0.56 },
  { hour: 14, temp: 17, condition: 'cloudy', label: '薄云渐合', rain: 0.15, cloud: 0.72 },
  { hour: 15, temp: 14, condition: 'rain', label: '骤雨涟漪', rain: 0.95, cloud: 0.92 },
  { hour: 16, temp: 13, condition: 'rain', label: '细雨湖烟', rain: 0.75, cloud: 0.85 },
  { hour: 17, temp: 14, condition: 'cloudy', label: '雨霁云开', rain: 0.1, cloud: 0.48 },
  { hour: 18, temp: 13, condition: 'sunset', label: '晚霞渐染', rain: 0, cloud: 0.34 },
  { hour: 19, temp: 11, condition: 'sunset', label: '日落熔金', rain: 0, cloud: 0.28 },
  { hour: 20, temp: 10, condition: 'night', label: '暮色初星', rain: 0, cloud: 0.18 },
  { hour: 21, temp: 9, condition: 'night', label: '明月映湖', rain: 0, cloud: 0.12 },
  { hour: 22, temp: 8, condition: 'night', label: '晴朗星夜', rain: 0, cloud: 0.08 },
  { hour: 23, temp: 7, condition: 'night', label: '晴朗星夜', rain: 0, cloud: 0.08 },
]);

interface SceneKeyframe {
  hour: number;
  scene: PixelSceneColors;
  ui: Omit<
    PixelUiTokens,
    'isNight' | 'surfaceGlass' | 'line' | 'lineStrong' | 'pixelScrim' | 'pixelSkyTop' | 'pixelSkyMid' | 'pixelSkyHorizon' | 'pixelAmbientGlow'
  >;
  ambientGlow: string;
  starOpacity: number;
  windowGlow: number;
  birdOpacity: number;
}

const KEYFRAMES: readonly SceneKeyframe[] = [
  {
    hour: 0,
    scene: {
      skyTop: '#0d132b',
      skyMid: '#18244b',
      skyHorizon: '#283968',
      mountainFar: '#1b2646',
      mountainNear: '#121a33',
      trees: '#0b1224',
      cabinWall: '#222b44',
      cabinRoof: '#141a2d',
      cabinWindow: '#ffd876',
      waterTop: '#162246',
      waterBottom: '#0b1124',
      celestial: '#f7f1d0',
      reflection: '#d9d3a9',
      cloud: '#2e3e69',
      rain: '#8aa4c9',
    },
    ui: {
      surface: '#171e33',
      surfaceAlt: '#101627',
      surfaceCard: '#1e2742',
      rail: '#141a2e',
      ink: '#e7edf8',
      inkSecondary: '#bdc8e0',
      muted: '#8f9ebc',
      subtle: '#687796',
      teal: '#7ea8f8',
      tealDark: '#9cbcf9',
      tealLight: '#6590e3',
      onTeal: '#0d1526',
      accentSwatch: '#7ea8f8',
      pixelGround: '#131b33',
    },
    ambientGlow: '#4468b8',
    starOpacity: 1,
    windowGlow: 1,
    birdOpacity: 0,
  },
  {
    hour: 4.8,
    scene: {
      skyTop: '#1c1f40',
      skyMid: '#3d365c',
      skyHorizon: '#845e74',
      mountainFar: '#322b4c',
      mountainNear: '#211c36',
      trees: '#141225',
      cabinWall: '#352b44',
      cabinRoof: '#1f192c',
      cabinWindow: '#ffda85',
      waterTop: '#3e3659',
      waterBottom: '#1a1b34',
      celestial: '#f9e9c8',
      reflection: '#d9b9a6',
      cloud: '#6b5575',
      rain: '#a095b3',
    },
    ui: {
      surface: '#211f34',
      surfaceAlt: '#171628',
      surfaceCard: '#2b2742',
      rail: '#1c1b2f',
      ink: '#ede8f5',
      inkSecondary: '#c7bdd6',
      muted: '#998eb0',
      subtle: '#746a8c',
      teal: '#c48cb8',
      tealDark: '#d8a6cd',
      tealLight: '#aa739e',
      onTeal: '#1e1320',
      accentSwatch: '#c48cb8',
      pixelGround: '#241e38',
    },
    ambientGlow: '#96638c',
    starOpacity: 0.45,
    windowGlow: 0.72,
    birdOpacity: 0.25,
  },
  {
    hour: 6.8,
    scene: {
      skyTop: '#8f697d',
      skyMid: '#d4988f',
      skyHorizon: '#f6caa9',
      mountainFar: '#936e7e',
      mountainNear: '#6b4d61',
      trees: '#433344',
      cabinWall: '#6f5158',
      cabinRoof: '#433039',
      cabinWindow: '#ffdfa0',
      waterTop: '#d7a194',
      waterBottom: '#7e5c6f',
      celestial: '#fff1cc',
      reflection: '#f9d7ad',
      cloud: '#f6d5bf',
      rain: '#c8b4be',
    },
    ui: {
      surface: '#fff9f6',
      surfaceAlt: '#f9ede6',
      surfaceCard: '#f2dfd5',
      rail: '#f5e6de',
      ink: '#312127',
      inkSecondary: '#5d464e',
      muted: '#7f6770',
      subtle: '#9d868e',
      teal: '#b95f5b',
      tealDark: '#984744',
      tealLight: '#cf7773',
      onTeal: '#fffaf7',
      accentSwatch: '#df998c',
      pixelGround: '#f3d6c8',
    },
    ambientGlow: '#f0a88a',
    starOpacity: 0.04,
    windowGlow: 0.28,
    birdOpacity: 0.88,
  },
  {
    hour: 11.5,
    scene: {
      skyTop: '#2c6ec4',
      skyMid: '#5ea1e0',
      skyHorizon: '#b9dcf5',
      mountainFar: '#5c84ad',
      mountainNear: '#3e627e',
      trees: '#28494c',
      cabinWall: '#7f5e48',
      cabinRoof: '#4e392d',
      cabinWindow: '#d7e6ed',
      waterTop: '#67a6db',
      waterBottom: '#32679e',
      celestial: '#fff7d4',
      reflection: '#f4f6dc',
      cloud: '#f6f8fa',
      rain: '#b5d1e5',
    },
    ui: {
      surface: '#fbfcfa',
      surfaceAlt: '#f0f4f5',
      surfaceCard: '#e4ecf0',
      rail: '#eaf0f3',
      ink: '#1f2b36',
      inkSecondary: '#475766',
      muted: '#667887',
      subtle: '#8696a5',
      teal: '#2e6ea6',
      tealDark: '#215685',
      tealLight: '#4786bd',
      onTeal: '#ffffff',
      accentSwatch: '#7ab0e0',
      pixelGround: '#d8e7f2',
    },
    ambientGlow: '#73b3eb',
    starOpacity: 0,
    windowGlow: 0,
    birdOpacity: 1,
  },
  {
    hour: 15.2,
    scene: {
      skyTop: '#495d68',
      skyMid: '#687d86',
      skyHorizon: '#94a7ad',
      mountainFar: '#52656d',
      mountainNear: '#3b4c53',
      trees: '#26353a',
      cabinWall: '#4d575b',
      cabinRoof: '#30393d',
      cabinWindow: '#f9e1a3',
      waterTop: '#657b84',
      waterBottom: '#3a4d55',
      celestial: '#c6d1d4',
      reflection: '#8b9fa6',
      cloud: '#7f9198',
      rain: '#d4e5eb',
    },
    ui: {
      surface: '#f5f8f9',
      surfaceAlt: '#e8eff0',
      surfaceCard: '#dce5e7',
      rail: '#e2eaec',
      ink: '#202b30',
      inkSecondary: '#48585f',
      muted: '#64757c',
      subtle: '#83939a',
      teal: '#3d6b75',
      tealDark: '#2d535c',
      tealLight: '#53828d',
      onTeal: '#ffffff',
      accentSwatch: '#8aa4ab',
      pixelGround: '#c4d1d4',
    },
    ambientGlow: '#7e9ca6',
    starOpacity: 0,
    windowGlow: 0.76,
    birdOpacity: 0,
  },
  {
    hour: 18.4,
    scene: {
      skyTop: '#6e283b',
      skyMid: '#c65037',
      skyHorizon: '#f5a54a',
      mountainFar: '#6d303c',
      mountainNear: '#471e2b',
      trees: '#2a141f',
      cabinWall: '#592929',
      cabinRoof: '#33171d',
      cabinWindow: '#ffd56a',
      waterTop: '#d76e3b',
      waterBottom: '#5e2431',
      celestial: '#ffe694',
      reflection: '#ffbc5e',
      cloud: '#eb8352',
      rain: '#f0b88f',
    },
    ui: {
      surface: '#fff8f2',
      surfaceAlt: '#f8ebe0',
      surfaceCard: '#f0dac8',
      rail: '#f4e3d4',
      ink: '#301d19',
      inkSecondary: '#5f3f37',
      muted: '#825d53',
      subtle: '#a27e73',
      teal: '#c2522b',
      tealDark: '#9e3e1d',
      tealLight: '#da6a42',
      onTeal: '#fffaf5',
      accentSwatch: '#e8965a',
      pixelGround: '#e6b885',
    },
    ambientGlow: '#e87e48',
    starOpacity: 0.16,
    windowGlow: 0.9,
    birdOpacity: 0.25,
  },
  {
    hour: 20.1,
    scene: {
      skyTop: '#1d1c3c',
      skyMid: '#432d54',
      skyHorizon: '#874a57',
      mountainFar: '#332445',
      mountainNear: '#211833',
      trees: '#140f22',
      cabinWall: '#3a2439',
      cabinRoof: '#221526',
      cabinWindow: '#ffd670',
      waterTop: '#4a2e4f',
      waterBottom: '#1a1530',
      celestial: '#fae9c0',
      reflection: '#d9aa89',
      cloud: '#6b3e5b',
      rain: '#9f87a8',
    },
    ui: {
      surface: '#211c30',
      surfaceAlt: '#171425',
      surfaceCard: '#2b233d',
      rail: '#1c182b',
      ink: '#eee7f4',
      inkSecondary: '#c9bdd4',
      muted: '#9b8eab',
      subtle: '#776b87',
      teal: '#e08e73',
      tealDark: '#eda58c',
      tealLight: '#c8775d',
      onTeal: '#241413',
      accentSwatch: '#e08e73',
      pixelGround: '#271d36',
    },
    ambientGlow: '#a6586e',
    starOpacity: 0.68,
    windowGlow: 0.98,
    birdOpacity: 0,
  },
  {
    hour: 21.8,
    scene: {
      skyTop: '#0d132b',
      skyMid: '#18244b',
      skyHorizon: '#283968',
      mountainFar: '#1c284b',
      mountainNear: '#131b36',
      trees: '#0b1224',
      cabinWall: '#232d48',
      cabinRoof: '#151b30',
      cabinWindow: '#ffd978',
      waterTop: '#18264d',
      waterBottom: '#0b1124',
      celestial: '#f7f1d0',
      reflection: '#ded7ad',
      cloud: '#2e3e69',
      rain: '#8aa4c9',
    },
    ui: {
      surface: '#171e33',
      surfaceAlt: '#101627',
      surfaceCard: '#1e2742',
      rail: '#141a2e',
      ink: '#e7edf8',
      inkSecondary: '#bdc8e0',
      muted: '#8f9ebc',
      subtle: '#687796',
      teal: '#7ea8f8',
      tealDark: '#9cbcf9',
      tealLight: '#6590e3',
      onTeal: '#0d1526',
      accentSwatch: '#7ea8f8',
      pixelGround: '#131b33',
    },
    ambientGlow: '#4468b8',
    starOpacity: 1,
    windowGlow: 1,
    birdOpacity: 0,
  },
  {
    hour: 24,
    scene: {
      skyTop: '#0d132b',
      skyMid: '#18244b',
      skyHorizon: '#283968',
      mountainFar: '#1b2646',
      mountainNear: '#121a33',
      trees: '#0b1224',
      cabinWall: '#222b44',
      cabinRoof: '#141a2d',
      cabinWindow: '#ffd876',
      waterTop: '#162246',
      waterBottom: '#0b1124',
      celestial: '#f7f1d0',
      reflection: '#d9d3a9',
      cloud: '#2e3e69',
      rain: '#8aa4c9',
    },
    ui: {
      surface: '#171e33',
      surfaceAlt: '#101627',
      surfaceCard: '#1e2742',
      rail: '#141a2e',
      ink: '#e7edf8',
      inkSecondary: '#bdc8e0',
      muted: '#8f9ebc',
      subtle: '#687796',
      teal: '#7ea8f8',
      tealDark: '#9cbcf9',
      tealLight: '#6590e3',
      onTeal: '#0d1526',
      accentSwatch: '#7ea8f8',
      pixelGround: '#131b33',
    },
    ambientGlow: '#4468b8',
    starOpacity: 1,
    windowGlow: 1,
    birdOpacity: 0,
  },
];

export const PIXEL_UI_CSS_VARS: readonly string[] = Object.freeze([
  '--surface',
  '--surface-alt',
  '--surface-card',
  '--surface-glass',
  '--rail',
  '--ink',
  '--ink-secondary',
  '--muted',
  '--subtle',
  '--line',
  '--line-strong',
  '--teal',
  '--teal-dark',
  '--teal-light',
  '--on-teal',
  '--accent-swatch',
  '--pixel-ground',
  '--pixel-scrim',
  '--pixel-sky-top',
  '--pixel-sky-mid',
  '--pixel-sky-horizon',
  '--pixel-ambient-glow',
]);

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const num = Number.parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${((1 << 24) + (clamp(r) << 16) + (clamp(g) << 8) + clamp(b)).toString(16).slice(1)}`;
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

export function mixHex(a: string, b: string, t: number): string {
  const ratio = Math.max(0, Math.min(1, t));
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return rgbToHex(r1 + (r2 - r1) * ratio, g1 + (g2 - g1) * ratio, b1 + (b2 - b1) * ratio);
}

function rgbaOf(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function normalizePixelHour(value: unknown, fallback = DEFAULT_PIXEL_DAY_HOUR): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return ((fallback % 24) + 24) % 24;
  return num >= 0 && num < 24 ? num : ((num % 24) + 24) % 24;
}

export function pixelMinute(hour: number): number {
  return Math.round(normalizePixelHour(hour) * 60) % 1440;
}

export function formatPixelHour(hour: number): string {
  const minute = pixelMinute(hour);
  return [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':');
}

function luminance(color: string): number {
  const linear = (n: number) => n <= 10 ? n / 3294.6 : ((n / 255 + .055) / 1.055) ** 2.4;
  const [r, g, b] = hexToRgb(color);
  return .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
}

function isDim(a: SceneKeyframe, b: SceneKeyframe, t: number) {
  return luminance(mixHex(a.ui.surfaceAlt, b.ui.surfaceAlt, t)) < .18;
}

export function isPixelNightHour(hour: number): boolean {
  const { prevFrame, nextFrame, t } = framesAt(normalizePixelHour(hour));
  return isDim(prevFrame, nextFrame, t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function framesAt(hour: number) {
  let prevFrame = KEYFRAMES[0]!;
  let nextFrame = KEYFRAMES[KEYFRAMES.length - 1]!;
  for (let i = 0; i < KEYFRAMES.length - 1; i += 1) {
    const a = KEYFRAMES[i]!;
    const b = KEYFRAMES[i + 1]!;
    if (hour >= a.hour && hour <= b.hour) {
      prevFrame = a;
      nextFrame = b;
      break;
    }
  }
  const span = Math.max(0.0001, nextFrame.hour - prevFrame.hour);
  return { prevFrame, nextFrame, t: smoothstep((hour - prevFrame.hour) / span) };
}

export function samplePixelDayState(rawHour: number): PixelDayState {
  const hour = normalizePixelHour(rawHour);
  const slotIndex = Math.floor(hour);
  const slotFrac = smoothstep(hour - slotIndex);
  const slot = PIXEL_DAY_SCHEDULE[slotIndex]!;
  const nextSlot = PIXEL_DAY_SCHEDULE[(slotIndex + 1) % 24]!;
  const { prevFrame, nextFrame, t } = framesAt(hour);
  const scene: PixelSceneColors = {
    skyTop: mixHex(prevFrame.scene.skyTop, nextFrame.scene.skyTop, t),
    skyMid: mixHex(prevFrame.scene.skyMid, nextFrame.scene.skyMid, t),
    skyHorizon: mixHex(prevFrame.scene.skyHorizon, nextFrame.scene.skyHorizon, t),
    mountainFar: mixHex(prevFrame.scene.mountainFar, nextFrame.scene.mountainFar, t),
    mountainNear: mixHex(prevFrame.scene.mountainNear, nextFrame.scene.mountainNear, t),
    trees: mixHex(prevFrame.scene.trees, nextFrame.scene.trees, t),
    cabinWall: mixHex(prevFrame.scene.cabinWall, nextFrame.scene.cabinWall, t),
    cabinRoof: mixHex(prevFrame.scene.cabinRoof, nextFrame.scene.cabinRoof, t),
    cabinWindow: mixHex(prevFrame.scene.cabinWindow, nextFrame.scene.cabinWindow, t),
    waterTop: mixHex(prevFrame.scene.waterTop, nextFrame.scene.waterTop, t),
    waterBottom: mixHex(prevFrame.scene.waterBottom, nextFrame.scene.waterBottom, t),
    celestial: mixHex(prevFrame.scene.celestial, nextFrame.scene.celestial, t),
    reflection: mixHex(prevFrame.scene.reflection, nextFrame.scene.reflection, t),
    cloud: mixHex(prevFrame.scene.cloud, nextFrame.scene.cloud, t),
    rain: mixHex(prevFrame.scene.rain, nextFrame.scene.rain, t),
  };

  // The landscape can cross mid-grey continuously. Switch reading surfaces and
  // ink together instead: no single text colour is safe on both sides at dusk.
  const isNight = isDim(prevFrame, nextFrame, t);
  const fromDark = luminance(prevFrame.ui.surfaceAlt) < .18;
  const toDark = luminance(nextFrame.ui.surfaceAlt) < .18;
  const paperT = fromDark === toDark ? t : fromDark === isNight ? t * .09 : 1 - (1 - t) * .09;
  const paper = (key: keyof SceneKeyframe['ui']) => mixHex(prevFrame.ui[key], nextFrame.ui[key], paperT);
  const surface = paper('surface'), surfaceAlt = paper('surfaceAlt'), surfaceCard = paper('surfaceCard');
  const rail = paper('rail'), pixelGround = paper('pixelGround');
  const worst = (isNight ? Math.max : Math.min)(...[surface, surfaceAlt, surfaceCard, rail, pixelGround].map(luminance));
  function text(key: keyof SceneKeyframe['ui'], minimum = 4.9): string {
    const color = paper(key);
    for (let i = 0; i < 20; i++) {
      const candidate = i ? mixHex(color, isNight ? '#ffffff' : '#000000', i / 20) : color;
      const ratio = (luminance(candidate) + .05) / (worst + .05);
      if ((isNight ? ratio : 1 / ratio) >= minimum) return candidate;
    }
    return isNight ? '#ffffff' : '#000000';
  }
  const ink = text('ink', 7), inkSecondary = text('inkSecondary', 6);
  const muted = text('muted', 5.4), subtle = text('subtle');
  const teal = text('teal'), tealDark = text('tealDark'), tealLight = paper('tealLight');
  const accentSwatch = paper('accentSwatch');
  const pixelAmbientGlow = mixHex(prevFrame.ambientGlow, nextFrame.ambientGlow, t);
  const onTeal = isNight ? '#0d1526' : '#ffffff';

  const ui: PixelUiTokens = {
    isNight,
    surface,
    surfaceAlt,
    surfaceCard,
    surfaceGlass: rgbaOf(surfaceAlt, isNight ? 0.8 : 0.84),
    rail,
    ink,
    inkSecondary,
    muted,
    subtle,
    line: rgbaOf(ink, isNight ? 0.14 : 0.1),
    lineStrong: rgbaOf(ink, isNight ? 0.23 : 0.17),
    teal,
    tealDark,
    tealLight,
    onTeal,
    accentSwatch,
    pixelGround,
    pixelScrim: rgbaOf(surface, isNight ? 0.62 : 0.68),
    pixelSkyTop: scene.skyTop,
    pixelSkyMid: scene.skyMid,
    pixelSkyHorizon: scene.skyHorizon,
    pixelAmbientGlow,
  };

  // Keep the hourly data intact. The picture can turn to night or rain partway
  // through a slot, so its visible and accessible names follow the picture.
  const rainIntensity = lerp(slot.rain, nextSlot.rain, slotFrac);
  const nextScene = (isNight && slot.condition === 'sunset')
    || (slot.condition !== 'rain' && nextSlot.condition === 'rain' && rainIntensity >= OVERCAST_RAIN_INTENSITY)
    || (slot.condition === 'rain' && rainIntensity <= .12);
  return {
    hour,
    slotIndex,
    slot,
    caption: nextScene ? nextSlot.label : slot.label,
    scene,
    ui,
    starOpacity: lerp(prevFrame.starOpacity, nextFrame.starOpacity, t),
    windowGlow: lerp(prevFrame.windowGlow, nextFrame.windowGlow, t),
    rainIntensity,
    cloudDensity: lerp(slot.cloud, nextSlot.cloud, slotFrac),
    birdOpacity: lerp(prevFrame.birdOpacity, nextFrame.birdOpacity, t),
  };
}

export function applyPixelDayTokens(
  document: Pick<Document, 'documentElement'>,
  hour: number,
): PixelDayState {
  const state = samplePixelDayState(hour);
  const root = document.documentElement;
  if (root.dataset) {
    root.dataset.pixelPhase = state.ui.isNight ? 'night' : 'day';
  }
  const style = root.style;
  if (style && typeof style.setProperty === 'function') {
    style.setProperty('--surface', state.ui.surface);
    style.setProperty('--surface-alt', state.ui.surfaceAlt);
    style.setProperty('--surface-card', state.ui.surfaceCard);
    style.setProperty('--surface-glass', state.ui.surfaceGlass);
    style.setProperty('--rail', state.ui.rail);
    style.setProperty('--ink', state.ui.ink);
    style.setProperty('--ink-secondary', state.ui.inkSecondary);
    style.setProperty('--muted', state.ui.muted);
    style.setProperty('--subtle', state.ui.subtle);
    style.setProperty('--line', state.ui.line);
    style.setProperty('--line-strong', state.ui.lineStrong);
    style.setProperty('--teal', state.ui.teal);
    style.setProperty('--teal-dark', state.ui.tealDark);
    style.setProperty('--teal-light', state.ui.tealLight);
    style.setProperty('--on-teal', state.ui.onTeal);
    style.setProperty('--accent-swatch', state.ui.accentSwatch);
    style.setProperty('--pixel-ground', state.ui.pixelGround);
    style.setProperty('--pixel-scrim', state.ui.pixelScrim);
    style.setProperty('--pixel-sky-top', state.ui.pixelSkyTop);
    style.setProperty('--pixel-sky-mid', state.ui.pixelSkyMid);
    style.setProperty('--pixel-sky-horizon', state.ui.pixelSkyHorizon);
    style.setProperty('--pixel-ambient-glow', state.ui.pixelAmbientGlow);
  }
  return state;
}

export function clearPixelDayTokens(document: Pick<Document, 'documentElement'>): void {
  const root = document.documentElement;
  if (root.dataset) delete root.dataset.pixelPhase;
  const style = root.style;
  if (style && typeof style.removeProperty === 'function') {
    for (const name of PIXEL_UI_CSS_VARS) {
      style.removeProperty(name);
    }
  }
}

export function fixedPixelHour(storage: Pick<Storage, 'getItem'> | null | undefined): number | null {
  try {
    const raw = storage?.getItem(PIXEL_DAY_HOUR_STORAGE_KEY);
    if (raw?.trim() && Number.isFinite(Number(raw))) return pixelMinute(Number(raw)) / 60;
  } catch { /* Unavailable storage follows local time. */ }
  return null;
}

export function readStoredPixelDayHour(storage: Pick<Storage, 'getItem'> | null | undefined, now = new Date()): number {
  return fixedPixelHour(storage) ?? (now.getHours() + now.getMinutes() / 60);
}

export function saveStoredPixelDayHour(storage: Pick<Storage, 'setItem'> | null | undefined, hour: number): void {
  try {
    storage?.setItem(PIXEL_DAY_HOUR_STORAGE_KEY, String(pixelMinute(hour) / 60));
  } catch {}
}
