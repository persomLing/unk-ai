export interface SleepAtlasData {
  cols: number;
  width: number;
  height: number;
  frames: { path: string; crown: number; center: number }[];
}

import { parseContour } from './companion-sprite-mesh.ts';

// Each neighbouring pair already shares matching ink landmarks. Interpolate
// just that pair in premultiplied colour, including the transparent perimeter.
export function createSleepAtlas(doc: Document, image: HTMLImageElement, data: SleepAtlasData) {
  const { cols, width, height, frames } = data;
  if (!Array.isArray(frames) || frames.length !== 37 || !Number.isInteger(cols) || cols <= 0 ||
      image.naturalWidth !== cols*width || image.naturalHeight !== Math.ceil(frames.length/cols)*height) return null;
  const poses = frames.map(frame => ({ ...frame, shape: parseContour(frame.path) }));
  if (poses.some(f => !f.shape || !Number.isFinite(f.crown) || !Number.isFinite(f.center))) return null;
  const texture = doc.createElement('canvas');
  texture.width = width;
  texture.height = height;
  const ctx = texture.getContext('2d')!;
  let lastPosition = -1;
  function drawCell(index: number, alpha: number): void {
    ctx.globalAlpha = alpha;
    ctx.drawImage(image, (index%cols)*width, Math.floor(index/cols)*height, width, height, 0, 0, width, height);
  }
  function sample(position: number) {
    const lo = Math.floor(position), hi = Math.min(lo+1, poses.length-1);
    const mix = position-lo;
    if (position !== lastPosition) {
      ctx.clearRect(0,0,width,height);
      ctx.globalCompositeOperation = 'source-over';
      drawCell(lo, 1-mix);
      if (mix > 0) {
        ctx.globalCompositeOperation = 'lighter';
        drawCell(hi, mix);
      }
      lastPosition = position;
    }
    // The dominant sample supplies its alpha-derived outline. Hair and sleeves
    // are registered at sub-frame distances and decorative Zs are never included.
    return { image: texture, shape: poses[mix < .5 ? lo : hi]!.shape,
      center: poses[lo]!.center*(1-mix) + poses[hi]!.center*mix,
      crown: poses[lo]!.crown*(1-mix) + poses[hi]!.crown*mix };
  }
  // decode() alone can leave the first atlas draw deferred. Rasterize one
  // blended cell here, while the idle controller is prewarming before the nod.
  sample(.5);
  ctx.getImageData(Math.floor(width/2), Math.floor(height/2), 1, 1);
  return sample;
}
