import type { PixelDayState } from './pixel-day-palette.ts';
import { mixHex, OVERCAST_RAIN_INTENSITY } from './pixel-day-palette.ts';

type Brush = CanvasRenderingContext2D;
const { sin, cos, PI, round } = Math;
const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

// Keep the same silhouettes and particle positions across minute changes.
function random(seed: number) {
  let n = seed;
  return () => (n = n * 16807 % 2147483647) / 2147483647;
}

function rect(g: Brush, color: string, x: number, y: number, w = 1, h = 1) {
  g.fillStyle = color;
  g.fillRect(round(x), round(y), round(w), round(h));
}

function glow(g: Brush, color: string, x: number, y: number, r: number, opacity: number) {
  const grad = g.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, color);
  grad.addColorStop(1, color + '00');
  g.save();
  g.globalAlpha = opacity;
  g.fillStyle = grad;
  g.fillRect(x - r, y - r, r * 2, r * 2);
  g.restore();
}

function bands(g: Brush, y: number, height: number, a: string, b: string) {
  const palette = Array.from({ length: 9 }, (_, i) => mixHex(a, b, i / 8));
  for (let j = 0; j < height; j++) {
    const d = j * 8 / height, index = Math.floor(d);
    rect(g, palette[index]!, 0, y + j, g.canvas.width);
    g.fillStyle = palette[index + 1]!;
    for (let x = 0; x < g.canvas.width; x++) {
      if (bayer[(j % 4) * 4 + x % 4]! < (d - index) * 16 - .5) g.fillRect(x, y + j, 1, 1);
    }
  }
}

function backdrop(g: Brush, lake: number, body: number, altitude: number, state: PixelDayState) {
  const { scene: s, ui } = state;
  const mid = round(lake * .46);
  bands(g, 0, mid, s.skyTop, s.skyMid);
  bands(g, mid, lake - mid, s.skyMid, s.skyHorizon);
  bands(g, lake, g.canvas.height - lake, s.waterTop, s.waterBottom);
  if (state.rainIntensity >= OVERCAST_RAIN_INTENSITY) return;
  const y = round(lake * (.66 - .39 * sin(altitude * PI)));
  const r = Math.min(ui.isNight ? 6 : 7, round(lake * .14));
  glow(g, s.celestial, body, y, r * 4, .38);
  glow(g, s.celestial, body, y, r * 2, .45);
  for (let j = -r; j <= r; j++) {
    const d = round(Math.sqrt(r * r + 2 - j * j));
    rect(g, s.celestial, body - d, y + j, d * 2 + 1);
  }
  if (ui.isNight) {
    const shade = mixHex(s.celestial, s.skyMid, .23);
    rect(g, shade, body - 4, y - 2, 2, 2);
    rect(g, shade, body + 1, y + 2, 3);
    rect(g, shade, body + 2, y - 3);
  }
}

/** Broken ridges with lit rock faces towards the valley and haze between layers. */
function mountains(g: Brush, lake: number, state: PixelDayState) {
  const { scene: s, ui } = state;
  const rng = random(879), w = g.canvas.width;
  const rim = mixHex(s.skyHorizon, s.celestial, .25);
  const ridges = [
    [12, 15, 10, 25, 19, 27, 33, 24, 29, 19, 25, 16, 12, 9, 18, 23, 30, 35, 24, 30, 35],
    [18, 14, 26, 17, 21, 22, 14, 21, 24, 32, 40, 29, 23, 15, 8, 10, 16, 22, 31, 24, 20],
    [24, 15, 16, 10, 18, 16, 22, 27, 18, 22, 17, 12, 7, 4, 5, 10, 14, 19, 15, 22, 29],
  ];
  ridges.forEach((heights, layer) => {
    const base = layer === 0 ? mixHex(s.mountainFar, s.skyHorizon, .42) : layer === 1 ? s.mountainFar : s.mountainNear;
    const stone = mixHex(base, s.trees, .38);
    const sunlit = mixHex(base, rim, layer === 1 ? .47 : .23);
    const top = mixHex(sunlit, rim, .62);
    const ice = mixHex(top, '#f5fcff', ui.isNight ? .06 : .53);
    for (let x = 0; x < w; x++) {
      const t = x / w * (heights.length - 1), k = Math.floor(t);
      const slope = heights[k + 1]! - heights[k]!;
      const height = round((heights[k]! + (t - k) * slope) * lake / 58 + 1.2 * sin(x * .72) + rng() * 1.8);
      const facing = x < w * .66 ? -1 : 1;
      const lit = slope * facing > 0;
      rect(g, base, x, lake - height, 1, height);
      for (let dy = 0; dy < height; dy++) {
        const grain = sin(x * .73 + dy * facing * .48) + cos(x * .32 + dy * facing * .42) + rng() * .72;
        const cap = height - dy * 1.6 + grain * 2 > 32 * lake / 58;
        const shade = cap && layer !== 2 ? (lit ? ice : sunlit) : dy === 0 && lit ? top
          : lit && grain > dy / height * 2.8 - .8 ? sunlit : grain < -.55 ? stone : base;
        if (shade !== base) rect(g, shade, x, lake - height + dy);
      }
    }
    const mist = g.createLinearGradient(0, lake - 19, 0, lake);
    mist.addColorStop(0, s.skyHorizon + '00');
    mist.addColorStop(1, s.skyHorizon + (layer === 2 ? '55' : 'ab'));
    g.fillStyle = mist;
    g.fillRect(0, lake - 19, w, 19);
  });
}

function forest(g: Brush, lake: number, house: number, state: PixelDayState) {
  const s = state.scene;
  const w = g.canvas.width, rng = random(239);
  const leaf = mixHex(s.trees, s.skyHorizon, state.ui.isNight ? .16 : .33);
  function pine(x: number, h: number, shadow: string, light: string) {
    rect(g, shadow, x, lake - h, 1, h);
    for (let j = 1; j < h - 1; j++) {
      const side = Math.floor(j * .21 + (j % 4) * .37 + rng() * .76);
      rect(g, shadow, x - side, lake - h + j, side * 2 + 1);
      if (j % 4 !== 0) rect(g, light, x - side, lake - h + j, Math.ceil(side * rng()));
    }
  }
  const haze = mixHex(s.mountainNear, s.skyHorizon, .17);
  for (let x = 0; x < w; x += 2) {
    const v = Math.abs(x / w - .66);
    pine(x, round((.4 + rng()) * Math.min(12, 3 + v * 35)), haze, s.mountainFar);
  }
  for (let x = 0; x < w; x += 3) {
    const f = x / w;
    if (f > .58 && f < .72) continue;
    pine(x, round((.56 + rng() * .52) * (f > .90 ? 32 : f > .48 && f < .58 ? 11 : 18)), s.trees, leaf);
  }
  rect(g, s.trees, house - 9, lake - 2, w - house + 9, 2);
  rect(g, leaf, house - 7, lake - 3, w - house + 7);
  for (let x = house - 9; x < w; x += 4) rect(g, s.cabinRoof, x, lake - 5, 1, 4);
  rect(g, s.cabinWall, house - 9, lake - 4, w - house + 9);
  rect(g, s.trees, 0, lake - 1, round(w * .56));
}

function cabin(g: Brush, x: number, y: number, state: PixelDayState) {
  const { scene: s, ui, windowGlow } = state;
  const edge = s.cabinRoof;
  const beam = mixHex(s.cabinWall, '#ed9952', ui.isNight ? .19 : .64);
  const tile = mixHex(edge, '#c05b36', ui.isNight ? .32 : .85);
  const roof = mixHex(tile, s.skyHorizon, .46);
  rect(g, edge, x, y - 11, 23, 11);
  for (let j = 1; j < 10; j++) {
    rect(g, j % 2 ? s.cabinWall : beam, x + 1, y - j, 10);
    if (j % 2) rect(g, s.cabinWall, x + 12, y - j, 10);
  }
  rect(g, edge, x + 13, y - 20, 3, 6);
  rect(g, beam, x + 13, y - 20, 1, 5);
  rect(g, edge, x + 12, y - 21, 5);
  for (let r = 0; r < 8; r++) {
    const left = x + 5 - r, right = x + 6 + r, top = y - 18 + r;
    rect(g, edge, left, top, 13 + 2 * r, 2);
    if (r > 1) rect(g, s.cabinWall, left + 2, top + 2, 2 * r - 2);
    rect(g, r % 2 ? tile : roof, right, top, 11);
    if (r % 2) for (let i = 0; i < 10; i += 3) rect(g, edge, right + i, top);
    rect(g, roof, left, top, 2);
    rect(g, edge, right - 1, top, 1, 2);
  }
  rect(g, edge, x + 2, y - 8, 4, 8);
  rect(g, beam, x + 2, y - 1, 4);
  rect(g, s.skyHorizon, x + 4, y - 4);
  rect(g, edge, x + 6, y - 8, 5, 6);
  rect(g, edge, x + 4, y - 13, 3, 3);
  rect(g, s.skyMid, x + 5, y - 12);
  rect(g, beam, x - 2, y, 25);
  rect(g, edge, x - 3, y + 1, 28);
  const glass = mixHex(s.skyMid, s.cabinWindow, windowGlow);
  for (const offset of [7, 13, 18]) {
    const px = x + offset;
    rect(g, glass, px, y - 7, 3, 4);
    rect(g, edge, px + 1, y - 7, 1, 4);
    rect(g, edge, px, y - 6, 3);
    glow(g, '#ff9c34', px + 1, y - 5, 5, .36 * windowGlow);
  }
  rect(g, '#ffffb7', x, y - 7, 2, 2);
  glow(g, '#ffad3b', x, y - 6, 7, .18 + .45 * windowGlow);
}

function sky(g: Brush, lake: number, state: PixelDayState, time: number) {
  const { scene: s, cloudDensity, starOpacity } = state;
  const w = g.canvas.width;
  if (starOpacity > .12) {
    const rng = random(162);
    for (let i = 0; i < 90; i++) {
      const x = rng() * w, y = rng() * lake * .8;
      g.globalAlpha = starOpacity * (.55 + .45 * sin(time * 1.7 + i));
      rect(g, s.celestial, x, y);
      if (i % 11 === 0 && g.globalAlpha > .72) {
        g.globalAlpha = .57;
        rect(g, s.celestial, x - 1, y, 3);
        rect(g, s.celestial, x, y - 1, 1, 3);
      }
    }
  }
  const rng = random(712);
  for (let i = 0; i < 3 + round(cloudDensity * 8); i++) {
    const height = (i % 3 + 1) * 2, span = 17 + i % 4 * 9;
    const px = round(((i * .37 + .56) * w + time * (.42 + i % 4 * .46)) % (w + 60)) - 48;
    const py = 4 + (i * 13) % 25;
    g.globalAlpha = (state.ui.isNight ? .24 : .46) + cloudDensity * .3;
    for (let j = 0; j < span; j++) {
      const peak = Math.max(1, round(height * sin(j / span * PI) * (.73 + .26 * cos(j * .5 + i)) + rng()));
      rect(g, s.cloud, px + j, py - peak, 1, peak);
      if (peak >= 2) rect(g, s.skyHorizon, px + j, py - peak);
    }
    g.globalAlpha *= .6;
    rect(g, s.cloud, px - 5, py + 1, span * .78);
    rect(g, s.cloud, px + span * .9, py - 1, 6);
  }
  g.globalAlpha = 1;
}

function water(g: Brush, land: HTMLCanvasElement, lake: number, x: number, body: number, state: PixelDayState, time: number) {
  const { scene: s, rainIntensity } = state;
  const w = g.canvas.width, h = g.canvas.height, rng = random(213);
  // Sample narrow mirrored slices of the cached shore, not the active drawing buffer.
  for (let j = 0; j < h - lake; j++) {
    const phase = j * .94 + time * 1.8;
    g.globalAlpha = (.82 - j / (h - lake) * .55) * (.72 + .24 * sin(j * 6.6 + time));
    const shift = round((sin(phase) + sin(j * 4.13 - time)) * (.6 + j * .074));
    g.drawImage(land, 0, lake - 1 - round(j * 1.27), w, 1, shift, lake + j, w, 1);
    for (let i = 0; i < 3; i++) {
      const glint = .5 + .5 * sin(time * (1 + rng() * 2) + 9 * rng());
      const lit = i === 0 && rainIntensity < OVERCAST_RAIN_INTENSITY;
      const px = lit ? body + shift + (rng() - .5) * (7 + j * .49) : rng() * w;
      g.globalAlpha = glint * (lit ? .95 : .38);
      rect(g, s.reflection, px, lake + j, 1 + rng() * 5);
    }
  }
  g.globalAlpha = 1;
  rect(g, s.trees, x - 13, lake + 2, 19, 2);
  rect(g, s.cabinWall, x - 12, lake + 2, 18);
  for (let i = 0; i < 4; i++) {
    rect(g, s.trees, x - 12 + 5 * i, lake, 1, 7);
    rect(g, s.skyHorizon, x - 12 + 5 * i, lake);
  }
  const bx = round(w * .565 + sin(time * .8));
  const by = lake + round((h - lake) * .46 + sin(time * 1.7) * .65);
  g.globalAlpha = .45;
  rect(g, s.trees, bx - 4, by + 4, 9);
  rect(g, s.reflection, bx - 6 + sin(time), by + 5, 6);
  g.globalAlpha = 1;
  rect(g, s.trees, bx - 6, by, 13);
  rect(g, s.trees, bx - 5, by + 1, 11);
  rect(g, s.trees, bx - 4, by + 2, 9);
  rect(g, s.cabinWall, bx - 4, by + 1, 9);
  rect(g, s.skyHorizon, bx - 5, by, 9);
  rect(g, s.trees, bx + 4, by - 1, 3);
  for (let j = 0; j < 4; j++) rect(g, s.cabinRoof, bx - j * 2, by - 1 + j, 2);
  rect(g, s.trees, bx - 9, by + 3, 3);
}

function details(g: Brush, lake: number, house: number, state: PixelDayState, time: number) {
  const { scene: s, rainIntensity, birdOpacity, windowGlow } = state;
  const w = g.canvas.width, h = g.canvas.height;
  if (windowGlow > .35) {
    for (let j = 0; j < 5; j++) {
      const z = (time * 2.7 + j * 1.9) % 10;
      g.globalAlpha = (10 - z) * .06;
      rect(g, '#fcf4e8', house + 14 - z * .42 + sin(z + time), lake - 24 - z, 2 + (j % 2));
    }
  }
  if (birdOpacity > .25) {
    g.globalAlpha = birdOpacity;
    for (let i = 0; i < 3; i++) {
      const x = w * (.51 + .037 * i) + 3 * sin(time * .6 + i);
      const y = round(lake * .28 + (i % 2) * 4 + sin(time * .9 + i));
      const dy = sin(time * 5 + i) > -.4 ? -1 : 1;
      rect(g, s.trees, x, y);
      rect(g, s.trees, x - 2, y + dy, 2);
      rect(g, s.trees, x + 1, y + dy, 2);
    }
  }
  if (rainIntensity > .12) {
    const rng = random(8231);
    for (let i = 0; i < rainIntensity * w * .48; i++) {
      const y = (rng() + time * (.45 + rng() * .3)) % 1;
      const x = (rng() * w + (1 - y) * h * .21) % w;
      g.globalAlpha = .28 + rng() * .44;
      rect(g, s.rain, x, h * y, 1, 2);
      rect(g, s.rain, x + 1, h * y - 2, 1, 2);
    }
    for (let i = 0; i < 10; i++) {
      const t = (time * 1.6 + rng()) % 1, x = w * rng(), y = lake + rng() * (h - lake);
      g.globalAlpha = .6 * (1 - t);
      rect(g, s.rain, x - t * 4, y, 2);
      rect(g, s.rain, x + t * 4, y, 2);
    }
  }
  g.globalAlpha = 1;
  const rng = random(413);
  for (let i = 0; i < 25; i++) {
    const x = w - 1 - round(rng() * 23), y = h - round(rng() * 7 + 5);
    rect(g, s.trees, x, y, 1, h - y);
    rect(g, s.trees, x + sin(time * 1.4 + i * .37), y - 2, 1, 3);
  }
}

/** Cache only the current size and minute. No rendering work writes to the DOM theme. */
export function createLake(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  const background = canvas.ownerDocument.createElement('canvas').getContext('2d');
  const land = canvas.ownerDocument.createElement('canvas').getContext('2d');
  let latest: PixelDayState | undefined;
  let body = 0, lake = 0, house = 0;
  return {
    draw(state: PixelDayState, time: number) {
      if (!ctx || !background || !land || !canvas.width || !canvas.height) return;
      const { width: w, height: h } = canvas;
      if (latest !== state || background.canvas.width !== w || background.canvas.height !== h) {
        latest = state;
        for (const g of [background, land]) {
          if (g.canvas.width !== w) g.canvas.width = w;
          if (g.canvas.height !== h) g.canvas.height = h;
        }
        lake = round(h * .64);
        house = round(w * .81) - 11;
        // Trace a shallow arc through the gap in the ridges. On narrow panels
        // keep the disc to the left of the caption, including at noon.
        const progress = state.ui.isNight
          ? ((state.hour + 5) % 24) / 11
          : (state.hour - 5.5) / 14;
        const arc = Math.max(0, Math.min(1, progress));
        body = round(w * (.64 + .052 * arc) - Math.max(0, 162 - w) * .08);
        backdrop(background, lake, body, arc, state);
        land.clearRect(0, 0, w, h);
        mountains(land, lake, state);
        forest(land, lake, house, state);
        cabin(land, house, lake - 2, state);
      }
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(background.canvas, 0, 0);
      sky(ctx, lake, state, time);
      ctx.drawImage(land.canvas, 0, 0);
      water(ctx, land.canvas, lake, house, body, state, time);
      details(ctx, lake, house, state, time);
    },
  };
}
