import type { ScanSample } from './video-scan-protocol.ts';

type ImagePixels = Uint8Array | Uint8ClampedArray | readonly number[];
type FrameSignature = Uint8Array[];
export type SelectedVideoFrame = { id: string; atMs: number; endMs: number; dataUrl: string };
export type FrameSelection = { frames: SelectedVideoFrame[]; candidates: number };

import { FRAME_SCAN, frameBucket } from './video-scan-protocol.ts';

function dHash(pixels: ImagePixels, width: number, height: number, top: number, bottom: number, columns: number, rows: number) {
  const hash = new Uint8Array(columns * rows);
  const sample = (col: number, row: number) => {
    const x = Math.min(width - 1, Math.floor((col + 0.5) * width / (columns + 1)));
    const y = Math.min(height - 1, Math.floor((top + (bottom - top) * (row + 0.5) / rows) * height));
    const index = (y * width + x) * 4;
    return (pixels[index]! * 77 + pixels[index + 1]! * 150 + pixels[index + 2]! * 29) >> 8;
  };
  for (let row = 0; row < rows; row++) {
    let previous = sample(0, row);
    for (let col = 0; col < columns; col++) {
      const next = sample(col + 1, row);
      hash[row * columns + col] = previous > next ? 1 : 0;
      previous = next;
    }
  }
  return hash;
}

export function frameSignature(pixels: ImagePixels, width: number, height: number): FrameSignature | null {
  let sum = 0, squares = 0;
  const count = width * height;
  for (let index = 0; index < pixels.length; index += 4) {
    const luma = (pixels[index]! * 77 + pixels[index + 1]! * 150 + pixels[index + 2]! * 29) >> 8;
    sum += luma;
    squares += luma ** 2;
  }
  if (sum / count < 12 && squares / count - (sum / count) ** 2 < 44) return null;
  return [dHash(pixels, width, height, 0, 1, 32, 32), dHash(pixels, width, height, 0.7, 1, 32, 8),
    dHash(pixels, width, height, 0, 0.2, 32, 8)];
}

export function sameFrame(left: FrameSignature | null, right: FrameSignature | null) {
  if (!left || !right) return false;
  return left.every((hash, band) => {
    let distance = 0;
    const limit = band === 0 ? 12 : 10;
    for (let index = 0; index < hash.length; index++) {
      if (hash[index] !== right[band]![index] && ++distance > limit) return false;
    }
    return true;
  });
}

export function createFrameSelection(durationMs: number, { maxFrames = FRAME_SCAN.maxFrames, previous }: { maxFrames?: number; previous?: Partial<FrameSelection> | null } = {}) {
  const frames = (previous?.frames || []).map(frame => ({ ...frame }));
  const buckets = new Set(frames.map(frame => frameBucket(frame.atMs, durationMs, maxFrames)));
  let last: SelectedVideoFrame | null | undefined = frames.at(-1), candidates = previous?.candidates || 0;
  return {
    add(sample: ScanSample) {
      const { atMs } = sample, endMs = Math.min(durationMs, atMs + FRAME_SCAN.stepMs);
      if (sample.repeat && last?.endMs === atMs) { last.endMs = endMs; return; }
      last = null;
      if (!sample.dataUrl && !sample.changed) return;
      candidates++;
      const bucket = frameBucket(atMs, durationMs, maxFrames);
      if (!sample.dataUrl || buckets.has(bucket)) return;
      buckets.add(bucket);
      last = { id: 'f' + atMs, atMs, endMs, dataUrl: sample.dataUrl };
      frames.push(last);
    },
    snapshot: () => ({ frames, candidates }),
  };
}
