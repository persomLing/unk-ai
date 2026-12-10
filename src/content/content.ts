(function (root: typeof globalThis) {
  "use strict";

  type LazyOptions = NonNullable<Parameters<UnkContentPageStructure['materializeLazyContent']>[0]>;
  type ExtractMessage = {
    type?: string;
    options?: UnkExtractPageOptions;
    maxBudget?: number;
    includeStructure?: boolean;
    includeLinks?: boolean;
    materializeLazy?: boolean;
    lazyLoad?: boolean | LazyOptions;
    lazyOptions?: LazyOptions;
    signal?: AbortSignal;
    expectedUrl?: string;
    figureIds?: unknown;
    pixels?: boolean;
  };
  type FigureProbe = import('../utils/page-visual-context.ts').PageFigureProbe;
  type FigureReply = import('../utils/page-visual-context.ts').PageFigureProbeReply;
  type LazyResult = (Awaited<ReturnType<UnkContentPageStructure['materializeLazyContent']>> & { available: true })
    | { available: false; reason?: string; error?: string; steps?: never; restored?: never };

  const runtime = root && root.chrome && root.chrome.runtime;
  if (!runtime?.onMessage || typeof runtime.onMessage.addListener !== "function") return;
  if (root.__unkAiExtractPageListener) return;

  const FIGURE_EDGE = 1600;
  const FIGURE_DATA_LIMIT = 2 * 1024 * 1024 + 23;

  function figureRaster(source: CanvasImageSource, width: number, height: number): string | undefined {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return;
    const scale = Math.min(1, FIGURE_EDGE / Math.max(width, height));
    const canvas = root.document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL('image/png');
    if (png.startsWith('data:image/png;base64,') && png.length <= FIGURE_DATA_LIMIT) return png;
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (const quality of [0.86, 0.7, 0.52]) {
      const jpeg = canvas.toDataURL('image/jpeg', quality);
      if (jpeg.startsWith('data:image/jpeg;base64,') && jpeg.length <= FIGURE_DATA_LIMIT) return jpeg;
    }
  }

  async function svgRaster(element: SVGSVGElement): Promise<string | undefined> {
    const { width, height } = element.getBoundingClientRect();
    if (width < 1 || height < 1 || element.querySelectorAll('*').length > 4000) return;
    const clone = element.cloneNode(true) as SVGSVGElement;
    // Image-mode SVG cannot run scripts or fetch external resources. An SVG
    // dependent on those resources is better represented by a visible crop.
    if ([...clone.querySelectorAll('[href], [xlink\\:href]')].some(child => {
      const href = child.getAttribute('href') || child.getAttribute('xlink:href') || '';
      return href && !/^(?:#|data:image\/(?:png|jpeg|webp);base64,)/i.test(href);
    })) return;
    const scale = Math.min(2, FIGURE_EDGE / Math.max(width, height));
    const scaledWidth = Math.max(1, Math.round(width * scale));
    const scaledHeight = Math.max(1, Math.round(height * scale));
    if (!clone.hasAttribute('viewBox')) clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
    clone.setAttribute('width', String(scaledWidth));
    clone.setAttribute('height', String(scaledHeight));
    clone.style.setProperty('width', `${scaledWidth}px`, 'important');
    clone.style.setProperty('height', `${scaledHeight}px`, 'important');
    clone.style.setProperty('color', root.getComputedStyle(element).color);
    const markup = new XMLSerializer().serializeToString(clone);
    if (markup.length > 1024 * 1024) return;
    const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml;charset=utf-8' }));
    const image = new Image();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      image.src = url;
      await Promise.race([image.decode(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DOMException('SVG 解码超时。', 'TimeoutError')), 1800);
      })]);
      return figureRaster(image, scaledWidth, scaledHeight);
    } finally {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
    }
  }

  function figureRect(element: Element): FigureProbe['rect'] {
    const bounds = element.getBoundingClientRect();
    const vv = root.visualViewport;
    const viewport = { width: vv?.width || root.innerWidth, height: vv?.height || root.innerHeight };
    const x = bounds.left - (vv?.offsetLeft || 0), y = bounds.top - (vv?.offsetTop || 0);
    if (![x, y, bounds.width, bounds.height, viewport.width, viewport.height].every(Number.isFinite)
      || bounds.width < 1 || bounds.height < 1 || viewport.width < 1 || viewport.height < 1) return;
    return { x, y, width: bounds.width, height: bounds.height, viewport };
  }

  async function exportFigures(message: ExtractMessage): Promise<FigureReply> {
    const url = root.location.href;
    if (url !== message.expectedUrl) throw new Error('PAGE_CHANGED');
    const ids = message.figureIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 3 || !ids.every(id => typeof id === 'string' && /^[\w-]{1,80}$/.test(id))) {
      throw new Error('INVALID_PAGE_FIGURES');
    }
    const figures: FigureProbe[] = [];
    for (const id of new Set<string>(ids)) {
      const element = root.__unkAiExtractor?.findPageFigure(root.document, id);
      const type = element?.localName;
      if (!element || (type !== 'img' && type !== 'canvas' && type !== 'svg')) continue;
      const figure: FigureProbe = { figureId: id, figureType: type, rect: figureRect(element) };
      if (type === 'img') {
        const image = element as HTMLImageElement;
        const src = image.currentSrc || image.src;
        if (src?.length <= 2048 && /^https?:\/\//i.test(src)) figure.src = src;
      }
      if (message.pixels) {
        try {
          if (type === 'img') {
            const image = element as HTMLImageElement;
            if (image.complete) figure.dataUrl = figureRaster(image, image.naturalWidth, image.naturalHeight);
          } else if (type === 'canvas') {
            const canvas = element as HTMLCanvasElement;
            figure.dataUrl = figureRaster(canvas, canvas.width, canvas.height);
          } else figure.dataUrl = await svgRaster(element as SVGSVGElement);
        } catch {
          // Tainted or unavailable element pixels leave the rect for fallback.
        }
      }
      if (root.location.href !== url) throw new Error('PAGE_CHANGED');
      if (root.__unkAiExtractor?.findPageFigure(root.document, id) === element) figures.push(figure);
    }
    return { url, figures };
  }

  function normalizedOptions(message: ExtractMessage): UnkExtractPageOptions {
    const options = message.options && typeof message.options === "object" ? { ...message.options } : {};
    const budget = message.maxBudget === undefined
      ? (options.maxBudget ?? options.budget)
      : message.maxBudget;
    return {
      ...options,
      maxBudget: budget === undefined ? 60000 : budget,
      includeStructure: Boolean(message.includeStructure ?? options.includeStructure),
      includeLinks: message.includeLinks ?? options.includeLinks,
    };
  }

  async function lazyLoad(message: ExtractMessage, extractor: UnkContentExtractor, signal?: AbortSignal): Promise<LazyResult> {
    const pageStructure = root.__unkAiPageStructure || extractor;
    if (!pageStructure || typeof pageStructure.materializeLazyContent !== "function") {
      return { available: false, reason: "page-structure.js 未加载。" };
    }
    return {
      available: true,
      ...await pageStructure.materializeLazyContent({
        ...(message.lazyLoad === true ? {} : message.lazyLoad || message.lazyOptions || {}),
        signal,
        window: root as typeof globalThis & Window,
        document: root.document,
      }),
    };
  }

  const handleMessage = (message: ExtractMessage | null | undefined, sender: chrome.runtime.MessageSender, sendResponse: (response: unknown) => void) => {
    if (message?.type === 'EXPORT_PAGE_FIGURES') {
      if (sender?.id !== runtime.id || sender?.tab) return undefined;
      void exportFigures(message).then(sendResponse, error => sendResponse({ error: (error as Error).message }));
      return true;
    }
    if (!message || message.type !== "EXTRACT_PAGE") return undefined;

    const options = normalizedOptions(message);
    const wantsLazyLoad = Boolean(message.materializeLazy ?? message.lazyLoad);
    if (!wantsLazyLoad) {
      try {
        const extractor = root.__unkAiExtractor;
        if (!extractor || typeof extractor.extractPageContent !== "function") {
          throw new Error("正文提取器未加载。");
        }
        sendResponse(extractor.extractPageContent(options));
      } catch (error) {
        sendResponse({ error: error instanceof Error ? error.message : String(error) });
      }
      return false;
    }

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    if (message.signal?.addEventListener && controller) {
      message.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    const extractor = root.__unkAiExtractor;
    if (!extractor || typeof extractor.extractPageContent !== "function") {
      sendResponse({ error: "正文提取器未加载。" });
      return false;
    }
    Promise.resolve()
      .then(() => lazyLoad(message, extractor, controller?.signal).catch((error) => ({
        available: false as const,
        error: error instanceof Error ? error.message : String(error),
      })))
      .then((lazy) => {
        const result = extractor.extractPageContent({
          ...options,
          includeStructure: Boolean(message.includeStructure ?? options.includeStructure ?? true),
        });
        sendResponse({
          ...result,
          lazyMaterialization: lazy?.available === false
            ? lazy
            : { available: true, steps: lazy?.steps || 0, restored: lazy?.restored !== false },
        });
      })
      .catch((error) => {
        sendResponse({ error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  };
  runtime.onMessage.addListener(handleMessage);
  root.__unkAiExtractPageListener = true;
})(typeof globalThis !== "undefined" ? globalThis : this);
