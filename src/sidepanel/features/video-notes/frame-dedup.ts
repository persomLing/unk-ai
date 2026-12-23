import type { ScanSample } from './video-scan-protocol.ts';

type ImagePixels = Uint8Array | Uint8ClampedArray | readonly number[];
type FrameSignature = { hashes: Uint8Array[]; tiles: Uint8Array };
export type SelectedVideoFrame = { id: string; atMs: number; endMs: number; dataUrl: string };
export type FrameSelection = { frames: SelectedVideoFrame[]; candidates: number };
type RetainedFrame = SelectedVideoFrame & { score: number; bucket: number };

import { FRAME_SCAN, frameBucket } from './video-scan-protocol.ts';

const BAND_LIMITS = [12, 8, 8, 10] as const;
const TILE_COLS = 16;
const TILE_ROWS = 12;
const TILE_DIFF_THRESHOLD = 14;
const TILE_STRONG_COUNT = 3;
const TILE_PEAK_THRESHOLD = 26;

function buildIntegral(pixels: ImagePixels, width: number, height: number) {
  const stride = width + 1;
  const integral = new Uint32Array(stride * (height + 1));
  let sum = 0, squares = 0;
  for (let row = 0; row < height; row++) {
    let rowSum = 0;
    const prevRow = row * stride, currRow = prevRow + stride;
    for (let col = 0; col < width; col++) {
      const offset = (row * width + col) * 4;
      const luma = (pixels[offset]! * 77 + pixels[offset + 1]! * 150 + pixels[offset + 2]! * 29) >> 8;
      sum += luma;
      squares += luma * luma;
      rowSum += luma;
      integral[currRow + col + 1] = integral[prevRow + col + 1]! + rowSum;
    }
  }
  return { integral, stride, sum, squares };
}

function boxMean(integral: Uint32Array, stride: number, width: number, height: number, x0: number, y0: number, x1: number, y1: number) {
  const left = Math.max(0, Math.min(width - 1, x0));
  const right = Math.max(left + 1, Math.min(width, x1));
  const top = Math.max(0, Math.min(height - 1, y0));
  const bottom = Math.max(top + 1, Math.min(height, y1));
  const total = integral[bottom * stride + right]! - integral[top * stride + right]!
    - integral[bottom * stride + left]! + integral[top * stride + left]!;
  return total / ((right - left) * (bottom - top));
}

function dHash(integral: Uint32Array, stride: number, width: number, height: number, top: number, bottom: number, columns: number, rows: number) {
  const hash = new Uint8Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    const y0 = Math.floor((top + (bottom - top) * row / rows) * height);
    const y1 = Math.floor((top + (bottom - top) * (row + 1) / rows) * height);
    let previous = boxMean(integral, stride, width, height, 0, y0, Math.floor(width / (columns + 1)), y1);
    for (let col = 0; col < columns; col++) {
      const x0 = Math.floor((col + 1) * width / (columns + 1));
      const x1 = Math.floor((col + 2) * width / (columns + 1));
      const next = boxMean(integral, stride, width, height, x0, y0, x1, y1);
      hash[row * columns + col] = previous > next ? 1 : 0;
      previous = next;
    }
  }
  return hash;
}

function tileMeans(integral: Uint32Array, stride: number, width: number, height: number) {
  const tiles = new Uint8Array(TILE_COLS * TILE_ROWS);
  for (let row = 0; row < TILE_ROWS; row++) {
    const y0 = Math.floor(row * height / TILE_ROWS);
    const y1 = Math.floor((row + 1) * height / TILE_ROWS);
    for (let col = 0; col < TILE_COLS; col++) {
      const x0 = Math.floor(col * width / TILE_COLS);
      const x1 = Math.floor((col + 1) * width / TILE_COLS);
      tiles[row * TILE_COLS + col] = Math.round(boxMean(integral, stride, width, height, x0, y0, x1, y1));
    }
  }
  return tiles;
}

export function frameSignature(pixels: ImagePixels, width: number, height: number): FrameSignature | null {
  if (width <= 0 || height <= 0) return null;
  const { integral, stride, sum, squares } = buildIntegral(pixels, width, height);
  const count = width * height;
  if (sum / count < 12 && squares / count - (sum / count) ** 2 < 44) return null;
  return {
    hashes: [
      dHash(integral, stride, width, height, 0, 1, 32, 32),
      dHash(integral, stride, width, height, 0.7, 1, 32, 8),
      dHash(integral, stride, width, height, 0, 0.2, 32, 8),
      dHash(integral, stride, width, height, 0.2, 0.7, 32, 16),
    ],
    tiles: tileMeans(integral, stride, width, height),
  };
}

export function frameChangeScore(left: FrameSignature | null, right: FrameSignature | null): number {
  if (!left || !right) return 1000;
  let triggered = false, hashScore = 0;
  for (let band = 0; band < left.hashes.length; band++) {
    const a = left.hashes[band]!, b = right.hashes[band]!;
    let distance = 0;
    for (let index = 0; index < a.length; index++) {
      if (a[index] !== b[index]) distance++;
    }
    if (distance > BAND_LIMITS[band]!) triggered = true;
    hashScore += Math.round(distance * 1000 / a.length);
  }
  let strongTiles = 0, peakDiff = 0, tileDiffSum = 0;
  for (let index = 0; index < left.tiles.length; index++) {
    const diff = Math.abs(left.tiles[index]! - right.tiles[index]!);
    if (diff >= TILE_DIFF_THRESHOLD) strongTiles++;
    if (diff > peakDiff) peakDiff = diff;
    if (diff > 8) tileDiffSum += diff - 8;
  }
  if (!triggered && strongTiles < TILE_STRONG_COUNT && peakDiff < TILE_PEAK_THRESHOLD) return 0;
  return Math.max(1, Math.min(10000, hashScore + Math.round(tileDiffSum / 2) + peakDiff * 4));
}

export function sameFrame(left: FrameSignature | null, right: FrameSignature | null) {
  if (!left || !right) return false;
  return frameChangeScore(left, right) === 0;
}

function evictIndex(frames: readonly RetainedFrame[]) {
  const counts = new Map<number, number>();
  const firstInBucket = new Map<number, number>();
  let maxCount = 0;
  for (let index = 0; index < frames.length; index++) {
    const bucket = frames[index]!.bucket;
    const count = (counts.get(bucket) || 0) + 1;
    counts.set(bucket, count);
    if (count > maxCount) maxCount = count;
    if (!firstInBucket.has(bucket)) firstInBucket.set(bucket, index);
  }
  let victim = -1;
  for (let index = 0; index < frames.length; index++) {
    const frame = frames[index]!;
    if (counts.get(frame.bucket) !== maxCount) continue;
    if (victim === -1) { victim = index; continue; }
    const best = frames[victim]!;
    const frameSettled = frame.endMs - frame.atMs > FRAME_SCAN.stepMs ? 1 : 0;
    const bestSettled = best.endMs - best.atMs > FRAME_SCAN.stepMs ? 1 : 0;
    if (frameSettled !== bestSettled) { if (frameSettled < bestSettled) victim = index; continue; }
    if (frame.score !== best.score) { if (frame.score < best.score) victim = index; continue; }
    const frameFirst = firstInBucket.get(frame.bucket) === index ? 1 : 0;
    const bestFirst = firstInBucket.get(best.bucket) === victim ? 1 : 0;
    if (frameFirst !== bestFirst) { if (frameFirst < bestFirst) victim = index; }
  }
  return victim;
}

export function createFrameSelection(durationMs: number, { maxFrames = FRAME_SCAN.maxFrames, previous }: { maxFrames?: number; previous?: Partial<FrameSelection> | null } = {}) {
  const frames: RetainedFrame[] = (previous?.frames || []).map(frame => ({
    ...frame, score: 1, bucket: frameBucket(frame.atMs, durationMs, maxFrames),
  }));
  let last: RetainedFrame | null | undefined = frames.at(-1), candidates = previous?.candidates || 0;
  return {
    add(sample: ScanSample) {
      const { atMs } = sample, endMs = Math.min(durationMs, atMs + FRAME_SCAN.stepMs);
      if (sample.repeat && last?.endMs === atMs) { last.endMs = endMs; return; }
      last = null;
      if (!sample.dataUrl && !sample.changed) return;
      candidates++;
      if (!sample.dataUrl) return;
      const bucket = frameBucket(atMs, durationMs, maxFrames);
      const score = Number.isSafeInteger(sample.score) && sample.score! > 0 ? sample.score! : 1;
      const entry: RetainedFrame = { id: 'f' + atMs, atMs, endMs, dataUrl: sample.dataUrl, score, bucket };
      frames.push(entry);
      last = entry;
      if (frames.length > maxFrames) {
        const victim = evictIndex(frames);
        if (victim >= 0) {
          if (frames[victim] === last) last = null;
          frames.splice(victim, 1);
        }
      }
    },
    snapshot: () => ({
      frames: frames.map(({ id, atMs, endMs, dataUrl }) => ({ id, atMs, endMs, dataUrl })),
      candidates,
    }),
  };
}
