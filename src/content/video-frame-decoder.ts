import type { Sample, SampleEntry } from 'mp4box';

type AvcEntry = SampleEntry & { avcC?: { write(output: DataStream): void }; sinf?: unknown };
type ByteRange = { start: number; end: number };
export type VideoStreamTrack = { urls: string[]; codec: string; init: ByteRange; index: ByteRange };
type Segment = ByteRange & { fromMs: number; toMs: number };
type FrameSample = { atMs: number; frameMs?: number; dataUrl?: string; blackFrame?: boolean; repeat?: boolean; changed?: boolean; score?: number; width?: number; height?: number };
export type FrameScanBlock = { scannedMs: number; samples: FrameSample[] };
type SampleFrame = ((frame: VideoFrame, atMs: number) => FrameSample | Promise<FrameSample>) & {
  peek(frame: VideoFrame): boolean;
};
type PersistentDecoder = {
  decoder: VideoDecoder | null;
  configKey: string;
  onOutput: ((frame: VideoFrame) => void) | null;
  onError: (() => void) | null;
  close(): void;
};
export type VideoDecoderRequest = { media: VideoStreamTrack; durationMs: number; startMs: number; signal: AbortSignal; fetcher?: typeof fetch };
type StillResult =
  | { outcome: 'no-frame'; startMs: number }
  | { outcome: 'black-frame'; startMs: number; frameMs?: number }
  | { outcome: 'captured'; startMs: number; frameMs?: number; width?: number; height?: number; dataUrl: string };
type ScanResult = { scannedMs: number; status: 'complete' | 'limited' };

import { createFile, DataStream } from 'mp4box';
import { FRAME_SCAN, FRAME_TIME_TOLERANCE_MS } from '../sidepanel/features/video-notes/video-scan-protocol.ts';
import { frameChangeScore, frameSignature } from '../sidepanel/features/video-notes/frame-dedup.ts';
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

function createPersistentDecoder(): PersistentDecoder {
  const host: PersistentDecoder = {
    decoder: null,
    configKey: '',
    onOutput: null,
    onError: null,
    close() {
      host.onOutput = null;
      host.onError = null;
      if (host.decoder && host.decoder.state !== 'closed') host.decoder.close();
      host.decoder = null;
      host.configKey = '';
    },
  };
  return host;
}

function decoderConfigKey(config: VideoDecoderConfig) {
  return `${config.codec}:${config.codedWidth}x${config.codedHeight}`;
}

/** Find safe sample bounds [startIdx, endIdx) for a segment so still captures
 * skip leading GOPs and scans skip trailing GOPs past the last target time. */
export function selectSampleRange(
  samples: readonly Sample[],
  timestamp: (sample: Sample) => number,
  firstTargetMs: number,
  lastTargetMs: number,
  { skipLeading = false } = {},
): { startIndex: number; endIndex: number } {
  const count = samples.length;
  if (!count) return { startIndex: 0, endIndex: 0 };
  const times = new Float64Array(count);
  const prefixMax = new Float64Array(count);
  let runningMax = -Infinity;
  let startIndex = 0;
  for (let index = 0; index < count; index++) {
    const sample = samples[index]!;
    const ms = timestamp(sample) / 1000;
    times[index] = ms;
    if (skipLeading && index > 0 && sample.is_sync && runningMax < firstTargetMs - FRAME_TIME_TOLERANCE_MS) {
      startIndex = index;
    }
    if (ms > runningMax) runningMax = ms;
    prefixMax[index] = runningMax;
  }
  let endIndex = count;
  let suffixMinMs = Infinity;
  for (let index = count - 1; index > startIndex; index--) {
    const ms = times[index]!;
    if (ms < suffixMinMs) suffixMinMs = ms;
    if (samples[index]!.is_sync && suffixMinMs > lastTargetMs + FRAME_TIME_TOLERANCE_MS
      && prefixMax[index - 1]! >= lastTargetMs + FRAME_TIME_TOLERANCE_MS) {
      endIndex = index;
    }
  }
  return { startIndex, endIndex };
}

async function decodeSegment(init: ArrayBuffer, buffer: ArrayBuffer, media: VideoStreamTrack, segment: Segment, { signal, cursor, sampleFrame, still = false, persistent }: { signal: AbortSignal; cursor: number; sampleFrame: SampleFrame; still?: boolean; persistent?: PersistentDecoder }): Promise<FrameSample[]> {
  const { config, samples, timestamp, readSample } = readAvcSegment(init, buffer, media.codec);
  if (typeof VideoDecoder !== 'function' || typeof EncodedVideoChunk !== 'function') throw unsupported();
  let next = still ? cursor : Math.ceil(Math.max(cursor, segment.fromMs) / FRAME_SCAN.stepMs) * FRAME_SCAN.stepMs;
  if (!still && next >= segment.toMs) return [];
  const lastTargetMs = still ? cursor : Math.floor((segment.toMs - 1) / FRAME_SCAN.stepMs) * FRAME_SCAN.stepMs;
  const { startIndex, endIndex } = selectSampleRange(samples, timestamp, next, lastTargetMs, { skipLeading: still });
  const pending: Array<FrameSample | Promise<FrameSample>> = [];
  let failure: ReturnType<typeof unsupported> | undefined, previous: VideoFrame | null = null, notifyQueue: (() => void) | null | undefined;
  const collect = (frame: VideoFrame, until: number) => {
    const frameMs = frame.timestamp / 1000;
    while (next < segment.toMs && next < until) {
      pending.push(Math.abs(frameMs - next) <= FRAME_TIME_TOLERANCE_MS ? sampleFrame(frame, next) : { atMs: next });
      next = still ? segment.toMs : next + FRAME_SCAN.stepMs;
    }
  };
  const onOutput = (frame: VideoFrame) => {
    if (signal.aborted || failure) { frame.close(); return; }
    try {
      if (previous) collect(previous, frame.timestamp / 1000);
    } catch { failure = unsupported(); }
    finally { previous?.close(); previous = frame; }
  };
  const onError = () => { failure = unsupported(); notifyQueue?.(); };
  const key = decoderConfigKey(config);
  let decoder: VideoDecoder;
  if (persistent) {
    persistent.onOutput = onOutput;
    persistent.onError = onError;
    if (!persistent.decoder || persistent.decoder.state === 'closed' || persistent.configKey !== key) {
      const support = await awaitWithAbort(VideoDecoder.isConfigSupported(config), signal);
      signal.throwIfAborted();
      if (!support.supported) throw unsupported();
      if (persistent.decoder && persistent.decoder.state !== 'closed') persistent.decoder.close();
      persistent.decoder = new VideoDecoder({
        output(frame) { if (persistent.onOutput) persistent.onOutput(frame); else frame.close(); },
        error() { persistent.onError?.(); },
      });
      persistent.decoder.configure(config);
      persistent.configKey = key;
    } else if (persistent.decoder.state === 'unconfigured') {
      persistent.decoder.configure(config);
    }
    decoder = persistent.decoder;
  } else {
    const support = await awaitWithAbort(VideoDecoder.isConfigSupported(config), signal);
    signal.throwIfAborted();
    if (!support.supported) throw unsupported();
    decoder = new VideoDecoder({ output: onOutput, error: onError });
    decoder.configure(config);
  }
  try {
    for (let index = startIndex; index < endIndex; index++) {
      const sample = samples[index]!;
      signal.throwIfAborted();
      if (failure) throw failure;
      if (still && next >= segment.toMs) break;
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
    if (!still || next < segment.toMs) {
      await awaitWithAbort(decoder.flush(), signal);
      signal.throwIfAborted();
    }
    if (failure) throw failure;
    if (!previous && !pending.length) throw unsupported();
    if (previous) collect(previous as VideoFrame, ((previous as VideoFrame).timestamp + ((previous as VideoFrame).duration ?? 0)) / 1000 + 2);
    while (!still && next < segment.toMs) { pending.push({ atMs: next }); next += FRAME_SCAN.stepMs; }
    return await awaitWithAbort(Promise.all(pending), signal);
  } finally {
    (previous as VideoFrame | null)?.close();
    if (persistent) {
      persistent.onOutput = null;
      persistent.onError = null;
      if (failure && persistent.decoder && persistent.decoder.state !== 'closed') {
        persistent.decoder.close();
        persistent.decoder = null;
      }
    } else if (decoder.state !== 'closed') {
      decoder.close();
    }
  }
}

const ENCODE_STEPS: readonly { maxEdge: number; qualities: readonly number[] }[] = [
  { maxEdge: FRAME_SCAN.maxEdge, qualities: [0.72, 0.55, 0.42] },
  { maxEdge: 960, qualities: [0.65, 0.48] },
  { maxEdge: 720, qualities: [0.55, 0.40] },
];

const DATA_URL_HEADER_CHARS = 'data:image/jpeg;base64,'.length;

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(unsupported());
    reader.readAsDataURL(blob);
  });
}

async function encodeOffscreenFrame(
  source: OffscreenCanvas,
  { atMs, still, frameMs, score }: { atMs: number; still: boolean; frameMs: number; score: number },
): Promise<FrameSample> {
  let current = source;
  const maxDim = Math.max(source.width, source.height);
  let lastEdge = Infinity;
  for (const step of ENCODE_STEPS) {
    const targetEdge = Math.min(maxDim, step.maxEdge);
    if (targetEdge >= lastEdge) continue;
    lastEdge = targetEdge;
    if (targetEdge < Math.max(current.width, current.height)) {
      const scale = targetEdge / Math.max(source.width, source.height);
      const resized = new OffscreenCanvas(Math.max(1, Math.round(source.width * scale)), Math.max(1, Math.round(source.height * scale)));
      const ctx = resized.getContext('2d', { alpha: false });
      if (!ctx) throw unsupported();
      ctx.drawImage(source, 0, 0, resized.width, resized.height);
      current = resized;
    }
    for (const quality of step.qualities) {
      const blob = await current.convertToBlob({ type: 'image/jpeg', quality });
      if (Math.ceil(blob.size / 3) * 4 + DATA_URL_HEADER_CHARS > FRAME_SCAN.maxImageChars) continue;
      const dataUrl = await blobToDataUrl(blob);
      if (dataUrl.length > FRAME_SCAN.maxImageChars) continue;
      if (still) return { atMs, dataUrl, frameMs, width: current.width, height: current.height };
      return { atMs, dataUrl, score };
    }
  }
  return { atMs, changed: true };
}

export function createFrameSampler(_durationMs: number, { still = false } = {}): SampleFrame {
  const useOffscreen = typeof OffscreenCanvas === 'function' && typeof FileReader === 'function';
  const hashCanvas = useOffscreen ? new OffscreenCanvas(132, 96) : document.createElement('canvas');
  hashCanvas.width = 132; hashCanvas.height = 96;
  const pixels = hashCanvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  const domCanvas = useOffscreen ? null : document.createElement('canvas');
  const domPicture = domCanvas ? domCanvas.getContext('2d', { alpha: false }) : null;
  if (!pixels || (!useOffscreen && !domPicture)) throw unsupported();
  let signature: ReturnType<typeof frameSignature> = null;
  const readSignature = (frame: VideoFrame) => {
    pixels.drawImage(frame, 0, 0, hashCanvas.width, hashCanvas.height);
    return frameSignature(pixels.getImageData(0, 0, hashCanvas.width, hashCanvas.height).data, hashCanvas.width, hashCanvas.height);
  };
  const sampler = ((frame: VideoFrame, atMs: number): FrameSample | Promise<FrameSample> => {
    const current = readSignature(frame);
    const frameMs = Math.max(0, Math.round(frame.timestamp / 1000));
    if (!current) {
      signature = null;
      return still ? { atMs, frameMs, blackFrame: true } : { atMs };
    }
    let score = 1000;
    if (!still) {
      score = signature ? frameChangeScore(signature, current) : 1000;
      if (signature && score === 0) return { atMs, repeat: true };
      signature = current;
    }
    const maxDim = Math.max(frame.displayWidth, frame.displayHeight);
    if (useOffscreen) {
      const initialEdge = Math.min(maxDim, FRAME_SCAN.maxEdge);
      const scale = initialEdge / maxDim;
      const snapshot = new OffscreenCanvas(Math.max(1, Math.round(frame.displayWidth * scale)), Math.max(1, Math.round(frame.displayHeight * scale)));
      const ctx = snapshot.getContext('2d', { alpha: false });
      if (!ctx) throw unsupported();
      ctx.drawImage(frame, 0, 0, snapshot.width, snapshot.height);
      return encodeOffscreenFrame(snapshot, { atMs, still, frameMs, score });
    }
    let lastEdge = Infinity;
    for (const step of ENCODE_STEPS) {
      const targetEdge = Math.min(maxDim, step.maxEdge);
      if (targetEdge >= lastEdge) continue;
      lastEdge = targetEdge;
      const scale = targetEdge / maxDim;
      domCanvas!.width = Math.max(1, Math.round(frame.displayWidth * scale));
      domCanvas!.height = Math.max(1, Math.round(frame.displayHeight * scale));
      domPicture!.drawImage(frame, 0, 0, domCanvas!.width, domCanvas!.height);
      for (const quality of step.qualities) {
        const dataUrl = domCanvas!.toDataURL('image/jpeg', quality);
        if (dataUrl.length > FRAME_SCAN.maxImageChars) continue;
        if (still) return { atMs, dataUrl, frameMs, width: domCanvas!.width, height: domCanvas!.height };
        return { atMs, dataUrl, score };
      }
    }
    return { atMs, changed: true };
  }) as SampleFrame;
  sampler.peek = (frame: VideoFrame) => {
    if (!signature) return false;
    const current = readSignature(frame);
    return Boolean(current && frameChangeScore(signature, current) === 0);
  };
  return sampler;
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
  const persistent = createPersistentDecoder();
  const todo = segments.filter(segment => segment.toMs > startMs);
  let downloaded = headerBytes, scannedMs = startMs;
  let prefetched: { index: number; promise: Promise<ArrayBuffer> } | null = null;
  const startFetch = (index: number) => {
    const segment = todo[index];
    if (!segment) return null;
    if (downloaded + segment.end - segment.start + 1 > FRAME_SCAN.maxDownloadBytes) return null;
    const promise = readVideoSegment(source, segment, total, signal, fetcher);
    void promise.catch(() => {});
    return { index, promise };
  };
  try {
    for (let index = 0; index < todo.length; index++) {
      const segment = todo[index]!;
      signal.throwIfAborted();
      if (downloaded + segment.end - segment.start + 1 > FRAME_SCAN.maxDownloadBytes) return { scannedMs, status: 'limited' };
      const current = prefetched?.index === index ? prefetched.promise : readVideoSegment(source, segment, total, signal, fetcher);
      prefetched = null;
      const buffer = await current;
      downloaded += buffer.byteLength;
      prefetched = startFetch(index + 1);
      const samples = await decodeSegment(init, buffer, media, segment, { signal, cursor: startMs, sampleFrame, persistent });
      signal.throwIfAborted();
      await onBlock({ scannedMs: segment.toMs, samples });
      scannedMs = segment.toMs;
    }
    return { scannedMs, status: 'complete' };
  } finally {
    persistent.close();
    void prefetched?.promise.catch(() => {});
  }
}
