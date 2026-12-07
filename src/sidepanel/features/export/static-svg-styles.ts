import { awaitWithTimeout } from '../../../utils/abortable.ts';

const GRAPHICS = 'g, path, line, rect, circle, ellipse, polygon, polyline, text, tspan, use, image';
const PRESENTATION = [
  'display', 'visibility', 'opacity', 'fill', 'fillOpacity', 'stroke', 'strokeWidth',
  'strokeDasharray', 'strokeLinecap', 'strokeLinejoin', 'strokeOpacity',
] as const;
const TYPOGRAPHY = ['fontFamily', 'fontSize', 'fontWeight', 'textAnchor', 'dominantBaseline'] as const;

function svgPaint(value: string, ids: Set<string>, documentUrls: Set<string>): string {
  if (!/^url\(/i.test(value || '')) return value;
  const reference = /^url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)(.*)$/i.exec(value);
  if (!reference) return '';
  const target = (reference[1] ?? reference[2] ?? reference[3]!).trim();
  const hash = target.indexOf('#');
  const id = target.slice(hash + 1);
  if (hash < 0 || !ids.has(id) || !/^[a-zA-Z_][\w:-]*$/.test(id)
    || (hash > 0 && !documentUrls.has(target.slice(0, hash)))) return '';
  return `url("#${id}")${reference[4]}`;
}

/** Freeze presentation styles before html2canvas serializes SVG outside its original document. */
export function inlineSvgComputedStyles<T extends HTMLElement | null | undefined>(paper: T): T {
  const doc = paper?.ownerDocument;
  const win = doc?.defaultView;
  if (!win?.getComputedStyle) return paper;
  const documentUrls = new Set([doc!.URL, doc!.baseURI].filter(Boolean).map(url => url.split('#')[0]!));
  for (const svg of paper!.querySelectorAll('svg')) {
    const rect = svg.getBoundingClientRect?.();
    if (rect?.width > 0 && rect?.height > 0) {
      if (!svg.getAttribute('width')) svg.setAttribute('width', String(Math.round(rect.width)));
      if (!svg.getAttribute('height')) svg.setAttribute('height', String(Math.round(rect.height)));
    }
    const ids = new Set([svg.id, ...Array.from(svg.querySelectorAll('[id]'), node => node.id)]);
    // Take all snapshots before setting styles so inherited values are read from the original tree.
    const styles = [svg, ...svg.querySelectorAll<SVGElement>(GRAPHICS)].map(node => {
      const computed = win.getComputedStyle(node);
      const keys = node.matches('text, tspan') ? [...PRESENTATION, ...TYPOGRAPHY] : PRESENTATION;
      return [node, keys.map(key => [key, computed[key]] as const)] as const;
    });
    for (const [node, properties] of styles) {
      for (const [key, value] of properties) {
        const frozen = key === 'fill' || key === 'stroke' ? svgPaint(value, ids, documentUrls) : value;
        if (frozen) node.style[key] = frozen;
      }
    }
  }
  return paper;
}

/** Keep the browser's own SVG painting for diagrams when html2canvas clones the export. */
export async function prepareRasterDiagrams(paper: HTMLElement, { signal, timeoutMs = 8000 }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<void> {
  const doc = paper.ownerDocument;
  const serializer = new (doc.defaultView as Window & typeof globalThis).XMLSerializer();
  await Promise.all(Array.from(paper.querySelectorAll('.svg-vis-stage > svg'), async svg => {
    signal?.throwIfAborted();
    const title = svg.querySelector('title')?.textContent || '';
    try {
      const bounds = svg.getBoundingClientRect();
      const width = Math.max(1, Math.round(bounds.width));
      const height = Math.max(1, Math.round(bounds.height));
      const snapshot = svg.cloneNode(true) as Element;
      snapshot.setAttribute('width', String(width));
      snapshot.setAttribute('height', String(height));
      const image = doc.createElement('img');
      image.className = 'svg-vis-svg export-svg-raster';
      image.width = width;
      image.height = height;
      image.alt = title;
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(serializer.serializeToString(snapshot));
      await awaitWithTimeout(image.decode(), { signal, timeoutMs });
      signal?.throwIfAborted();
      svg.replaceWith(image);
    } catch {
      signal?.throwIfAborted();
      const placeholder = doc.createElement('p');
      placeholder.className = 'export-image-placeholder';
      placeholder.textContent = `［图解无法嵌入${title ? `：${title}` : ''}］`;
      svg.replaceWith(placeholder);
    }
  }));
}
