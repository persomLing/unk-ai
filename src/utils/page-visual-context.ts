import type { Attachment, FigureCaptureMethod, PageFigureType, PageVisualKind, VisualContextItem, VisualContextSummary } from '../types/domain.ts';
import { stripInlineUrlsForPreview } from './link-display.ts';

export const PAGE_VISUAL_LIMIT = 3;
export const PAGE_VISUAL_MAX_EDGE = 1600;
export const PAGE_VISUAL_MAX_BYTES = 1536 * 1024;
export const PAGE_VISUAL_TIMEOUT_MS = 10000;
export const VISUAL_THUMB_MAX_EDGE = 240;
export const VISUAL_THUMB_MAX_LENGTH = 24 * 1024;

export interface PageFigureRect {
  x: number;
  y: number;
  width: number;
  height: number;
  viewport: { width: number; height: number };
}

export interface PageFigureProbe {
  figureId: string;
  figureType: PageFigureType;
  src?: string;
  rect?: PageFigureRect;
  dataUrl?: string;
}

export interface PageFigureProbeReply {
  url: string;
  figures: PageFigureProbe[];
}

export interface PageVisualRaster {
  dataUrl: string;
  width: number;
  height: number;
  thumbnailDataUrl?: string;
}

export function isPageFigureType(value: unknown): value is PageFigureType {
  return value === 'img' || value === 'canvas' || value === 'svg';
}

export function isPageFigureId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,80}$/.test(value);
}

export function isFigureCaptureMethod(value: unknown): value is FigureCaptureMethod {
  return value === 'original' || value === 'element' || value === 'crop';
}

export function isPageVisualKind(value: unknown): value is PageVisualKind {
  return value === 'figure' || value === 'viewport' || value === 'page' || value === 'pdf-page';
}

export function safePageImageSource(value: unknown, allowData = false): string {
  if (typeof value !== 'string' || !value || value.length > 2048) return '';
  if (allowData && /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,[a-z0-9+/]+={0,2}$/i.test(value)) return value;
  try {
    const url = new URL(value);
    return !url.username && !url.password && ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}

export function safeHttpsImageSource(value: unknown): string {
  const src = safePageImageSource(value);
  return src.startsWith('https://') ? src : '';
}

export function visualRasterBytes(value: unknown): number {
  if (typeof value !== 'string' || value.length > 17 * 1024 * 1024
    || !/^data:image\/(?:png|jpe?g|webp);base64,[a-z0-9+/]+={0,2}$/i.test(value)) return 0;
  const length = value.length - value.indexOf(',') - 1;
  if (length % 4 !== 0) return 0;
  return Math.floor(length * 0.75) - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
}

/** Thumbnails are authored as JPEG. Read their dimensions before storing or rendering them. */
export function visualThumbnailDataUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > VISUAL_THUMB_MAX_LENGTH
    || !value.startsWith('data:image/jpeg;base64,') || !visualRasterBytes(value)) return '';
  const bytes = atob(value.slice('data:image/jpeg;base64,'.length));
  const byte = (index: number) => bytes.charCodeAt(index);
  const word = (index: number) => byte(index) * 256 + byte(index + 1);
  if (word(0) !== 0xffd8) return '';
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (byte(offset) !== 0xff) break;
    while (byte(offset) === 0xff) offset += 1;
    const marker = byte(offset++);
    const length = word(offset);
    if (marker === 0xda || marker === 0xd9 || length < 2 || offset + length > bytes.length) break;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8) {
      const height = word(offset + 3), width = word(offset + 5);
      return width > 0 && height > 0 && Math.max(width, height) <= VISUAL_THUMB_MAX_EDGE ? value : '';
    }
    offset += length;
  }
  return '';
}

function previewText(value: unknown, limit: number): string {
  return stripInlineUrlsForPreview(value).slice(0, limit).trimEnd();
}

function normalizeVisualItem(value: unknown): VisualContextItem | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<Record<keyof VisualContextItem, unknown>>;
  if (!isPageVisualKind(item.kind)) return null;
  const section = Array.isArray(item.section) ? item.section.slice(-3).map(part => previewText(part, 60)).filter(Boolean) : [];
  const label = previewText(item.label, 160);
  const nearby = previewText(item.nearby, 160);
  const src = safePageImageSource(item.src);
  const thumbnailDataUrl = visualThumbnailDataUrl(item.thumbnailDataUrl);
  return { kind: item.kind, label,
    ...(isPageFigureId(item.figureId) ? { figureId: item.figureId } : {}),
    ...(isPageFigureType(item.figureType) ? { figureType: item.figureType } : {}),
    ...(isFigureCaptureMethod(item.method) ? { method: item.method } : {}),
    ...(section.length ? { section } : {}), ...(nearby ? { nearby } : {}), ...(src ? { src } : {}),
    ...(item.truncated === true ? { truncated: true } : {}), ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}) };
}

export function normalizeVisualContextSummary(value: unknown): VisualContextSummary | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const summary = value as { version?: number; items?: unknown[] };
  if (summary.version !== 1 || !Array.isArray(summary.items)) return undefined;
  const items = summary.items.slice(0, PAGE_VISUAL_LIMIT).map(normalizeVisualItem).filter(item => item !== null);
  return items.length ? { version: 1, items } : undefined;
}

/** Project only the temporary page images prepared for this answer. */
export function summarizeVisualContext(attachments: readonly Attachment[] | undefined): VisualContextSummary | undefined {
  const items = (attachments ?? []).flatMap(attachment => {
    if (attachment.type !== 'image' || attachment.source !== 'auto-visual-context' || !attachment.dataUrl) return [];
    return attachment.visualEvidence ?? (isPageVisualKind(attachment.scope)
      ? { kind: attachment.scope, label: attachment.caption || '' } : []);
  });
  return normalizeVisualContextSummary({ version: 1, items });
}
