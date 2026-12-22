import type { Sample, SampleEntry } from 'mp4box';

type AvcEntry = SampleEntry & { avcC?: { write(output: DataStream): void }; sinf?: unknown };
type ByteRange = { start: number; end: number };
export type VideoStreamTrack = { urls: string[]; codec: string; init: ByteRange; index: ByteRange };
type Segment = ByteRange & { fromMs: number; toMs: number };
type FrameSample = { atMs: number; frameMs?: number; dataUrl?: string; blackFrame?: boolean; repeat?: boolean; changed?: boolean; width?: number; height?: number };
export type FrameScanBlock = { scannedMs: number; samples: FrameSample[] };
type SampleFrame = (frame: VideoFrame, atMs: number) => FrameSample;
export type VideoDecoderRequest = { media: VideoStreamTrack; durationMs: number; startMs: number; signal: AbortSignal; fetcher?: typeof fetch };
type StillResult =
  | { outcome: 'no-frame'; startMs: number }
  | { outcome: 'black-frame'; startMs: number; frameMs?: number }
  | { outcome: 'captured'; startMs: number; frameMs?: number; width?: number; height?: number; dataUrl: string };
type ScanResult = { scannedMs: number; status: 'complete' | 'limited' };

import { createFile, DataStream } from 'mp4box';
import { FRAME_SCAN, FRAME_TIME_TOLERANCE_MS, frameBucket } from '../sidepanel/features/video-notes/video-scan-protocol.ts';
import { frameSignature, sameFrame } from '../sidepanel/features/video-notes/frame-dedup.ts';
import { videoError } from '../sidepanel/features/video-notes/video-request.ts';
import { awaitWithAbort } from '../utils/abortable.ts';

const unsupported = () => videoError('VIDEO_DECODE_UNSUPPORTED', '无法解码这个 B 站视频流；加密流、不兼容的编码和分片格式不受支持。');
const inaccessible = () => videoError('VIDEO_MEDIA_INACCESSIBLE', 'B 站视频分片未能读取（可能受跨域、地区或访问限制），未生成完整笔记。');

async function fetchBytes(url: string, { start, end }: ByteRange, signal: AbortSignal, fetcher: typeof fetch): Promise<{ buffer: ArrayBuffer; total: number }> {
  const response = await fetcher(url, { headers: { Range: `bytes=${start}-${end}` }, signal,
    credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'strict-origin-when-cross-origin' });
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
  if (response.status !== 206 || Number(range?.[1]) !== start || Number(range?.[2]) !== end
    || !Number.isSafeInteger(Number(range?.[3])) || Number(range?.[3]) <= end || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw inaccessible();
  }
  const bytes = new Uint8Array(end - start + 1), reader = response.body.getReader();
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await awaitWithAbort(reader.read(), signal);
      if (done) break;
      if (offset + value.byteLength > bytes.length) throw inaccessible();
      bytes.set(value, offset); offset += value.byteLength;
    }
    if (offset !== bytes.length) throw inaccessible();
    return { buffer: bytes.buffer, total: Number(range![3]) };
  } finally { void reader.cancel().catch(() => {}); }
}

const parseBuffer = (file: ReturnType<typeof createFile>, buffer: ArrayBuffer, offset = 0) => file.appendBuffer(Object.assign(buffer, { fileStart: offset }), true);

export function readSegmentIndex(buffer: ArrayBuffer, track: Pick<VideoStreamTrack, 'index'>, total: number, durationMs: number): Segment[] {
  const file = createFile();
  parseBuffer(file, buffer);
  const index = file.getBox('sidx');
  if (!index?.timescale || !Array.isArray(index.references) || !index.references.length
    || index.start !== track.index.start || index.start + index.size !== track.index.end + 1
    || index.earliest_presentation_time < 0 || index.earliest_presentation_time * 1000 / index.timescale > 500) throw unsupported();
  let start = index.start + index.size + index.first_offset, time = 0;
  const segments = index.references.map(reference => {
    const end = start + reference.referenced_size - 1, fromMs = Math.round(time * 1000 / index.timescale);
    time += reference.subsegment_duration;
    const toMs = Math.min(durationMs, Math.round(time * 1000 / index.timescale));
    if (reference.reference_type || !Number.isSafeInteger(start) || start <= track.index.end || !Number.isSafeInteger(end)
      || end >= total || reference.referenced_size <= 0 || reference.referenced_size > FRAME_SCAN.maxSegmentBytes
      || toMs <= fromMs || toMs - fromMs > FRAME_SCAN.maxSegmentMs) throw unsupported();
    const segment = { start, end, fromMs, toMs };
    start = end + 1;
    return segment;
  });
  if (Math.abs(time * 1000 / index.timescale - durationMs) > 3000) throw unsupported();
  return segments;
}

export function readAvcSegment(init: ArrayBuffer, media: ArrayBuffer, codec: string): { config: VideoDecoderConfig; samples: Sample[]; timestamp(sample: Sample): number; readSample(index: number): Sample } {
  const file = createFile(true);
  parseBuffer(file, init.slice(0));
  const movieTimescale = file.moov?.mvhd?.timescale ?? 0;
  if (!Number.isFinite(movieTimescale) || movieTimescale <= 0 || file.getBox('pssh')) throw unsupported();
  const tracks = file.getInfo().videoTracks;
  if (tracks?.length !== 1 || tracks[0]!.codec.toLowerCase() !== codec.toLowerCase()) throw unsupported();
  const info = tracks[0]!, track = file.getTrackById(info.id), entries = track.mdia.minf.stbl.stsd.entries;
  if (entries.length !== 1 || entries[0]!.type !== 'avc1' || !(entries[0] as AvcEntry).avcC || (entries[0] as AvcEntry).sinf
    || Math.min(info.video!.width, info.video!.height) < 16 || Math.max(info.video!.width, info.video!.height) > 4096) throw unsupported();
  const edits = track.edts?.elst?.entries || [];
  if (edits.length > 2) throw unsupported();
  const playback = edits.at(-1);
  if (playback && (playback.media_time < 0 || playback.media_rate_integer !== 1 || playback.media_rate_fraction !== 0)) throw unsupported();
  const mediaOffset = playback?.media_time ?? 0;
  let emptyDelayUs = 0;
  if (edits.length === 2) {
    const empty = edits[0]!;
    // Empty edits use the movie clock. The playback offset uses the sample clock.
    emptyDelayUs = empty.segment_duration * 1e6 / movieTimescale;
    if (empty.media_time !== -1 || !Number.isFinite(emptyDelayUs) || emptyDelayUs < 0 || emptyDelayUs > 5_000_000) throw unsupported();
  }
  const timestamp = (sample: Sample): number => Math.round((sample.cts - mediaOffset) * 1e6 / sample.timescale + emptyDelayUs);
  const avcConfig = new DataStream();
  (entries[0] as AvcEntry).avcC!.write(avcConfig);
  const description = new Uint8Array(avcConfig.buffer, 8);
  parseBuffer(file, media, init.byteLength);
  if (file.getBox('pssh') || file.getBox('senc') || file.getBox('saiz') || file.getBox('saio')
    || file.moofs?.some(fragment => fragment.trafs.some(part => part.tfhd?.flags! & 1))) throw unsupported();
  const samples = file.getTrackSamplesInfo(info.id);
  if (!samples?.length || !samples[0]!.is_sync || samples.length > 4000) throw unsupported();
  return { config: { codec, codedWidth: info.video!.width, codedHeight: info.video!.height, description,
    hardwareAcceleration: 'no-preference' }, samples, timestamp, readSample: index => file.getTrackSample(info.id, index) };
}

async function decodeSegment(init: ArrayBuffer, buffer: ArrayBuffer, media: VideoStreamTrack, segment: Segment, { signal, cursor, sampleFrame, still = false }: { signal: AbortSignal; cursor: number; sampleFrame: SampleFrame; still?: boolean }): Promise<FrameSample[]> {
  const { config, samples, timestamp, readSample } = readAvcSegment(init, buffer, media.codec);
  if (typeof VideoDecoder !== 'function' || typeof EncodedVideoChunk !== 'function') throw unsupported();
  const support = await awaitWithAbort(VideoDecoder.isConfigSupported(config), signal);
  signal.throwIfAborted();
  if (!support.supported) throw unsupported();
  let next = still ? cursor : Math.ceil(Math.max(cursor, segment.fromMs) / FRAME_SCAN.stepMs) * FRAME_SCAN.stepMs;
  const output: FrameSample[] = [];
  let failure: ReturnType<typeof unsupported> | undefined, previous: VideoFrame | null = null, notifyQueue: (() => void) | null | undefined;
  const collect = (frame: VideoFrame, until: number) => {
    const frameMs = frame.timestamp / 1000;
    while (next < segment.toMs && next < until) {
      output.push(Math.abs(frameMs - next) <= FRAME_TIME_TOLERANCE_MS ? sampleFrame(frame, next) : { atMs: next });
      next = still ? segment.toMs : next + FRAME_SCAN.stepMs;
    }
  };
  const decoder = new VideoDecoder({
    output(frame) {
      if (signal.aborted || failure) { frame.close(); return; }
      try {
        if (previous) collect(previous, frame.timestamp / 1000);
      } catch { failure = unsupported(); }
      finally { previous?.close(); previous = frame; }
    },
    error() { failure = unsupported(); notifyQueue?.(); },
  });
  try {
    decoder.configure(config);
    for (const [index, sample] of samples.entries()) {
      signal.throwIfAborted();
      if (failure) throw failure;
      while (decoder.decodeQueueSize >= 16) {
        const dequeued = new Promise<void>(resolve => { notifyQueue = resolve; });
        decoder.addEventListener('dequeue', notifyQueue!, { once: true });
        try { await awaitWithAbort(dequeued, signal); }
        finally { decoder.removeEventListener('dequeue', notifyQueue!); notifyQueue = null; }
        if (failure) throw failure;
      }
      const decoded = readSample(index);
      if (!decoded?.data || !Number.isSafeInteger(timestamp(sample)) || !sample.timescale) throw unsupported();
      decoder.decode(new EncodedVideoChunk({ type: sample.is_sync ? 'key' : 'delta', timestamp: timestamp(sample),
        duration: Math.round(sample.duration * 1e6 / sample.timescale), data: decoded.data as Uint8Array<ArrayBuffer> }));
    }
    await awaitWithAbort(decoder.flush(), signal);
    signal.throwIfAborted();
    if (failure || !previous) throw unsupported();
    collect(previous as VideoFrame, ((previous as VideoFrame).timestamp + ((previous as VideoFrame).duration ?? 0)) / 1000 + 2);
    while (!still && next < segment.toMs) { output.push({ atMs: next }); next += FRAME_SCAN.stepMs; }
    return output;
  } finally { (previous as VideoFrame | null)?.close(); if (decoder.state !== 'closed') decoder.close(); }
}

export function createFrameSampler(durationMs: number, { still = false } = {}): SampleFrame {
  const canvas = document.createElement('canvas'), hashCanvas = document.createElement('canvas');
  hashCanvas.width = 132; hashCanvas.height = 96;
  const pixels = hashCanvas.getContext('2d', { willReadFrequently: true });
  const picture = canvas.getContext('2d', { alpha: false });
  if (!pixels || !picture) throw unsupported();
  let signature: ReturnType<typeof frameSignature> = null, keptBucket = -1;
  return (frame: VideoFrame, atMs: number) => {
    pixels.drawImage(frame, 0, 0, hashCanvas.width, hashCanvas.height);
    const current = frameSignature(pixels.getImageData(0, 0, hashCanvas.width, hashCanvas.height).data, hashCanvas.width, hashCanvas.height);
    if (!current) {
      signature = null;
      return still ? { atMs, frameMs: Math.max(0, Math.round(frame.timestamp / 1000)), blackFrame: true } : { atMs };
    }
    const bucket = frameBucket(atMs, durationMs);
    if (!still) {
      if (sameFrame(signature, current)) return { atMs, repeat: true };
      signature = current;
      if (bucket === keptBucket) return { atMs, changed: true };
    }
    const scale = Math.min(1, FRAME_SCAN.maxEdge / Math.max(frame.displayWidth, frame.displayHeight));
    canvas.width = Math.max(1, Math.round(frame.displayWidth * scale));
    canvas.height = Math.max(1, Math.round(frame.displayHeight * scale));
    picture.drawImage(frame, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.72, 0.55, 0.38]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length > FRAME_SCAN.maxImageChars) continue;
      if (still) return { atMs, dataUrl, frameMs: Math.max(0, Math.round(frame.timestamp / 1000)), width: canvas.width, height: canvas.height };
      keptBucket = bucket;
      return { atMs, dataUrl };
    }
    return { atMs, changed: true };
  };
}

async function openVideoStream(media: VideoStreamTrack, durationMs: number, signal: AbortSignal, fetcher: typeof fetch) {
  let source: string | undefined, init: ArrayBuffer, index: Awaited<ReturnType<typeof fetchBytes>>;
  for (const url of media.urls) {
    signal.throwIfAborted();
    try {
      const initial = await fetchBytes(url, media.init, signal, fetcher);
      const segmentIndex = await fetchBytes(url, media.index, signal, fetcher);
      if (initial.total !== segmentIndex.total) throw inaccessible();
      init = initial.buffer; index = segmentIndex; source = url;
      break;
    }
    catch { signal.throwIfAborted(); }
  }
  if (!source) throw inaccessible();
  const header = new Uint8Array(init!.byteLength + index!.buffer.byteLength);
  header.set(new Uint8Array(init!)); header.set(new Uint8Array(index!.buffer), init!.byteLength);
  return { source, init: init!, total: index!.total, headerBytes: header.byteLength,
    segments: readSegmentIndex(header.buffer, media, index!.total, durationMs) };
}

async function readVideoSegment(source: string, segment: ByteRange, total: number, signal: AbortSignal, fetcher: typeof fetch): Promise<ArrayBuffer> {
  try {
    const response = await fetchBytes(source, segment, signal, fetcher);
    if (response.total !== total) throw inaccessible();
    return response.buffer;
  } catch { signal.throwIfAborted(); throw inaccessible(); }
}

export async function captureVideoStreamFrame({ media, durationMs, startMs, signal, fetcher = fetch }: VideoDecoderRequest): Promise<StillResult> {
  const { source, init, total, segments } = await openVideoStream(media, durationMs, signal, fetcher);
  signal.throwIfAborted();
  const segment = segments.find(item => startMs >= item.fromMs && startMs < item.toMs);
  if (!segment) return { outcome: 'no-frame', startMs };
  const buffer = await readVideoSegment(source, segment, total, signal, fetcher);
  const sampleFrame = createFrameSampler(durationMs, { still: true });
  const [sample] = await decodeSegment(init, buffer, media, segment, { signal, cursor: startMs, sampleFrame, still: true });
  if (sample?.blackFrame) return { outcome: 'black-frame', startMs, frameMs: sample.frameMs };
  if (!sample?.dataUrl) return { outcome: 'no-frame', startMs };
  const { frameMs, width, height, dataUrl } = sample;
  return { outcome: 'captured', startMs, frameMs, width, height, dataUrl };
}

export async function scanVideoFrames({ media, durationMs, startMs, signal, onBlock, fetcher = fetch }: VideoDecoderRequest & { onBlock(block: FrameScanBlock): void | PromiseLike<void> }): Promise<ScanResult> {
  const { source, init, total, segments, headerBytes } = await openVideoStream(media, durationMs, signal, fetcher);
  const sampleFrame = createFrameSampler(durationMs);
  let downloaded = headerBytes, scannedMs = startMs;
  for (const segment of segments) {
    if (segment.toMs <= startMs) continue;
    signal.throwIfAborted();
    if (downloaded + segment.end - segment.start + 1 > FRAME_SCAN.maxDownloadBytes) return { scannedMs, status: 'limited' };
    const buffer = await readVideoSegment(source, segment, total, signal, fetcher);
    downloaded += buffer.byteLength;
    const samples = await decodeSegment(init, buffer, media, segment, { signal, cursor: startMs, sampleFrame });
    signal.throwIfAborted();
    await onBlock({ scannedMs: segment.toMs, samples });
    scannedMs = segment.toMs;
  }
  return { scannedMs, status: 'complete' };
}
