import type { Conversation, ImageAttachment } from '../types/domain.ts';
import type { ConversationDirectoryHandle, IterableDirectoryHandle } from './local-directory.ts';

interface ImagePath { filename: string; hash: string; mime: string }
interface DirectoryOptions { directoryHandle?: ConversationDirectoryHandle | null }
interface ImageRoots {
  pendingWrites?: readonly { conversation: Conversation }[];
  trashedDeletions?: readonly { state: string; conversation?: Conversation | null }[];
  temporaryConversation?: Conversation | null;
}
interface ImageSweepOptions extends DirectoryOptions {
  getLiveRoots?: () => ImageRoots | Promise<ImageRoots>;
  signal?: AbortSignal;
}
interface ImageSweepReport { deleted: number; failed: number; skipped: boolean; reason?: string }
interface ImageSweepCandidates { imagesDir: FileSystemDirectoryHandle; unreferenced: string[] }
type ImageScan = (ImageSweepReport & { imagesDir?: undefined }) | ImageSweepCandidates;

import { awaitWithAbort, awaitWithTimeout } from './abortable.ts';
import { stripAutoVisualFromConversation } from './attachments.ts';
import { decodeImageBase64, encodeImageBase64 } from './image-base64.ts';

export const IMAGE_STORAGE_VERSION = 1;
const IMAGE_WAIT_MS = 15000;
const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const MIME_TYPES = Object.fromEntries(Object.entries(EXTENSIONS).map(([mime, extension]) => [extension, mime]));
const IMAGE_PATH = /^images\/([a-f0-9]{64})\.(png|jpg|webp|gif)$/;
const IMAGE_FILENAME = /^([a-f0-9]{64})\.(png|jpg|webp|gif)$/;
const IMAGE_LOCK = 'unk-ai-conversation-images';
const imageWriters = new Set<Promise<unknown>>();
let pendingSweep: Promise<unknown> = Promise.resolve();

// Hold a shared lease through the conversation JSON close, not just the
// image write. The exclusive sweep sees either the old or the new references.
export function withConversationImageLock<T>(operation: () => T | PromiseLike<T>, { sweep = false, signal }: { sweep?: boolean; signal?: AbortSignal } = {}): Promise<T> {
  const locks = globalThis.navigator?.locks;
  const run = () => { signal?.throwIfAborted(); return operation(); };
  if (locks?.request) {
    return locks.request(IMAGE_LOCK, { mode: sweep ? 'exclusive' : 'shared', ...(signal ? { signal } : {}) }, run) as Promise<T>;
  }
  if (sweep) {
    const task = awaitWithAbort(Promise.allSettled([pendingSweep, ...imageWriters]), signal).then(run);
    pendingSweep = task;
    return task;
  }
  const task = pendingSweep.catch(() => {}).then(run);
  imageWriters.add(task);
  const remove = () => imageWriters.delete(task);
  task.then(remove, remove);
  return task;
}

function imageAttachments(conversation: Partial<Pick<Conversation, 'messages'>>): ImageAttachment[] {
  return (conversation.messages || []).flatMap(message => Array.isArray(message?.attachments)
    ? message.attachments.filter((attachment): attachment is ImageAttachment => attachment?.type === 'image') : []);
}

function imageWait<T>(promise: PromiseLike<T>): Promise<T> {
  return awaitWithTimeout(promise, { timeoutMs: IMAGE_WAIT_MS, message: '读取或保存本地图片超时，请检查原数据文件夹。' });
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, '0')).join('');
}

function hasValidHeader(mime: string, bytes: Uint8Array): boolean {
  if (mime === 'image/png') {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (mime === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === 'image/gif') {
    return bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46
      && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61;
  }
  return bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
}

export function decodeImage(dataUrl: string, { verifyHeader = false } = {}) {
  const matched = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([a-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
  if (!matched) throw new Error('图片数据格式无效。');
  const encoded = matched[2]!.replace(/\s/g, '');
  if (!encoded) throw new Error('本地图片为空。');
  if (!/^[a-z0-9+/]+={0,2}$/i.test(encoded) || encoded.length % 4 === 1
    || (encoded.endsWith('=') && encoded.length % 4 !== 0)) throw new Error('图片 Base64 数据已损坏。');
  let bytes: Uint8Array<ArrayBuffer>;
  try { bytes = decodeImageBase64(encoded); } catch { throw new Error('图片 Base64 数据已损坏。'); }
  if (!bytes.byteLength) throw new Error('本地图片为空。');
  const mime = matched[1]!.toLowerCase().replace('image/jpg', 'image/jpeg');
  if (verifyHeader && !hasValidHeader(mime, bytes)) throw new Error('图片内容与格式声明不匹配。');
  return { mime, bytes };
}

function encodeImage(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${encodeImageBase64(bytes)}`;
}

function parsedPath(attachment: ImageAttachment): ImagePath {
  if (attachment.imageStorageVersion !== IMAGE_STORAGE_VERSION) throw new Error('本地图片存储版本不受支持。');
  const matched = IMAGE_PATH.exec(String(attachment.imagePath || ''));
  if (!matched) throw new Error('本地图片路径无效，必须位于原数据文件夹的 images/ 中。');
  return { hash: matched[1]!, filename: `${matched[1]}.${matched[2]}`, mime: MIME_TYPES[matched[2]!]! };
}

async function readImage(directory: FileSystemDirectoryHandle, path: ImagePath) {
  const handle = await directory.getFileHandle(path.filename);
  const file = await handle.getFile();
  if (!file.size) throw new Error('本地图片为空。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (await digest(bytes) !== path.hash) throw new Error('本地图片内容已变化或损坏。');
  return { bytes, mime: path.mime };
}

async function writeImage(directory: FileSystemDirectoryHandle, path: ImagePath, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  try {
    // Content-addressed files can be shared by retries and different messages.
    await readImage(directory, path);
    return;
  } catch (error) {
    if ((error as Error).name !== 'NotFoundError' && !/本地图片.*(?:为空|变化|损坏)/.test((error as Error).message)) throw error;
  }
  const file = await directory.getFileHandle(path.filename, { create: true });
  const writable = await file.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
}

/** Keep browser/outbox pixels intact; only the disk clone contains paths. */
export async function externalizeConversationImages(conversation: Conversation, { directoryHandle }: DirectoryOptions = {}): Promise<Conversation> {
  const copy = stripAutoVisualFromConversation(conversation);
  const attachments = imageAttachments(copy);
  if (!attachments.length) return copy;
  if (!directoryHandle) throw new Error('没有可用的原图片存储目录。');
  const directory = await directoryHandle.getDirectoryHandle('images', { create: true });
  const written = new Set();
  for (const attachment of attachments) {
    try {
      if (attachment.dataUrl) {
        const { bytes, mime } = decodeImage(attachment.dataUrl);
        const hash = await digest(bytes);
        const filename = `${hash}.${EXTENSIONS[mime]}`;
        // The existing store bounds the caller's wait while its writer keeps
        // the conversation lock until all non-cancellable writes finish.
        if (!written.has(filename)) await writeImage(directory, { filename, hash, mime }, bytes);
        written.add(filename);
        attachment.imagePath = `images/${filename}`;
        attachment.imageStorageVersion = IMAGE_STORAGE_VERSION;
        attachment.mime = mime;
      } else {
        const path = parsedPath(attachment);
        if (!written.has(path.filename)) await imageWait(readImage(directory, path));
        written.add(path.filename);
      }
      delete attachment.dataUrl;
      delete attachment.loadError;
    } catch (error) {
      throw new Error(`保存图片“${attachment.name || '图片'}”失败：${(error as Error).message || '原图片文件不可用'}`);
    }
  }
  return copy;
}

/** Hydrate one opened conversation, never every item in the history list. */
export async function hydrateConversationImages(conversation: Conversation, { directoryHandle }: DirectoryOptions = {}): Promise<Conversation> {
  const copy = stripAutoVisualFromConversation(conversation);
  const attachments = imageAttachments(copy).filter(attachment => attachment.imagePath && !attachment.dataUrl);
  const reads = new Map<string, Promise<string>>();
  await Promise.all(attachments.map(async attachment => {
    try {
      const path = parsedPath(attachment);
      if (!directoryHandle) throw new Error('原图片存储目录不可用，请恢复原文件夹权限。');
      if (!reads.has(attachment.imagePath!)) {
        reads.set(attachment.imagePath!, imageWait((async () => {
          if (await directoryHandle.queryPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('原图片文件夹授权已失效。');
          const directory = await directoryHandle.getDirectoryHandle('images');
          const { bytes, mime } = await readImage(directory, path);
          return encodeImage(bytes, mime);
        })()));
      }
      attachment.dataUrl = await reads.get(attachment.imagePath!);
      delete attachment.loadError;
    } catch (error) {
      attachment.loadError = `无法读取图片“${attachment.name || '图片'}”（${attachment.imagePath}）：${(error as Error).name === 'NotFoundError' ? '原图片文件缺失，请恢复 images 文件夹或重新添加图片。' : (error as Error).message || '文件不可用'}`;
    }
  }));
  return copy;
}

function mergeInto<T>(target: Set<T>, source: Iterable<T>): void {
  for (const item of source) target.add(item);
}

/** Collect referenced content-addressed image filenames from one conversation. */
export async function collectConversationImageFilenames(conversation: Conversation | null | undefined, { includeDataUrlHashes = false, onlyWithoutDataUrl = false } = {}): Promise<Set<string>> {
  const filenames = new Set<string>();
  for (const attachment of imageAttachments(conversation || {})) {
    if (onlyWithoutDataUrl && attachment.dataUrl) continue;
    if (attachment.imagePath) {
      const matched = IMAGE_PATH.exec(String(attachment.imagePath));
      if (matched) filenames.add(`${matched[1]}.${matched[2]}`);
    }
    if (includeDataUrlHashes && attachment.dataUrl) {
      try {
        const { bytes, mime } = decodeImage(attachment.dataUrl);
        const hash = await digest(bytes);
        filenames.add(`${hash}.${EXTENSIONS[mime]}`);
      } catch {
        // Ignore malformed inline dataUrls when collecting references for GC.
      }
    }
  }
  return filenames;
}

async function scanUnusedConversationImages({ directoryHandle, getLiveRoots, signal }: ImageSweepOptions): Promise<ImageScan> {
  if (!directoryHandle) return { deleted: 0, failed: 0, skipped: true, reason: 'no-directory' };
  let permission;
  try {
    permission = await directoryHandle.queryPermission({ mode: 'readwrite' });
  } catch {
    permission = 'denied';
  }
  if (permission !== 'granted') return { deleted: 0, failed: 0, skipped: true, reason: 'permission-denied' };

  let imagesDir;
  try {
    imagesDir = await directoryHandle.getDirectoryHandle('images');
  } catch (error) {
    if ((error as Error)?.name === 'NotFoundError') return { deleted: 0, failed: 0, skipped: false };
    return { deleted: 0, failed: 0, skipped: true, reason: 'images-unreadable' };
  }

  const candidates = [];
  try {
    for await (const [name, handle] of (imagesDir as IterableDirectoryHandle).entries()) {
      signal?.throwIfAborted();
      if (handle?.kind === 'file' && IMAGE_FILENAME.test(name)) candidates.push(name);
    }
  } catch {
    return { deleted: 0, failed: 0, skipped: true, reason: 'images-unreadable' };
  }
  if (!candidates.length) return { deleted: 0, failed: 0, skipped: false };

  const { pendingWrites = [], trashedDeletions = [], temporaryConversation = null } = (await getLiveRoots?.()) || {};
  signal?.throwIfAborted();
  const referenced = new Set<string>();
  for (const entry of pendingWrites) {
    signal?.throwIfAborted();
    mergeInto(referenced, await collectConversationImageFilenames(entry?.conversation, { includeDataUrlHashes: true }));
  }
  for (const entry of trashedDeletions) {
    signal?.throwIfAborted();
    if (entry && entry.state !== 'restored' && entry.conversation) {
      mergeInto(referenced, await collectConversationImageFilenames(entry.conversation, { includeDataUrlHashes: false, onlyWithoutDataUrl: true }));
    }
  }
  if (temporaryConversation) {
    mergeInto(referenced, await collectConversationImageFilenames(temporaryConversation, { includeDataUrlHashes: true }));
  }

  let conversationsDir: FileSystemDirectoryHandle | null = null;
  try {
    conversationsDir = await directoryHandle.getDirectoryHandle('conversations');
  } catch (error) {
    if ((error as Error)?.name !== 'NotFoundError') {
      return { deleted: 0, failed: 0, skipped: true, reason: 'conversations-unreadable' };
    }
  }

  if (conversationsDir) {
    try {
      for await (const [name, handle] of (conversationsDir as IterableDirectoryHandle).entries()) {
        signal?.throwIfAborted();
        if (handle?.kind !== 'file' || !name.endsWith('.json')) continue;
        let record;
        try {
          record = JSON.parse(await (await (handle as FileSystemFileHandle).getFile()).text());
        } catch {
          return { deleted: 0, failed: 0, skipped: true, reason: 'corrupt-conversation-record' };
        }
        if (!record || typeof record !== 'object') {
          return { deleted: 0, failed: 0, skipped: true, reason: 'corrupt-conversation-record' };
        }
        mergeInto(referenced, await collectConversationImageFilenames(record, { includeDataUrlHashes: false }));
      }
    } catch {
      return { deleted: 0, failed: 0, skipped: true, reason: 'conversations-unreadable' };
    }
  }

  return { imagesDir, unreferenced: candidates.filter(filename => !referenced.has(filename)) };
}

/** Delete unreferenced SHA-256 image files in `images/` when all live roots verify cleanly. */
export async function pruneUnusedConversationImages(options: ImageSweepOptions = {}): Promise<ImageSweepReport> {
  const { signal } = options;
  const scan = await awaitWithAbort(scanUnusedConversationImages(options), signal);
  if (!scan.imagesDir) return scan as ImageSweepReport;
  let deleted = 0;
  let failed = 0;
  for (const filename of (scan as ImageSweepCandidates).unreferenced) {
    signal?.throwIfAborted();
    try {
      await scan.imagesDir.removeEntry(filename);
      deleted += 1;
    } catch (error) {
      if ((error as Error)?.name !== 'NotFoundError') failed += 1;
    }
  }
  return { deleted, failed, skipped: false };
}
