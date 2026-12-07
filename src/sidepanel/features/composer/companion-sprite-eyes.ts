import type { MeshPoint, FacePatch } from './companion-sprite-mesh.ts';
import type { SpriteName } from './companion-sprite-motion.ts';

type Landmark = [number, number, number, number, number, number, number, string];
type Eye = {
  cx: number; cy: number; rx: number; ry: number; angle: number; aperture: MeshPoint[]; opening: Path2D;
  iris?: HTMLCanvasElement; left?: number; top?: number; white?: CanvasGradient;
};

import { paintBlink } from './companion-sprite-blink.ts';

// The lid openings and iris ellipses were traced on each open-eyed 336 × 232 drawing.
// Keep them in source pixels. Some expressions tilt the eyes or partially cover them
// with a book, and cannot share the front-facing pose's outlines.
const landmarks: Partial<Record<SpriteName, Landmark[]>> = {
  'bookmark': [
    [149.2, 134.4, 9.9, 12.5, 8.9, 131, 119, "8 1 16 0 22 1 26 4 28 11 28 18 25 24 21 27 18 28 13 27 8 24 1 18 0 15 1 7"],
    [194.8, 142.1, 9.3, 12.1, 13.0, 184, 128, "21 2 27 9 27 18 22 23 20 24 11 26 7 26 5 25 2 22 0 16 0 13 2 7 10 0 16 0"],
  ],
  'cup-low': [
    [151.2, 122.3, 10.2, 14.6, 178.5, 132, 106, "15 0 20 0 22 1 27 6 29 11 29 21 28 24 23 30 20 31 8 28 4 26 0 22 0 16 1 12 4 7 8 3"],
    [199.2, 120.3, 10.2, 14.6, 177.1, 188, 104, "14 0 19 2 23 5 27 11 29 19 27 23 23 26 15 30 10 31 7 30 2 25 0 19 0 11 4 2 8 0"],
  ],
  'cup-mid': [
    [149.7, 134.4, 9.2, 11.7, 175.6, 132, 118, "11 0 18 0 21 1 24 5 27 14 27 19 25 24 20 28 15 28 8 26 4 24 0 19 0 10 2 6 5 3"],
    [193.1, 131.5, 9.3, 11.8, 178.1, 183, 114, "15 0 20 2 25 7 28 17 26 21 23 24 12 29 7 29 5 28 1 23 0 20 0 13 2 6 5 2 10 0"],
  ],
  'leaf-low': [
    [157.5, 139.6, 9.7, 12.5, 173.7, 140, 126, "21 0 25 5 27 10 27 17 25 22 22 25 19 26 6 25 2 23 0 21 0 11 2 7 8 1 10 0"],
    [200.3, 130.0, 8.6, 12.1, 171.5, 191, 116, "14 0 18 2 20 4 22 8 23 13 22 17 19 21 11 26 8 26 3 23 0 17 0 8 1 4 6 0"],
  ],
  'look-mid': [
    [157.9, 138.8, 9.8, 13.1, 7.9, 140, 124, "11 0 21 0 26 3 28 11 28 15 25 23 22 26 17 28 13 27 3 21 0 15 1 9 4 4"],
    [199.7, 145.9, 9.0, 12.4, 13.8, 190, 132, "16 0 20 2 22 4 25 10 25 16 23 21 18 24 10 26 6 26 4 25 0 20 0 10 2 6 6 1 8 0"],
  ],
  'look': [
    [146.5, 121.3, 10.6, 15.1, 4.5, 128, 105, "20 0 24 1 28 8 29 12 29 19 26 26 22 30 20 31 15 31 5 27 0 22 0 14 2 9 7 3 14 0"],
    [194.0, 123.7, 10.6, 14.9, 3.4, 183, 108, "16 0 20 2 26 9 28 15 28 21 25 25 22 27 13 30 7 30 2 26 0 22 0 10 1 7 6 1 8 0"],
  ],
  'neutral': [
    [144.7, 127.2, 10.6, 14.9, 178.5, 126, 111, "20 0 23 1 28 8 29 11 29 21 28 24 24 29 20 31 17 31 5 27 1 23 0 17 3 9 8 3 15 0"],
    [194.3, 125.2, 10.6, 14.8, 176.6, 183, 109, "12 0 17 1 22 4 26 9 28 13 29 20 27 24 24 26 13 31 10 31 4 28 2 25 0 20 0 11 2 5 5 1"],
  ],
  'page': [
    [151.7, 125.7, 10.5, 14.7, 178.7, 133, 110, "22 0 27 6 29 12 29 19 27 25 21 30 15 30 6 27 1 22 0 19 0 15 3 7 7 3 12 0"],
    [198.8, 124.7, 10.2, 14.6, 178.3, 188, 108, "13 0 20 3 26 10 27 12 27 22 23 26 13 31 8 31 6 30 1 24 0 21 0 11 4 2 10 0"],
  ],
  'read-end': [
    [181.3, 136.9, 9.5, 14.2, 30.9, 163, 121, "24 1 28 4 29 8 29 14 28 18 25 23 21 27 16 29 12 29 10 28 1 19 0 17 0 12 3 7 10 2 17 0"],
    [219.7, 146.2, 7.2, 13.3, 29.6, 210, 133, "19 1 21 4 21 11 17 20 7 25 3 25 0 22 0 14 2 9 4 6 10 1 13 0 17 0"],
  ],
  'read-mid': [
    [141.7, 133.9, 8.7, 12.1, 8.4, 127, 118, "10 0 14 0 19 2 22 5 23 10 23 19 20 25 15 28 12 28 8 26 2 21 0 17 0 10 1 7 5 2"],
    [182.6, 144.2, 9.3, 12.5, 10.4, 172, 129, "20 1 25 5 28 12 28 18 27 20 22 25 20 26 6 27 2 23 0 18 0 13 2 8 9 0 17 0"],
  ],
  'read-start': [
    [143.2, 139.8, 9.3, 12.7, 7.0, 126, 125, "9 1 14 0 20 1 25 6 26 8 26 19 23 24 19 27 13 27 11 26 4 20 0 15 0 9 5 3"],
    [186.7, 145.9, 9.0, 12.2, 13.1, 177, 133, "20 2 23 5 25 10 25 15 24 17 17 22 10 25 6 25 4 24 0 19 0 9 2 5 8 0 15 0"],
  ],
  'receive': [
    [152.4, 117.8, 10.1, 13.2, 178.3, 134, 103, "23 1 28 9 28 20 25 25 20 28 16 28 6 26 3 24 1 21 0 15 1 11 4 6 8 2 13 0 19 0"],
    [199.3, 116.2, 9.8, 13.2, 175.3, 189, 101, "17 1 20 3 26 10 27 14 27 20 24 24 20 26 13 28 8 28 2 24 0 19 0 9 3 3 8 0 13 0"],
  ],
  'shy-low': [
    [147.2, 126.0, 10.2, 13.3, 178.2, 129, 111, "23 1 28 10 28 19 26 24 24 26 20 28 15 28 5 26 0 20 0 14 1 10 3 7 8 2 13 0"],
    [195.5, 124.5, 10.2, 13.4, 177.1, 184, 109, "12 0 17 1 21 3 26 8 29 15 29 20 24 25 13 29 10 29 6 27 3 24 1 20 0 14 3 4 7 1"],
  ],
  'shy': [
    [145.7, 128.6, 10.1, 12.7, 177.9, 127, 114, "25 3 28 9 29 13 28 20 25 25 21 27 15 27 1 21 0 19 0 14 1 10 3 6 8 2 12 0 20 0"],
    [193.7, 128.7, 9.9, 12.9, 179.9, 183, 114, "16 0 23 4 26 7 28 12 28 19 26 22 14 27 7 27 5 26 1 21 0 18 0 11 4 2 7 0"],
  ],
  'sigh': [
    [158.7, 127.5, 9.7, 13.9, 1.2, 139, 113, "24 1 27 4 29 9 29 19 27 24 22 28 16 28 8 26 4 24 2 22 0 17 0 11 1 9 17 0 22 0"],
    [203.5, 126.4, 8.6, 12.0, 176.1, 194, 114, "22 3 23 5 24 14 23 16 18 21 12 24 7 24 5 23 2 20 0 15 0 8 3 2 5 0 12 0"],
  ],
  'think-mid': [
    [158.0, 117.2, 9.8, 14.7, 160.8, 140, 102, "17 0 22 3 27 10 28 13 28 23 23 29 16 32 7 32 4 31 1 29 0 27 0 15 3 10 11 1 13 0"],
    [202.9, 102.6, 8.5, 15.1, 159.4, 190, 87, "9 0 14 2 18 6 23 16 24 20 24 24 23 26 20 29 16 31 12 31 7 29 2 23 0 16 0 12 4 3 6 1"],
  ],
  'think': [
    [161.7, 117.8, 10.1, 15.2, 159.6, 142, 102, "20 1 26 6 30 14 30 24 28 28 24 31 18 33 11 34 6 33 2 31 0 28 0 21 2 15 9 5 13 1 15 0"],
    [209.6, 105.1, 9.1, 15.7, 166.8, 197, 89, "7 0 12 0 18 5 21 11 24 20 24 26 23 28 21 30 17 32 10 32 5 29 2 25 0 19 0 11 4 3"],
  ],
  'write-mid': [
    [147.8, 133.3, 8.8, 12.1, 1.3, 131, 118, "11 0 16 0 19 1 22 3 25 9 25 20 23 24 19 27 13 27 5 22 0 16 0 10 1 7 6 2"],
    [190.7, 138.2, 9.0, 12.1, 9.5, 181, 124, "17 0 24 6 26 11 26 16 25 18 19 23 11 26 6 26 1 22 0 19 0 10 5 2 8 0"],
  ],
  'write': [
    [146.4, 136.5, 9.1, 12.4, 2.5, 129, 122, "11 0 16 0 21 2 24 5 26 9 26 18 24 23 21 26 17 27 13 26 3 19 0 15 1 9 3 5 6 2"],
    [190.2, 140.9, 9.2, 12.2, 9.4, 180, 128, "23 4 25 7 27 15 20 21 11 25 5 24 2 21 0 17 0 10 2 5 8 0 17 0"],
  ],
};

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

function describeEye([cx, cy, rx, ry, degrees, left, top, offsets]: Landmark): Eye {
  const coordinates = offsets.split(' ').map(Number), aperture: MeshPoint[] = [];
  for (let i = 0; i < coordinates.length; i += 2) {
    aperture.push([left + coordinates[i]! + .5, top + coordinates[i + 1]! + .5]);
  }
  const angle = degrees * Math.PI / 180;
  // Interpolate the traced edge rather than drawing straight chords through the lid.
  const opening = new Path2D();
  const n = aperture.length;
  opening.moveTo(...aperture[0]!);
  for (let i = 0; i < n; i++) {
    const a = aperture[(i+n-1)%n]!, b = aperture[i]!, c = aperture[(i+1)%n]!, d = aperture[(i+2)%n]!;
    opening.bezierCurveTo(
      b[0]+(c[0]-a[0])/6, b[1]+(c[1]-a[1])/6,
      c[0]-(d[0]-b[0])/6, c[1]-(d[1]-b[1])/6, ...c,
    );
  }
  opening.closePath();
  return { cx, cy, rx, ry, angle, aperture, opening };
}

function surface(doc: Document, w: number, h: number): HTMLCanvasElement {
  const canvas = doc.createElement('canvas');
  canvas.width = w; canvas.height = h;
  return canvas;
}

function prepareEyes(doc: Document, image: HTMLImageElement, key: SpriteName) {
  const eyes = landmarks[key]!.map(describeEye);
  const points = eyes.flatMap(eye => eye.aperture);
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const x = Math.floor(Math.min(...xs)-9), y = Math.floor(Math.min(...ys)-9);
  const w = Math.ceil(Math.max(...xs)+9) - x, h = Math.ceil(Math.max(...ys)+9) - y;
  const canvas = surface(doc,w,h), ctx = canvas.getContext('2d')!;
  ctx.translate(-x,-y);
  for (const eye of eyes) {
    const radius = Math.ceil(Math.max(eye.rx,eye.ry)+2);
    const left = Math.floor(eye.cx)-radius, top = Math.floor(eye.cy)-radius;
    const size = 2*radius+2, iris = surface(doc,size,size);
    const layer = iris.getContext('2d')!;
    layer.translate(-left,-top);
    layer.beginPath();
    layer.ellipse(eye.cx,eye.cy,eye.rx+.15,eye.ry+.15,eye.angle,0,Math.PI*2);
    layer.clip();
    layer.drawImage(image,left,top,size,size,left,top,size,size);
    eye.iris = iris; eye.left = left; eye.top = top;
    const white = ctx.createLinearGradient(0,eye.cy-eye.ry,0,eye.cy+eye.ry);
    white.addColorStop(0,'#eee9ed');
    white.addColorStop(.36,'#faf8f9');
    white.addColorStop(1,'#fffdf9');
    eye.white = white;
  }
  return { x, y, w, h, canvas, ctx, eyes, gazeX: NaN, gazeY: NaN, blink: NaN,
    patch: { canvas, x:x/2, y:y/2, w:w/2, h:h/2, alpha:1, revision:0 } };
}

// The mesh still moves the entire head. Only the iris, its pupil and its original
// highlights slide inside this anchored aperture. Closed and hidden eyes have no rig.
export function createEyePainter(doc: Document) {
  const prepared = new WeakMap<HTMLImageElement, ReturnType<typeof prepareEyes>>();
  return (image: HTMLImageElement, key: SpriteName, gazeX = 0, gazeY = 0, blink = 0): FacePatch | null => {
    const gx = Math.round(clamp(gazeX,-1,1)*64)/64;
    const gy = Math.round(clamp(gazeY,-1,1)*64)/64;
    if (!landmarks[key] || !(gx || gy || blink)) return null;
    if (!prepared.has(image)) prepared.set(image,prepareEyes(doc,image,key));
    const rig = prepared.get(image)!;
    if (gx === rig.gazeX && gy === rig.gazeY && blink === rig.blink) return rig.patch;
    const { ctx, x, y, w, h, eyes } = rig;
    ctx.clearRect(x,y,w,h);
    ctx.drawImage(image,x,y,w,h,x,y,w,h);
    if (gx || gy) {
      for (const eye of eyes) {
        ctx.save();
        ctx.clip(eye.opening);
        ctx.fillStyle = eye.white!;
        ctx.fillRect(x,y,w,h);
        ctx.drawImage(eye.iris!,eye.left!+eye.rx*.55*gx,eye.top!+eye.ry*.25*gy);
        ctx.restore();
      }
    }
    paintBlink(ctx, image, blink, eyes);
    rig.patch.alpha = blink ? 1 : Math.min(1,Math.hypot(gx,gy)*9);
    rig.patch.revision++;
    rig.gazeX = gx; rig.gazeY = gy; rig.blink = blink;
    return rig.patch;
  };
}
