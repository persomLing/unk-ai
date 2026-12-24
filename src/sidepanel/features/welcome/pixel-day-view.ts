import { paintTheme } from '../../../ui/theme-control.ts';
import {
  DEFAULT_PIXEL_DAY_HOUR,
  DEFAULT_PIXEL_NIGHT_HOUR,
  PIXEL_DAY_SCHEDULE,
  PIXEL_DAY_THEME_ID,
  applyPixelDayTokens,
  clearPixelDayTokens,
  formatPixelHour,
  isPixelNightHour,
  normalizePixelHour,
  readStoredPixelDayHour,
  samplePixelDayState,
  saveStoredPixelDayHour,
  type PixelDayState,
} from './pixel-day-palette.ts';

export interface PixelDayController {
  setActive(next: boolean): void;
  setHour(hour: number, options?: { persist?: boolean; immediate?: boolean }): void;
  getHour(): number;
  dispose(): void;
}

const DEFAULT_GRID_W = 156;
const DEFAULT_GRID_H = 78;
const CARD_CELL_PX = 3;
const AMBIENT_CELL_PX = 4;

const BAYER_4X4: readonly number[] = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

interface RainDrop {
  x: number;
  y: number;
  speed: number;
  len: number;
}

interface Ripple {
  x: number;
  y: number;
  age: number;
  maxAge: number;
}

interface Star {
  nx: number;
  ny: number;
  phase: number;
  sparkle: boolean;
}

interface AmbientMote {
  nx: number;
  ny: number;
  speedX: number;
  speedY: number;
  phase: number;
  size: number;
}

function createRng(seedInit: number): () => number {
  let seed = seedInit;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

function buildStars(count: number, seed: number): Star[] {
  const next = createRng(seed);
  const stars: Star[] = [];
  for (let i = 0; i < count; i += 1) {
    stars.push({
      nx: 0.03 + next() * 0.94,
      ny: 0.03 + next() * 0.88,
      phase: next() * Math.PI * 2,
      sparkle: i % 5 === 0,
    });
  }
  return stars;
}

function buildRain(count: number, seed: number): RainDrop[] {
  const next = createRng(seed);
  const drops: RainDrop[] = [];
  for (let i = 0; i < count; i += 1) {
    drops.push({
      x: next(),
      y: next(),
      speed: 0.42 + next() * 0.3,
      len: 3 + Math.floor(next() * 3),
    });
  }
  return drops;
}

function buildMotes(count: number, seed: number): AmbientMote[] {
  const next = createRng(seed);
  const motes: AmbientMote[] = [];
  for (let i = 0; i < count; i += 1) {
    motes.push({
      nx: next(),
      ny: next(),
      speedX: (next() - 0.5) * 0.018,
      speedY: -(0.004 + next() * 0.012),
      phase: next() * Math.PI * 2,
      size: next() > 0.72 ? 2 : 1,
    });
  }
  return motes;
}

function mountainFarHeight(nx: number, horizonY: number): number {
  const p1 = Math.exp(-Math.pow((nx - 0.44) / 0.14, 2)) * 0.48;
  const p2 = Math.exp(-Math.pow((nx - 0.65) / 0.12, 2)) * 0.4;
  const p3 = Math.exp(-Math.pow((nx - 0.86) / 0.16, 2)) * 0.35;
  const ridge = Math.sin(nx * 38) * 0.025 + Math.cos(nx * 88) * 0.014;
  return Math.max(0, Math.round((p1 + p2 + p3 + ridge) * horizonY));
}

function mountainNearHeight(nx: number, horizonY: number): number {
  const leftPeak = Math.exp(-Math.pow((nx - 0.52) / 0.085, 2)) * 0.42;
  const rightHill = Math.exp(-Math.pow((nx - 0.89) / 0.13, 2)) * 0.32;
  const slope = Math.max(0, (nx - 0.72) * 0.28);
  const crag = Math.sin(nx * 66 + 1.1) * 0.02;
  return Math.max(0, Math.round((leftPeak + rightHill + slope + crag) * horizonY));
}

function ditherPick(x: number, y: number, ratio: number): boolean {
  const threshold = (BAYER_4X4[((y & 3) << 2) | (x & 3)]! + 0.5) / 16;
  return ratio > threshold;
}

function renderPixelIconSvg(condition: PixelDayState['slot']['condition']): string {
  if (condition === 'night') {
    return '<svg viewBox="0 0 12 12" width="12" height="12" shape-rendering="crispEdges" aria-hidden="true">'
      + '<path fill="currentColor" d="M5 1h3v1H6v1H5v4h1v1h2v1H5v1H3V9H2V7H1V5h1V3h1V2h2V1z"/>'
      + '</svg>';
  }
  if (condition === 'rain') {
    return '<svg viewBox="0 0 12 12" width="12" height="12" shape-rendering="crispEdges" aria-hidden="true">'
      + '<path fill="currentColor" d="M5 1h2v2h1v2h1v3H8v1H7v1H5V9H4V8H3V5h1V3h1V1z"/>'
      + '</svg>';
  }
  return '<svg viewBox="0 0 12 12" width="12" height="12" shape-rendering="crispEdges" aria-hidden="true">'
    + '<path fill="currentColor" d="M5 0h2v2H5V0zm0 10h2v2H5v-2zM0 5h2v2H0V5zm10 0h2v2h-2V5zM2 2h1v1H2V2zm7 0h1v1H9V2zM2 9h1v1H2V9zm7 0h1v1H9V9zM4 3h4v1h1v4H8v1H4V8H3V4h1V3z"/>'
    + '</svg>';
}

function drawCardScene(
  ctx: CanvasRenderingContext2D,
  gridW: number,
  gridH: number,
  state: PixelDayState,
  timeSec: number,
  stars: readonly Star[],
  rainDrops: readonly RainDrop[],
  ripples: readonly Ripple[],
): void {
  const { scene, hour, starOpacity, windowGlow, rainIntensity, cloudDensity, birdOpacity } = state;
  const horizonY = Math.round(gridH * 0.61);

  // 1. Ordered Bayer-dithered sky bands
  for (let y = 0; y < horizonY; y += 1) {
    const progress = y / Math.max(1, horizonY - 1);
    const inLower = progress >= 0.5;
    const localT = inLower ? (progress - 0.5) * 2 : progress * 2;
    const colA = inLower ? scene.skyMid : scene.skyTop;
    const colB = inLower ? scene.skyHorizon : scene.skyMid;

    ctx.fillStyle = colA;
    ctx.fillRect(0, y, gridW, 1);
    if (localT > 0.03) {
      ctx.fillStyle = colB;
      for (let x = 0; x < gridW; x += 1) {
        if (ditherPick(x, y, localT)) ctx.fillRect(x, y, 1, 1);
      }
    }
  }

  // 2. Stars & twinkling 4-point sparkles
  if (starOpacity > 0.05) {
    for (const star of stars) {
      const twinkle = 0.55 + 0.45 * Math.sin(timeSec * 2.1 + star.phase);
      const alpha = starOpacity * twinkle;
      if (alpha < 0.25) continue;
      const sx = Math.floor(star.nx * gridW);
      const sy = Math.floor(star.ny * Math.max(8, horizonY - 10));
      ctx.fillStyle = scene.celestial;
      ctx.fillRect(sx, sy, 1, 1);
      if (star.sparkle && twinkle > 0.8 && starOpacity > 0.4) {
        ctx.fillRect(sx - 1, sy, 1, 1);
        ctx.fillRect(sx + 1, sy, 1, 1);
        ctx.fillRect(sx, sy - 1, 1, 1);
        ctx.fillRect(sx, sy + 1, 1, 1);
      }
    }
  }

  // 3. Celestial body (square pixel sun or cratered moon)
  const isMoon = hour < 5.5 || hour >= 19.6;
  let celestialX = Math.round(gridW * 0.66);
  let celestialY = Math.round(horizonY * 0.4);
  let celestialVisible = true;
  if (isMoon) {
    const nightProgress = hour >= 19.6 ? (hour - 19.6) / 9.9 : (hour + 4.4) / 9.9;
    celestialX = Math.round(gridW * (0.46 + nightProgress * 0.38));
    celestialY = Math.round(horizonY * (0.48 - Math.sin(nightProgress * Math.PI) * 0.26));
  } else {
    const dayProgress = (hour - 5.5) / 14.1;
    celestialX = Math.round(gridW * (0.38 + dayProgress * 0.48));
    celestialY = Math.round(horizonY * (0.76 - Math.sin(dayProgress * Math.PI) * 0.5));
    if (rainIntensity > 0.65) celestialVisible = false;
  }

  if (celestialVisible) {
    const radius = isMoon ? 5 : 4;
    ctx.fillStyle = scene.celestial;
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (dx * dx + dy * dy <= radius * radius + 1) {
          const py = celestialY + dy;
          if (py >= 0 && py < horizonY) ctx.fillRect(celestialX + dx, py, 1, 1);
        }
      }
    }
    if (isMoon) {
      ctx.fillStyle = scene.skyMid;
      ctx.fillRect(celestialX - 2, celestialY - 1, 2, 1);
      ctx.fillRect(celestialX + 1, celestialY + 1, 1, 2);
      ctx.fillRect(celestialX - 1, celestialY + 2, 1, 1);
    }
  }

  // 4. Drifting pixel clouds
  if (cloudDensity > 0.12) {
    const cloudCount = Math.min(6, Math.max(2, Math.round(cloudDensity * 6)));
    ctx.fillStyle = scene.cloud;
    for (let i = 0; i < cloudCount; i += 1) {
      const speed = 1.6 + (i % 3) * 0.7;
      const baseX = ((i * 34 + timeSec * speed) % (gridW + 36)) - 22;
      const cx = Math.round(baseX);
      const cy = 6 + (i % 3) * 7;
      const w = 14 + (i % 3) * 6;
      ctx.fillRect(cx, cy + 2, w, 3);
      ctx.fillRect(cx + 3, cy + 1, w - 6, 2);
      ctx.fillRect(cx + 6, cy, Math.max(4, w - 12), 1);
      for (let x = cx + 1; x < cx + w - 1; x += 2) {
        ctx.fillRect(x, cy + 5, 1, 1);
      }
    }
  }

  // 5. Distant & near jagged mountain silhouettes
  for (let x = 0; x < gridW; x += 1) {
    const nx = x / Math.max(1, gridW - 1);
    const farH = mountainFarHeight(nx, horizonY);
    if (farH > 0) {
      ctx.fillStyle = scene.mountainFar;
      ctx.fillRect(x, horizonY - farH, 1, farH);
    }
    const nearH = mountainNearHeight(nx, horizonY);
    if (nearH > 0) {
      ctx.fillStyle = scene.mountainNear;
      ctx.fillRect(x, horizonY - nearH, 1, nearH);
    }
  }

  // 6. Pine treeline along shoreline and hillside
  const pineNorms = [
    [0.39, 6], [0.42, 8], [0.45, 5], [0.49, 7], [0.55, 6], [0.58, 9], [0.61, 7],
    [0.68, 8], [0.71, 10], [0.75, 7], [0.88, 10], [0.92, 12], [0.95, 9], [0.98, 8],
  ] as const;
  ctx.fillStyle = scene.trees;
  for (const [nx, h] of pineNorms) {
    const px = Math.round(nx * gridW);
    const base = horizonY - Math.min(4, Math.floor(mountainNearHeight(nx, horizonY) * 0.25));
    for (let row = 0; row < h; row += 1) {
      const halfW = Math.floor((row / h) * 3.2);
      ctx.fillRect(px - halfW, base - h + row, halfW * 2 + 1, 1);
    }
  }

  // 7. Lakeside pitched-roof cabin on the right bank
  const cabinX = Math.round(gridW * 0.78);
  const cabinY = horizonY - 1;
  ctx.fillStyle = scene.cabinWall;
  ctx.fillRect(cabinX, cabinY - 7, 13, 7);
  ctx.fillStyle = scene.cabinRoof;
  for (let r = 0; r < 5; r += 1) {
    ctx.fillRect(cabinX - 2 + r, cabinY - 7 - r, 17 - r * 2, 1);
  }
  ctx.fillRect(cabinX + 9, cabinY - 13, 2, 4);
  ctx.fillStyle = windowGlow > 0.2 ? scene.cabinWindow : scene.skyMid;
  ctx.fillRect(cabinX + 2, cabinY - 5, 3, 2);
  ctx.fillRect(cabinX + 8, cabinY - 5, 3, 2);
  ctx.fillStyle = scene.cabinRoof;
  ctx.fillRect(cabinX - 7, horizonY + 1, 9, 1);
  ctx.fillRect(cabinX - 6, horizonY + 2, 1, 2);
  ctx.fillRect(cabinX - 2, horizonY + 2, 1, 2);

  if (windowGlow > 0.35) {
    ctx.fillStyle = scene.cloud;
    for (let s = 0; s < 3; s += 1) {
      const phase = (timeSec * 1.4 + s * 0.8) % 2.4;
      const sx = Math.round(cabinX + 10 + Math.sin(phase * 2.6) * 1.4);
      const sy = Math.round(cabinY - 14 - phase * 3.2);
      if (sy >= 0) ctx.fillRect(sx, sy, 1, 1);
    }
  }

  // 8. Ordered Bayer-dithered lake water
  const waterH = gridH - horizonY;
  for (let y = horizonY; y < gridH; y += 1) {
    const ratio = (y - horizonY) / Math.max(1, waterH - 1);
    ctx.fillStyle = scene.waterTop;
    ctx.fillRect(0, y, gridW, 1);
    if (ratio > 0.04) {
      ctx.fillStyle = scene.waterBottom;
      for (let x = 0; x < gridW; x += 1) {
        if (ditherPick(x, y, ratio)) ctx.fillRect(x, y, 1, 1);
      }
    }
  }

  // 9. Shimmering sun/moon reflection column on lake
  if (celestialVisible) {
    ctx.fillStyle = scene.reflection;
    const stepFrame = Math.floor(timeSec * 10);
    for (let row = 1; row < waterH - 3; row += 2) {
      const spread = Math.max(1, Math.round(6 - row * 0.14));
      const jitter = Math.round(Math.sin(stepFrame * 0.7 + row * 1.3) * 1.8);
      const y = horizonY + row;
      ctx.fillRect(celestialX - spread + jitter, y, spread * 2 + 1, 1);
    }
  }

  if (windowGlow > 0.25) {
    ctx.fillStyle = scene.cabinWindow;
    const wave = Math.floor(timeSec * 6);
    for (let r = 2; r < Math.min(10, waterH - 2); r += 2) {
      const j = (wave + r) % 2 === 0 ? 0 : 1;
      ctx.fillRect(cabinX + 2 + j, horizonY + r, 3, 1);
      ctx.fillRect(cabinX + 8 - j, horizonY + r, 2, 1);
    }
  }

  // 10. Rowboat & foreground reeds
  const boatX = Math.round(gridW * 0.62) + Math.round(Math.sin(timeSec * 0.9) * 0.6);
  const boatY = horizonY + Math.min(9, Math.max(4, Math.floor(waterH * 0.3)));
  ctx.fillStyle = scene.trees;
  ctx.fillRect(boatX, boatY, 9, 2);
  ctx.fillRect(boatX + 1, boatY + 2, 7, 1);
  ctx.fillRect(boatX + 4, boatY - 2, 1, 2);

  for (let i = 0; i < 5; i += 1) {
    const rx = gridW - 12 + i * 2 + (i % 2);
    const rh = 7 + (i % 3) * 3;
    const sway = Math.round(Math.sin(timeSec * 1.8 + i) * 0.6);
    ctx.fillRect(rx, gridH - rh, 1, rh);
    ctx.fillRect(rx + sway, gridH - rh - 2, 1, 2);
  }

  // 11. V-shaped pixel birds during morning/day
  if (birdOpacity > 0.25) {
    const flap = Math.floor(timeSec * 5) % 2;
    ctx.fillStyle = scene.mountainNear;
    const birds = [
      [0.52, 0.26],
      [0.57, 0.32],
      [0.62, 0.23],
    ] as const;
    for (let i = 0; i < birds.length; i += 1) {
      const [bnx, bny] = birds[i]!;
      const bx = Math.round(bnx * gridW + Math.sin(timeSec * 0.6 + i) * 5);
      const by = Math.round(bny * horizonY) + ((flap + i) % 2);
      ctx.fillRect(bx - 1, by - (flap ? 1 : 0), 1, 1);
      ctx.fillRect(bx, by, 1, 1);
      ctx.fillRect(bx + 1, by - (flap ? 1 : 0), 1, 1);
    }
  }

  // 12. Rain streaks & expanding lake ripples
  if (rainIntensity > 0.12) {
    ctx.fillStyle = scene.rain;
    const activeDrops = Math.round(rainDrops.length * Math.min(1, rainIntensity));
    for (let i = 0; i < activeDrops; i += 1) {
      const d = rainDrops[i]!;
      const dx = Math.floor(d.x * gridW);
      const dy = Math.floor(d.y * gridH);
      for (let k = 0; k < d.len; k += 1) {
        const px = dx - Math.floor(k * 0.45);
        const py = dy + k;
        if (px >= 0 && px < gridW && py >= 0 && py < gridH) ctx.fillRect(px, py, 1, 1);
      }
    }
    for (const r of ripples) {
      const rad = Math.max(1, Math.round((r.age / r.maxAge) * 5));
      const ry = Math.round(r.y * gridH);
      const rx = Math.round(r.x * gridW);
      ctx.fillRect(rx - rad, ry, 1, 1);
      ctx.fillRect(rx + rad, ry, 1, 1);
      if (rad >= 2) {
        ctx.fillRect(rx - rad + 1, ry - 1, Math.max(1, rad * 2 - 1), 1);
        ctx.fillRect(rx - rad + 1, ry + 1, Math.max(1, rad * 2 - 1), 1);
      }
    }
  }
}

function drawAmbientSky(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  state: PixelDayState,
  timeSec: number,
  stars: readonly Star[],
  rainDrops: readonly RainDrop[],
  motes: readonly AmbientMote[],
): void {
  ctx.clearRect(0, 0, w, h);
  const { scene, ui, starOpacity, rainIntensity, cloudDensity } = state;

  // 1. Subtle Bayer-dithered full-viewport sky-to-ground ambient wash
  const bandTop = Math.round(h * 0.44);
  ctx.globalAlpha = ui.isNight ? 0.34 : 0.24;
  for (let y = 0; y < bandTop; y += 1) {
    const fade = 1 - y / Math.max(1, bandTop);
    ctx.fillStyle = y < bandTop * 0.55 ? scene.skyTop : scene.skyHorizon;
    for (let x = 0; x < w; x += 1) {
      if (ditherPick(x, y, fade * 0.72)) {
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }
  const bandBottomStart = Math.round(h * 0.68);
  ctx.fillStyle = ui.pixelAmbientGlow;
  ctx.globalAlpha = ui.isNight ? 0.16 : 0.14;
  for (let y = bandBottomStart; y < h; y += 1) {
    const ratio = (y - bandBottomStart) / Math.max(1, h - bandBottomStart);
    for (let x = 0; x < w; x += 1) {
      if (ditherPick(x, y, ratio * 0.58)) {
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }

  // 2. Full-background twinkling pixel stars & sparkles at night / twilight
  if (starOpacity > 0.08) {
    ctx.fillStyle = scene.celestial;
    for (const star of stars) {
      const twinkle = 0.45 + 0.55 * Math.sin(timeSec * 1.9 + star.phase);
      const alpha = starOpacity * twinkle * 0.75;
      if (alpha < 0.14) continue;
      ctx.globalAlpha = alpha;
      const sx = Math.floor(star.nx * w);
      const sy = Math.floor(star.ny * h);
      ctx.fillRect(sx, sy, 1, 1);
      if (star.sparkle && twinkle > 0.76 && starOpacity > 0.35) {
        ctx.fillRect(sx - 1, sy, 1, 1);
        ctx.fillRect(sx + 1, sy, 1, 1);
        ctx.fillRect(sx, sy - 1, 1, 1);
        ctx.fillRect(sx, sy + 1, 1, 1);
      }
    }
  }

  // 3. Soft drifting background pixel clouds in upper viewport during day/cloudy/sunset
  if (cloudDensity > 0.14 && !ui.isNight) {
    const count = Math.min(5, Math.max(2, Math.round(cloudDensity * 5)));
    ctx.fillStyle = scene.cloud;
    ctx.globalAlpha = 0.24 + cloudDensity * 0.14;
    for (let i = 0; i < count; i += 1) {
      const speed = 1.2 + (i % 3) * 0.6;
      const cx = Math.round(((i * 38 + timeSec * speed) % (w + 40)) - 24);
      const cy = Math.round(h * (0.06 + (i % 3) * 0.075));
      const cw = 18 + (i % 3) * 8;
      ctx.fillRect(cx, cy + 2, cw, 3);
      ctx.fillRect(cx + 4, cy + 1, cw - 8, 2);
      ctx.fillRect(cx + 8, cy, Math.max(4, cw - 16), 1);
    }
  }

  // 4. Ambient drifting motes (fireflies at night, golden embers at sunset, sunlit motes in morning/day)
  if (rainIntensity < 0.4) {
    ctx.fillStyle = ui.isNight ? scene.cabinWindow : scene.celestial;
    for (const mote of motes) {
      const mx = (((mote.nx + timeSec * mote.speedX) % 1) + 1) % 1;
      const my = (((mote.ny + timeSec * mote.speedY) % 1) + 1) % 1;
      const pulse = 0.35 + 0.65 * Math.sin(timeSec * 1.6 + mote.phase);
      ctx.globalAlpha = (ui.isNight ? 0.5 : 0.38) * pulse;
      ctx.fillRect(Math.floor(mx * w), Math.floor(my * h), mote.size, mote.size);
    }
  }

  // 5. Full-viewport diagonal pixel rain streaks during rainy hours
  if (rainIntensity > 0.12) {
    ctx.fillStyle = scene.rain;
    ctx.globalAlpha = 0.28 + rainIntensity * 0.34;
    const activeDrops = Math.round(rainDrops.length * Math.min(1, rainIntensity));
    for (let i = 0; i < activeDrops; i += 1) {
      const d = rainDrops[i]!;
      const dx = Math.floor(d.x * w);
      const dy = Math.floor(d.y * h);
      const len = d.len + 1;
      for (let k = 0; k < len; k += 1) {
        const px = dx - Math.floor(k * 0.4);
        const py = dy + k;
        if (px >= 0 && px < w && py >= 0 && py < h) ctx.fillRect(px, py, 1, 1);
      }
    }
  }

  ctx.globalAlpha = 1;
}

export function createPixelDayStage(
  cover: HTMLElement | null | undefined,
  skyContainer?: Element | null | undefined,
): PixelDayController {
  const noop: PixelDayController = {
    setActive() {},
    setHour() {},
    getHour: () => DEFAULT_PIXEL_DAY_HOUR,
    dispose() {},
  };
  if (!cover || typeof cover.ownerDocument?.createElement !== 'function') return noop;

  const doc = cover.ownerDocument;
  const win = doc.defaultView;
  const root = doc.documentElement;
  if (!win) return noop;

  const stage = doc.createElement('div');
  stage.className = 'welcome-pixel-stage';

  const canvas = doc.createElement('canvas');
  canvas.className = 'welcome-pixel-canvas';
  canvas.width = DEFAULT_GRID_W;
  canvas.height = DEFAULT_GRID_H;
  canvas.setAttribute('aria-hidden', 'true');

  const hud = doc.createElement('div');
  hud.className = 'welcome-pixel-hud';
  hud.setAttribute('aria-hidden', 'true');
  const hudTime = doc.createElement('span');
  hudTime.className = 'welcome-pixel-time';
  const hudCond = doc.createElement('span');
  hudCond.className = 'welcome-pixel-cond';
  const hudTemp = doc.createElement('span');
  hudTemp.className = 'welcome-pixel-temp';
  hud.append(hudTime, hudCond, hudTemp);

  const scrubber = doc.createElement('div');
  scrubber.className = 'welcome-pixel-scrubber';
  scrubber.setAttribute('role', 'slider');
  scrubber.setAttribute('tabindex', '0');
  scrubber.setAttribute('aria-label', '拖动切换像素昼夜时段');
  scrubber.setAttribute('aria-valuemin', '0');
  scrubber.setAttribute('aria-valuemax', '23');
  scrubber.title = '拖动切换 24 小时像素晴雨与全站配色，双击恢复当前时间';

  const barsWrap = doc.createElement('div');
  barsWrap.className = 'welcome-pixel-bars';
  const barEls: HTMLElement[] = [];
  const minTemp = 5;
  const maxTemp = 19;
  for (const slot of PIXEL_DAY_SCHEDULE) {
    const bar = doc.createElement('span');
    bar.className = 'welcome-pixel-bar';
    if (slot.rain >= 0.4) bar.classList.add('is-rain');
    const norm = (slot.temp - minTemp) / Math.max(1, maxTemp - minTemp);
    bar.style.setProperty('--bar-scale', (0.28 + norm * 0.72).toFixed(3));
    barsWrap.append(bar);
    barEls.push(bar);
  }

  const thumb = doc.createElement('div');
  thumb.className = 'welcome-pixel-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  const thumbIcon = doc.createElement('span');
  thumbIcon.className = 'welcome-pixel-thumb-icon';
  const thumbLabel = doc.createElement('span');
  thumbLabel.className = 'welcome-pixel-thumb-label';
  thumb.append(thumbIcon, thumbLabel);

  scrubber.append(barsWrap, thumb);
  stage.append(canvas, hud, scrubber);
  cover.append(stage);

  // Full-background ambient pixel canvas mounted inside #welcome-sky
  let ambientCanvas: HTMLCanvasElement | null = null;
  let ambientCtx: CanvasRenderingContext2D | null = null;
  if (skyContainer) {
    ambientCanvas = doc.createElement('canvas');
    ambientCanvas.className = 'pixel-ambient-canvas';
    ambientCanvas.width = 110;
    ambientCanvas.height = 180;
    ambientCanvas.setAttribute('aria-hidden', 'true');
    ambientCtx = typeof ambientCanvas.getContext === 'function' ? ambientCanvas.getContext('2d') : null;
    skyContainer.append(ambientCanvas);
  }

  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  const cardStars = buildStars(44, 1337);
  const ambientStars = buildStars(76, 7331);
  const cardRain = buildRain(42, 4242);
  const ambientRain = buildRain(68, 8484);
  const ambientMotes = buildMotes(26, 9901);
  const ripples: Ripple[] = [];

  let targetHour = readStoredPixelDayHour(win.localStorage);
  let displayHour = targetHour;
  let lastDayHour = isPixelNightHour(targetHour) ? DEFAULT_PIXEL_DAY_HOUR : targetHour;
  let lastNightHour = isPixelNightHour(targetHour) ? targetHour : DEFAULT_PIXEL_NIGHT_HOUR;
  let active = false;
  let dragging = false;
  let activePointerId: number | null = null;
  let raf = 0;
  let lastFrameMs = 0;
  let lastPaintMs = 0;
  let timeSec = 0;
  let lastCondition: PixelDayState['slot']['condition'] | null = null;
  let lastSlotIndex = -1;
  let lastSyncedTheme: 'light' | 'dark' | null = null;
  let syncingTheme = false;
  let disposed = false;

  function isPixelThemeEnabled(): boolean {
    return root.dataset.seasonal === PIXEL_DAY_THEME_ID;
  }

  function resizeCanvases(): void {
    const coverRect = cover!.getBoundingClientRect?.();
    if (coverRect && coverRect.width > 20 && coverRect.height > 20) {
      const nextW = Math.max(112, Math.min(196, Math.round(coverRect.width / CARD_CELL_PX)));
      const nextH = Math.max(58, Math.min(104, Math.round(coverRect.height / CARD_CELL_PX)));
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
      }
    }
    if (ambientCanvas && skyContainer) {
      const skyRect = skyContainer.getBoundingClientRect?.();
      if (skyRect && skyRect.width > 20 && skyRect.height > 20) {
        const nextW = Math.max(80, Math.min(180, Math.round(skyRect.width / AMBIENT_CELL_PX)));
        const nextH = Math.max(100, Math.min(260, Math.round(skyRect.height / AMBIENT_CELL_PX)));
        if (ambientCanvas.width !== nextW || ambientCanvas.height !== nextH) {
          ambientCanvas.width = nextW;
          ambientCanvas.height = nextH;
        }
      }
    }
  }

  function syncTopThemeToggle(isNight: boolean, persistThemeStorage: boolean): void {
    const desired: 'light' | 'dark' = isNight ? 'dark' : 'light';
    if (root.dataset.theme !== desired || lastSyncedTheme !== desired) {
      lastSyncedTheme = desired;
      syncingTheme = true;
      try {
        const button = doc.querySelector<HTMLButtonElement>('#theme-toggle');
        paintTheme(doc, button, desired);
      } finally {
        syncingTheme = false;
      }
    }
    if (persistThemeStorage && globalThis.chrome?.storage?.local) {
      void chrome.storage.local.set({ theme: desired }).catch(() => {});
    }
  }

  function updateHudAndScrubber(state: PixelDayState): void {
    const slotIdx = state.slotIndex;
    if (slotIdx !== lastSlotIndex) {
      if (lastSlotIndex >= 0 && barEls[lastSlotIndex]) {
        barEls[lastSlotIndex]!.classList.remove('is-active');
      }
      barEls[slotIdx]?.classList.add('is-active');
      lastSlotIndex = slotIdx;
      const timeStr = formatPixelHour(state.hour);
      hudTime.textContent = timeStr;
      hudCond.textContent = state.slot.label;
      hudTemp.textContent = `${state.slot.temp}°`;
      thumbLabel.textContent = timeStr;
      scrubber.setAttribute('aria-valuenow', String(slotIdx));
      scrubber.setAttribute('aria-valuetext', `${timeStr} ${state.slot.label}`);
    }
    if (state.slot.condition !== lastCondition) {
      lastCondition = state.slot.condition;
      thumbIcon.innerHTML = renderPixelIconSvg(state.slot.condition);
    }
    const pct = (state.hour / 23.99) * 100;
    thumb.style.setProperty('--thumb-pct', `${Math.max(4, Math.min(96, pct)).toFixed(2)}%`);
  }

  function paintFrame(applyGlobalTokens: boolean, persistThemeStorage = false): void {
    const state = applyGlobalTokens && isPixelThemeEnabled()
      ? applyPixelDayTokens(doc, displayHour)
      : samplePixelDayState(displayHour);
    if (applyGlobalTokens && isPixelThemeEnabled()) {
      syncTopThemeToggle(state.ui.isNight, persistThemeStorage);
    }
    updateHudAndScrubber(state);
    if (ctx) {
      ctx.imageSmoothingEnabled = false;
      drawCardScene(ctx, canvas.width, canvas.height, state, timeSec, cardStars, cardRain, ripples);
    }
    if (ambientCtx && ambientCanvas) {
      ambientCtx.imageSmoothingEnabled = false;
      drawAmbientSky(
        ambientCtx,
        ambientCanvas.width,
        ambientCanvas.height,
        state,
        timeSec,
        ambientStars,
        ambientRain,
        ambientMotes,
      );
    }
  }

  function stepParticles(dt: number, rainIntensity: number): void {
    if (rainIntensity <= 0.12) {
      ripples.length = 0;
      return;
    }
    for (const drop of cardRain) {
      drop.y += drop.speed * dt;
      drop.x -= drop.speed * 0.22 * dt;
      if (drop.y >= 1) {
        if (ripples.length < 10) {
          ripples.push({
            x: Math.max(0.06, Math.min(0.94, drop.x)),
            y: 0.64 + ((drop.x * 13) % 0.3),
            age: 0,
            maxAge: 0.45,
          });
        }
        drop.y = -0.05;
        drop.x = (drop.x + 0.17 + 1) % 1;
      }
      if (drop.x < 0) drop.x += 1;
    }
    for (const drop of ambientRain) {
      drop.y += drop.speed * 0.72 * dt;
      drop.x -= drop.speed * 0.16 * dt;
      if (drop.y >= 1) {
        drop.y = -0.04;
        drop.x = (drop.x + 0.23 + 1) % 1;
      }
      if (drop.x < 0) drop.x += 1;
    }
    for (let i = ripples.length - 1; i >= 0; i -= 1) {
      ripples[i]!.age += dt;
      if (ripples[i]!.age >= ripples[i]!.maxAge) ripples.splice(i, 1);
    }
  }

  function shortestHourDelta(fromHour: number, toHour: number): number {
    let delta = toHour - fromHour;
    if (delta > 12) delta -= 24;
    if (delta < -12) delta += 24;
    return delta;
  }

  function tick(now: number): void {
    raf = 0;
    if (disposed || !active || !isPixelThemeEnabled()) return;
    const dt = lastFrameMs ? Math.min(0.06, (now - lastFrameMs) / 1000) : 0.016;
    lastFrameMs = now;
    timeSec += dt;

    // Silky follow: fast while dragging, smooth scenic glide when toggled via top button or keyboard
    const delta = dragging ? (targetHour - displayHour) : shortestHourDelta(displayHour, targetHour);
    const transitioning = Math.abs(delta) > 0.008;
    if (transitioning) {
      const followRate = dragging ? 18 : 6.2;
      displayHour = normalizePixelHour(displayHour + delta * Math.min(1, dt * followRate));
    } else {
      displayHour = targetHour;
    }

    const previewState = samplePixelDayState(displayHour);
    stepParticles(dt, previewState.rainIntensity);

    const minIntervalMs = dragging || transitioning ? 24 : previewState.rainIntensity > 0.15 ? 40 : 80;
    if (now - lastPaintMs >= minIntervalMs) {
      lastPaintMs = now;
      paintFrame(true);
    }

    if (!reduced?.matches || dragging || transitioning) {
      raf = win!.requestAnimationFrame(tick);
    }
  }

  function start(): void {
    if (disposed || !active || !isPixelThemeEnabled()) return;
    resizeCanvases();
    paintFrame(true);
    if (reduced?.matches && !dragging) return;
    if (!raf && typeof win!.requestAnimationFrame === 'function') {
      lastFrameMs = 0;
      raf = win!.requestAnimationFrame(tick);
    }
  }

  function stop(): void {
    if (raf && typeof win!.cancelAnimationFrame === 'function') {
      win!.cancelAnimationFrame(raf);
      raf = 0;
    }
    lastFrameMs = 0;
  }

  function hourFromClientX(clientX: number): number {
    const rect = scrubber.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / width));
    return normalizePixelHour(ratio * 23.95);
  }

  function rememberAnchorHour(h: number): void {
    if (isPixelNightHour(h)) lastNightHour = h;
    else lastDayHour = h;
  }

  function setHour(nextHour: number, options: { persist?: boolean; immediate?: boolean } = {}): void {
    targetHour = normalizePixelHour(nextHour);
    rememberAnchorHour(targetHour);
    if (options.immediate || reduced?.matches || !active) {
      displayHour = targetHour;
    }
    if (options.persist) {
      saveStoredPixelDayHour(win!.localStorage, targetHour);
    }
    if (isPixelThemeEnabled()) {
      paintFrame(true, Boolean(options.persist));
      const needsAnim = Math.abs(shortestHourDelta(displayHour, targetHour)) > 0.008;
      if (active && !raf && typeof win!.requestAnimationFrame === 'function' && (!reduced?.matches || needsAnim)) {
        lastFrameMs = 0;
        raf = win!.requestAnimationFrame(tick);
      }
    }
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || !isPixelThemeEnabled()) return;
    dragging = true;
    activePointerId = event.pointerId;
    scrubber.classList.add('is-dragging');
    root.dataset.pixelDragging = 'true';
    try { scrubber.setPointerCapture?.(event.pointerId); } catch {}
    setHour(hourFromClientX(event.clientX), { immediate: true });
    event.preventDefault();
  }

  function onPointerMove(event: PointerEvent): void {
    if (!dragging || event.pointerId !== activePointerId) return;
    setHour(hourFromClientX(event.clientX));
  }

  function onPointerUp(event: PointerEvent): void {
    if (!dragging || event.pointerId !== activePointerId) return;
    dragging = false;
    scrubber.classList.remove('is-dragging');
    delete root.dataset.pixelDragging;
    try { scrubber.releasePointerCapture?.(activePointerId); } catch {}
    activePointerId = null;
    saveStoredPixelDayHour(win!.localStorage, targetHour);
    syncTopThemeToggle(isPixelNightHour(targetHour), true);
  }

  function onDoubleClick(): void {
    if (!isPixelThemeEnabled()) return;
    const now = new Date();
    setHour(now.getHours() + now.getMinutes() / 60, { persist: true });
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (!isPixelThemeEnabled()) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      setHour(Math.floor(targetHour) + 1, { persist: true });
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      setHour(Math.floor(targetHour) - 1, { persist: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      setHour(0, { persist: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      setHour(23, { persist: true });
    }
  }

  scrubber.addEventListener('pointerdown', onPointerDown);
  scrubber.addEventListener('pointermove', onPointerMove);
  scrubber.addEventListener('pointerup', onPointerUp);
  scrubber.addEventListener('pointercancel', onPointerUp);
  scrubber.addEventListener('dblclick', onDoubleClick);
  scrubber.addEventListener('keydown', onKeyDown);

  let resizeObserver: ResizeObserver | null = null;
  if (typeof win.ResizeObserver === 'function') {
    resizeObserver = new win.ResizeObserver(() => {
      resizeCanvases();
      if (isPixelThemeEnabled()) paintFrame(false);
    });
    resizeObserver.observe(cover);
    if (skyContainer) resizeObserver.observe(skyContainer);
  }

  let observer: MutationObserver | null = null;
  if (typeof win.MutationObserver === 'function') {
    observer = new win.MutationObserver(records => {
      let seasonalChanged = false;
      let themeChanged = false;
      for (const rec of records) {
        if (rec.attributeName === 'data-seasonal') seasonalChanged = true;
        if (rec.attributeName === 'data-theme') themeChanged = true;
      }
      if (seasonalChanged) {
        if (isPixelThemeEnabled()) {
          targetHour = readStoredPixelDayHour(win.localStorage);
          displayHour = targetHour;
          rememberAnchorHour(targetHour);
          if (active) start();
          else {
            const state = applyPixelDayTokens(doc, displayHour);
            syncTopThemeToggle(state.ui.isNight, false);
          }
        } else {
          stop();
          clearPixelDayTokens(doc);
        }
        return;
      }
      if (themeChanged && !syncingTheme && isPixelThemeEnabled()) {
        const nextTheme = root.dataset.theme === 'dark' ? 'dark' : 'light';
        lastSyncedTheme = nextTheme;
        if (nextTheme === 'dark' && !isPixelNightHour(targetHour)) {
          setHour(lastNightHour, { persist: true });
        } else if (nextTheme === 'light' && isPixelNightHour(targetHour)) {
          setHour(lastDayHour, { persist: true });
        }
      }
    });
    observer.observe(root, { attributes: true, attributeFilter: ['data-seasonal', 'data-theme'] });
  }

  const onReducedMotionChange = () => {
    if (reduced?.matches) stop();
    else if (active && isPixelThemeEnabled()) start();
  };
  reduced?.addEventListener?.('change', onReducedMotionChange);

  if (isPixelThemeEnabled()) {
    resizeCanvases();
    paintFrame(true);
  }

  return {
    setActive(next: boolean) {
      active = Boolean(next);
      if (active && isPixelThemeEnabled()) start();
      else stop();
    },
    setHour,
    getHour: () => targetHour,
    dispose() {
      disposed = true;
      stop();
      observer?.disconnect();
      resizeObserver?.disconnect();
      reduced?.removeEventListener?.('change', onReducedMotionChange);
      delete root.dataset.pixelDragging;
      scrubber.removeEventListener('pointerdown', onPointerDown);
      scrubber.removeEventListener('pointermove', onPointerMove);
      scrubber.removeEventListener('pointerup', onPointerUp);
      scrubber.removeEventListener('pointercancel', onPointerUp);
      scrubber.removeEventListener('dblclick', onDoubleClick);
      scrubber.removeEventListener('keydown', onKeyDown);
      stage.remove();
      ambientCanvas?.remove();
    },
  };
}
