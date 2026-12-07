import type { MeshPoint } from './companion-sprite-mesh.ts';

type LidEye = { aperture: MeshPoint[] };
type LidColumn = { x: number; top: number; bottom: number; closed: number; lashWidth: number };

// Eyelids cover the painted iris in place. Trace the adjoining lash ink once per
// eye so the lid can lift it off the face without painting over bangs or blush.
const lids = new WeakMap<LidEye, ReturnType<typeof prepareLid>>();

function prepareLid(image: HTMLImageElement, eye: LidEye) {
  const points = eye.aperture;
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const x = Math.floor(minX) - 8, y = Math.floor(minY) - 8;
  const canvas = image.ownerDocument.createElement('canvas');
  const w = canvas.width = Math.ceil(maxX) - x + 9;
  const h = canvas.height = Math.ceil(maxY) - y + 9;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(image, x, y, w, h, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h);
  const rgba = pixels.data;
  const bounds = [];
  const skin: [number[], number[], number[]] = [[], [], []];
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w; i++) {
    const px = Math.max(minX + .01, Math.min(maxX - .01, x + i + .5));
    const intersections = [];
    for (let k = 0; k < points.length; k++) {
      const a = points[k]!, b = points[(k+1) % points.length]!;
      if ((a[0] <= px) === (b[0] <= px)) continue;
      intersections.push(a[1] + (px-a[0]) / (b[0]-a[0]) * (b[1]-a[1]));
    }
    const top = Math.min(...intersections), bottom = Math.max(...intersections);
    bounds.push({ top, bottom });
    for (let j = 0; j < h; j++) {
      const py = y + j + .5, id = j*w+i, p = id*4;
      if (x+i+.5 >= minX && x+i+.5 <= maxX && py >= top-.6 && py <= bottom+.6) {
        mask[id] = 1;
      } else if (rgba[p]! > 225 && rgba[p+1]! > 186 && rgba[p+1]! < 231
          && rgba[p+1]!-rgba[p+2]! > 8 && rgba[p]!-rgba[p+1]! > 19) {
        for (let c = 0; c < 3; c++) skin[c]!.push(rgba[p+c]!);
      }
    }
  }
  const tone = skin.map((values, i) => values.sort((a,b) => a-b)[values.length >> 1] ?? [253,220,200][i]);
  // Walk outwards from the aperture. Stop at the first strip of skin so a
  // disconnected eyebrow or a lock of hair does not disappear with the lash.
  const centerX = (minX+maxX)*.5, centerY = (minY+maxY)*.5;
  const tau = Math.PI*2, rays = 256;
  const edge = new Float32Array(rays);
  for (let i = 0; i < rays; i++) {
    const theta = i*tau/rays, dx = Math.cos(theta), dy = Math.sin(theta);
    let at = 0;
    while (at < w) {
      const col = Math.floor(centerX+at*dx-x), row = Math.floor(centerY+at*dy-y);
      if (!mask[row*w+col]) break;
      at += .25;
    }
    const apertureEdge = at;
    const maxReach = dy > .48 ? 1 : 7;
    for (; at-apertureEdge < maxReach; at += .25) {
      const col = Math.floor(centerX+at*dx-x), row = Math.floor(centerY+at*dy-y);
      const k = (row*w+col)*4, r = rgba[k]!, g = rgba[k+1]!, b = rgba[k+2]!;
      const skinPixel = r > 213 && g > 166 && r-g > 17 && b < g+6;
      const hairPixel = r > 77 && r < 150 && g < 85 && r-g > 35 && r-b > 31;
      if (skinPixel || (hairPixel && at-apertureEdge > 3)) break;
    }
    edge[i]! = at;
  }
  for (let k = 0; k < mask.length; k++) {
    const dx = x+k%w+.5-centerX, dy = y+Math.floor(k/w)+.5-centerY;
    const angle = (Math.atan2(dy,dx)/tau + 1)*rays;
    const i = Math.floor(angle), t = angle-i;
    const limit = (1-t)*edge[i%rays]! + t*edge[(i+1)%rays]!;
    if (Math.hypot(dx,dy) <= limit) mask[k] = 1;
  }
  for (let k = 0; k < mask.length; k++) {
    // Cover antialiased ink fringes without a hard cut into the adjacent skin.
    const adjacent = mask[k-1] || mask[k+1] || mask[k-w] || mask[k+w];
    const diagonal = mask[k-w-1] || mask[k-w+1] || mask[k+w-1] || mask[k+w+1];
    const p = k*4;
    for (let c = 0; c < 3; c++) rgba[p+c]! = tone[c]!;
    rgba[p+3]! = mask[k] || adjacent ? 255 : diagonal ? 175 : 0;
  }
  ctx.putImageData(pixels, 0, 0);
  const left = bounds[0]!, right = bounds[w-1]!;
  const columns = bounds.map(({top, bottom}, i) => {
    const u = Math.max(0, Math.min(1, (x+i+.5-minX) / (maxX-minX)));
    const closed = ((left.top+left.bottom)*(1-u) + (right.top+right.bottom)*u)*.5
      + (maxY-minY)*.14*4*u*(1-u);
    return { x:x+i+.5, top, bottom, closed, lashWidth:.5 + 1.4*Math.sin(Math.PI*u)**.7 };
  }).filter(col => col.x >= minX && col.x <= maxX);
  return { canvas, x, y, w, h, columns };
}

export function paintBlink(ctx: CanvasRenderingContext2D, image: HTMLImageElement, blink: number, eyes: LidEye[]): void {
  if (!(blink > 0)) return;
  for (const eye of eyes) {
    if (!lids.has(eye)) lids.set(eye, prepareLid(image, eye));
    const { canvas, x, y, w, h, columns } = lids.get(eye)!;
    const upper = (col: LidColumn) => col.top + (col.closed - col.top)*blink;
    const lower = (col: LidColumn) => col.bottom + (col.closed - col.bottom)*blink;
    ctx.save();
    ctx.globalAlpha *= Math.min(1, blink / .15);
    ctx.save();
    if (blink < .99) {
      ctx.beginPath();
      ctx.rect(x,y,w,h);
      columns.forEach((col, i) => ctx[i ? 'lineTo' : 'moveTo'](col.x, upper(col)));
      for (let i = columns.length-1; i >= 0; i--) ctx.lineTo(columns[i]!.x,lower(columns[i]!));
      ctx.closePath();
      ctx.clip('evenodd');
    }
    ctx.drawImage(canvas, x, y);
    ctx.restore();
    // Taper the mobile lash at both corners, preserving the slight tilt of the pose.
    const weight = (col: LidColumn) => col.lashWidth * (1 - .2*blink);
    ctx.fillStyle = '#44232b';
    ctx.beginPath();
    columns.forEach((col, i) => ctx[i ? 'lineTo' : 'moveTo'](col.x, upper(col)-weight(col)));
    for (let i = columns.length-1; i >= 0; i--) {
      const col = columns[i]!;
      ctx.lineTo(col.x, upper(col)+weight(col)*.65);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}
