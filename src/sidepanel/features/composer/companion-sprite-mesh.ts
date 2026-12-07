import type { SpriteMotion } from './companion-sprite-motion.ts';

export type MeshPoint = [number, number];
export type Mesh = MeshPoint[];
export type Contour = { raw: string; vertices: (ContourVertex | null)[]; crown: number; center: number };
type ContourVertex = { cmd: string; a: number; b: number; c: number; wa: number; wb: number; wc: number };
type Cell = { i: number; j: number; x: number; y: number; w: number; h: number };
export interface FacePatch { canvas: HTMLCanvasElement; x: number; y: number; w: number; h: number; alpha: number; revision: number }
type FaceTexture = { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null; patch?: FacePatch; revision?: number };

// All controls use the 168 × 116 design canvas. The bottom band, including the binding,
// is fixed. The two triangles of each cell use the same affine map for paint and hit testing.
const X = [0, 40, 67, 83, 102, 131, 168];
const Y = [0, 27, 58, 76, 92, 105, 116];
const W = 168, H = 116;
const cells: Cell[] = [];
for (let j = 0; j < Y.length - 1; j++) {
  for (let i = 0; i < X.length - 1; i++) {
    cells.push({ i, j, x: X[i]!, y: Y[j]!, w: X[i+1]! - X[i]!, h: Y[j+1]! - Y[j]! });
  }
}
const ease = (t: number) => { t = Math.max(0, Math.min(1, t)); return t*t*(3-2*t); };
const falloff = (x: number, center: number, span: number) => ease(1 - Math.abs(x-center)/span);

export function makeMesh(m: SpriteMotion, carryX = 0, carryY = 0): Mesh | null {
  if (!(m.headX || m.headY || m.roll || m.shoulderX || m.shoulderY || m.width
        || m.handX || m.handY || m.flyaway || carryX || carryY)) return null;
  const coords: Mesh = [];
  const theta = m.roll * Math.PI / 180, cs = Math.cos(theta), sn = Math.sin(theta);
  for (const y of Y) {
    for (const x of X) {
      const head = 1 - ease((y-65)/30);
      const shoulder = falloff(y, 84, 21);
      const fingers = falloff(x, m.handCenter, 28) * falloff(y, 94, 11);
      const tuft = falloff(x, 82, 42) * (1-ease(y/44));
      const neck = 1-ease((y-66)/39);
      const dx = (x-83)*(cs-1) - (y-78)*sn;
      const dy = (x-83)*sn + (y-78)*(cs-1);
      coords.push([x + (m.headX + dx)*head + (m.shoulderX + (x-83)*m.width)*shoulder
        + m.handX*fingers + m.flyaway*tuft + carryX*neck,
      y + (m.headY + dy)*head + m.shoulderY*shoulder + m.handY*fingers + carryY*neck]);
    }
  }
  return coords;
}

function cellIndex(x: number, y: number): number {
  let i = 0, j = 0;
  while (i + 2 < X.length && x >= X[i + 1]!) i++;
  while (j + 2 < Y.length && y >= Y[j + 1]!) j++;
  return j * (X.length - 1) + i;
}

export function parseContour(raw: unknown): Contour | null {
  if (typeof raw !== 'string' || !raw.startsWith('M')) return null;
  const pieces = raw.match(/[MLZ]|-?(?:\d+\.?\d*|\.\d+)/g);
  const vertices: Contour["vertices"] = [];
  let last = 'M', minY = H, sum = 0, samples = 0;
  for (let i = 0; i < pieces!.length;) {
    const token = pieces![i++];
    if (token === 'Z') { vertices.push(null); continue; }
    if (token === 'M' || token === 'L') { last = token; continue; }
    const x = Number(token), y = Number(pieces![i++]);
    if (!Number.isFinite(y)) return null;
    const cell = cells[cellIndex(x,y)]!;
    const u = (x-cell.x)/cell.w, v = (y-cell.y)/cell.h;
    const a = cell.j*X.length + cell.i, c = a + X.length + 1;
    const b = u >= v ? a + 1 : a + X.length;
    vertices.push({ cmd: last, a, b, c, wa: 1-Math.max(u,v), wb: Math.abs(u-v), wc: Math.min(u,v) });
    minY = Math.min(minY, y);
    if (y > 32 && y < 72) { sum += x; samples++; }
    last = 'L';
  }
  return { raw, vertices, crown: minY, center: samples ? sum/samples : 83 };
}

const rounded = (n: number) => Math.round(n*10)/10;
export function warpedContour(shape: Contour, mesh: Mesh | null): string {
  if (!mesh) return shape.raw;
  return shape.vertices.map(v => {
    if (!v) return 'Z';
    const a = mesh[v.a]!, b = mesh[v.b]!, c = mesh[v.c]!;
    return v.cmd + rounded(a[0]*v.wa+b[0]*v.wb+c[0]*v.wc) + ' ' + rounded(a[1]*v.wa+b[1]*v.wb+c[1]*v.wc);
  }).join('');
}

let triangles: Path2D[][] | undefined;
function clips() {
  if (triangles) return triangles;
  triangles = cells.map(({x,y,w,h}) => {
    const tri = (pts: MeshPoint[]) => {
      const p = new Path2D(), mid = pts.reduce<MeshPoint>(([a,b],[px,py]) => [a+px/3,b+py/3], [0,0]);
      // Less than a physical image pixel of overlap prevents antialiasing seams.
      pts.forEach(([px,py], k) => {
        const len = Math.hypot(px-mid[0],py-mid[1]);
        p[k ? 'lineTo' : 'moveTo'](px + .5*(px-mid[0])/len, py + .5*(py-mid[1])/len);
      });
      p.closePath();
      return p;
    };
    return [tri([[x,y],[x+w,y],[x+w,y+h]]), tri([[x,y],[x+w,y+h],[x,y+h]])];
  });
  return triangles;
}

function paintPatch(ctx: CanvasRenderingContext2D, patch: FacePatch): void {
  ctx.save();
  ctx.globalAlpha *= patch.alpha;
  ctx.drawImage(patch.canvas, patch.x, patch.y, patch.w, patch.h);
  ctx.restore();
}

const faceTextures = new WeakMap<CanvasRenderingContext2D, FaceTexture>();
export function releaseMesh(ctx: CanvasRenderingContext2D): void {
  faceTextures.delete(ctx);
}

function faceTexture(ctx: CanvasRenderingContext2D, image: HTMLImageElement, patch: FacePatch): HTMLCanvasElement {
  let texture = faceTextures.get(ctx);
  if (!texture) {
    const canvas = patch.canvas.ownerDocument.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    texture = { canvas, ctx: canvas.getContext('2d') };
    faceTextures.set(ctx,texture);
  }
  if (texture.patch !== patch || texture.revision !== patch.revision) {
    const target = texture.ctx!;
    target.setTransform(texture.canvas.width/W,0,0,texture.canvas.height/H,0,0);
    target.clearRect(0,0,W,H);
    target.drawImage(image,0,0,W,H);
    paintPatch(target,patch);
    texture.patch = patch;
    texture.revision = patch.revision;
  }
  return texture.canvas;
}

export function paintMesh(ctx: CanvasRenderingContext2D, image: HTMLImageElement | HTMLCanvasElement, mesh: Mesh | null, patch: FacePatch | null = null): void {
  if (!mesh) {
    ctx.drawImage(image,0,0,W,H);
    if (patch) paintPatch(ctx,patch);
    return;
  }
  const masks = clips(), scaleX = ((image as HTMLImageElement).naturalWidth || image.width)/W, scaleY = ((image as HTMLImageElement).naturalHeight || image.height)/H;
  // Merge mobile eyelids before clipping their triangles. Painting an opaque lid
  // over a second antialiased copy of the open eye leaks a hairline at cell seams.
  const face = patch && faceTexture(ctx,image as HTMLImageElement,patch);
  cells.forEach(({i,j,x,y,w,h}, index) => {
    const k = j*X.length + i;
    const a = mesh[k]!, r = mesh[k+1]!, b = mesh[k+X.length]!, d = mesh[k+X.length+1]!;
    const hasPatch = patch && patch.x < x+w+1 && patch.x+patch.w > x-1
      && patch.y < y+h+1 && patch.y+patch.h > y-1;
    const sx = Math.max(0,x-1), sy = Math.max(0,y-1);
    const sw = Math.min(x+w+1,W)-sx, sh = Math.min(y+h+1,H)-sy;
    for (let side = 0; side < 2; side++) {
      const xx = (side ? d[0]-b[0] : r[0]-a[0])/w;
      const xy = (side ? d[1]-b[1] : r[1]-a[1])/w;
      const yx = (side ? b[0]-a[0] : d[0]-r[0])/h;
      const yy = (side ? b[1]-a[1] : d[1]-r[1])/h;
      ctx.save();
      ctx.transform(xx,xy,yx,yy,a[0]-xx*x-yx*y,a[1]-xy*x-yy*y);
      ctx.clip(masks[index]![side]!);
      ctx.drawImage(hasPatch ? face! : image, sx*scaleX,sy*scaleY,sw*scaleX,sh*scaleY, sx,sy,sw,sh);
      ctx.restore();
    }
  });
}
