(function (root: typeof globalThis) {
  "use strict";

  type Timer = ReturnType<typeof setTimeout>;
  type LocateRect = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom" | "width" | "height">;
  type LocateOptions = { reducedMotion?: boolean; accentRgb?: string };
  type Overlay = { container: HTMLElement; timer: Timer | null; rafId: number; onViewportChange(): void };
  type SelectedVisualElement = Element & Partial<Pick<HTMLImageElement, "currentSrc" | "complete" | "naturalWidth" | "naturalHeight" | "width" | "height">>;
  type AnchorOptions = { anchorId?: string; snippet?: string; tag?: string; accentRgb?: string };
  type SelectionMessage = AnchorOptions & { type?: string; expected?: Partial<UnkContentSelection> | null };
  const runtime = root && root.chrome && root.chrome.runtime;
  if (!runtime || !runtime.onMessage || typeof runtime.onMessage.addListener !== "function") return;
  if (root.__unkAiSelectionBridge) return;
  root.__unkAiSelectionBridge = true;

  const MAX_SELECTION = 12000;
  const MIN_SELECTION = 2;
  const INVISIBLE_SELECTION_RE = /[\u200B-\u200D\u2060\uFEFF\u00AD\u034F\u180E\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
  const EDGE_INVISIBLE_RE = /^[\s\u200B\u2060\uFEFF\u00AD]+|[\s\u200B\u2060\uFEFF\u00AD]+$/g;
  const LOCATE_OVERLAY_DURATION_MS = 1550;
  const LOCATE_MAX_BOXES = 24;
  const LOCATE_OVERLAY_ATTR = "data-unk-ai-selection-locate";
  const DEFAULT_LOCATE_ACCENT_RGB = "15,118,110";

  function parseAccentRgb(value: unknown): string {
    if (typeof value !== "string") return DEFAULT_LOCATE_ACCENT_RGB;
    const match = /^\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*$/.exec(value);
    if (!match) return DEFAULT_LOCATE_ACCENT_RGB;
    return [match[1], match[2], match[3]]
      .map(n => Math.max(0, Math.min(255, Number(n))))
      .join(",");
  }
  let timer: Timer | null = null;
  let pendingAllowClear = false;
  let lastText = "";
  let lastUrl = "";
  let lastVisuals = "";
  let iframeListening = false;
  let activeLocateOverlay: Overlay | null = null;
  const visualIds = new WeakMap<Element, string>();
  const selectedElements = new Map<string, SelectedVisualElement>();
  const selectionStyles = new Map<string, { style: HTMLStyleElement; timer: Timer }>();
  let visualSequence = 0;
  let styleSequence = 0;

  function bounded(value: unknown, limit: number): string {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
  }

  function selectedVisuals(): { visuals: UnkSelectionVisual[]; visualCount: number; visualsTruncated?: boolean } {
    selectedElements.clear();
    const selection = root.getSelection?.();
    if (!selection?.rangeCount || selection.isCollapsed) return { visuals: [], visualCount: 0 };
    const seen = new Set();
    const visuals: UnkSelectionVisual[] = [];
    let scanned = 0;
    let omitted = false;
    for (let index = 0; index < Math.min(selection.rangeCount, 16); index += 1) {
      const range = selection.getRangeAt(index);
      let container: Element | null = (range.commonAncestorContainer || range.startContainer) as Element;
      if (container?.nodeType === 3) container = container.parentElement;
      const candidates = /^(IMG|CANVAS|SVG)$/i.test(container?.tagName || "")
        ? [container!] : container?.querySelectorAll?.<SelectedVisualElement>("img,canvas,svg") || [];
      for (const element of candidates) {
        if (scanned++ >= 5000) { omitted = true; break; }
        if (seen.has(element) || (element.closest?.("svg") && !/^SVG$/i.test(element.tagName || ""))) continue;
        try {
          if (!range.intersectsNode?.(element)) continue;
          const bounds = element.getBoundingClientRect();
          const style = root.getComputedStyle?.(element);
          if (bounds.width < 1 || bounds.height < 1 || element.isConnected === false
            || style?.display === "none" || style?.visibility === "hidden") continue;
          seen.add(element);
          if (visuals.length >= 3) continue;
          if (!visualIds.has(element)) visualIds.set(element, `selection-visual-${++visualSequence}`);
          const id = visualIds.get(element)!;
          const type = String(element.tagName || "").toLowerCase();
          visuals.push({ id, type,
            src: type === "img" ? bounded((element as SelectedVisualElement).currentSrc || element.getAttribute?.("src"), 2000) : "",
            alt: bounded(element.getAttribute?.("alt"), 300), title: bounded(element.getAttribute?.("title") || element.getAttribute?.("aria-label"), 300) });
          selectedElements.set(id, element);
        } catch { /* Detached or inaccessible elements are not selected evidence. */ }
      }
      if (omitted) break;
    }
    return { visuals, visualCount: seen.size, visualsTruncated: omitted || seen.size > visuals.length };
  }

  function readSelection(): UnkContentSelection | null {
    const text = selectionText();
    const images = selectedVisuals();
    if (!text && !images.visuals.length) return null;
    return { text: text || "[选中的图片]", url: String(root.location?.href || ""),
      title: String(root.document?.title || ""), context: text.length >= MIN_SELECTION ? contextAroundSelection() : "",
      selectedAt: new Date().toISOString(),
      ...(images.visuals.length ? { ...images, imageOnly: !text } : {}) };
  }

  function selectionKey(value: Partial<UnkContentSelection> | null | undefined): string {
    // Chrome serializes message and injected-script object fields in a
    // different order. Compare declared fields, never raw object key order.
    const visuals = (value?.visuals || []).map(visual => ({ id: visual.id, type: visual.type,
      src: visual.src, alt: visual.alt, title: visual.title }));
    return JSON.stringify({ text: value?.text || "", url: value?.url || "", visuals,
      visualCount: value?.visualCount || 0, visualsTruncated: value?.visualsTruncated === true, imageOnly: value?.imageOnly === true });
  }

  function captureSelection(expected: Partial<UnkContentSelection> | null | undefined, pixels = true): { selection: UnkContentSelection; images: UnkSelectionCapture[] } {
    const selection = readSelection();
    if (!selection || selectionKey(selection) !== selectionKey(expected)) throw new Error("网页选区或选中图片已变化，请重新选择后发送。");
    const images = (selection.visuals || []).map(visual => {
      const element = selectedElements.get(visual.id);
      const bounds = element?.getBoundingClientRect();
      if (!bounds || element!.isConnected === false || bounds.width < 1 || bounds.height < 1) throw new Error("选中图片已不可见，请重新选择。");
      if (visual.type === "img" && (element!.complete !== true || !(element!.naturalWidth! > 0) || !(element!.naturalHeight! > 0))) {
        throw new Error("所选图片尚未加载完成或加载失败，请待图片正常显示后重新发送。");
      }
      const image: UnkSelectionCapture = { ...visual, figureId: visual.id, caption: visual.alt || visual.title || "选中图片",
        pixelRatio: Number(root.devicePixelRatio) || 1,
        rect: { x: bounds.left + Number(root.scrollX || 0), y: bounds.top + Number(root.scrollY || 0), width: bounds.width, height: bounds.height } };
      if (pixels && (visual.type === "img" || visual.type === "canvas")) {
        const width = Number(visual.type === "img" ? element!.naturalWidth : element!.width);
        const height = Number(visual.type === "img" ? element!.naturalHeight : element!.height);
        if (width > 0 && height > 0) {
          try {
            const scale = Math.min(1, 1600 / Math.max(width, height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
            const context = canvas.getContext("2d");
            if (!context) throw new Error("无法读取图片像素。");
            context.drawImage(element as HTMLImageElement | HTMLCanvasElement, 0, 0, canvas.width, canvas.height);
            // Keep transparency; JPEG's implicit black background can erase
            // black text/lines in transparent diagrams and canvas charts.
            const dataUrl = canvas.toDataURL("image/png");
            if (/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(dataUrl)) Object.assign(image, { dataUrl, width: canvas.width, height: canvas.height });
          } catch { /* Cross-origin pixels remain screenshot candidates; never fetch image URLs. */ }
        }
      }
      return image;
    });
    return { selection, images };
  }

  root.__unkAiSelectionVisuals = Object.freeze({
    read: readSelection, capture: captureSelection,
    suppressSelection() {
      const token = `selection-style-${++styleSequence}`;
      const style = document.createElement("style");
      style.textContent = "::selection{background:transparent!important;color:inherit!important;}";
      (document.head || document.documentElement).appendChild(style);
      const timer = setTimeout(() => { style.remove(); selectionStyles.delete(token); }, 10000);
      selectionStyles.set(token, { style, timer });
      return token;
    },
    restoreSelection(token: string) {
      const entry = selectionStyles.get(token);
      if (entry) { clearTimeout(entry.timer); entry.style.remove(); selectionStyles.delete(token); }
    },
  });

  function isCollapsedOrEmptyFormSelection(selection: Selection | null | undefined): boolean {
    const active = root.document?.activeElement;
    const tag = String(active?.tagName || "").toUpperCase();
    if (tag !== "INPUT" && tag !== "TEXTAREA") return false;
    if (!selection?.rangeCount || selection.isCollapsed === true) return true;
    for (let index = 0; index < Math.min(selection.rangeCount, 16); index += 1) {
      const range = selection.getRangeAt(index);
      if (!range || range.collapsed === true) continue;
      if (typeof range.getClientRects === "function") {
        const rects = Array.from(range.getClientRects() || []);
        if (rects.some(rect => rect && rect.width > 0 && rect.height > 0)) return false;
      } else {
        return false;
      }
    }
    return true;
  }

  function selectionHasVisibleGeometry(selection: Selection | null | undefined): boolean {
    if (!selection?.rangeCount || selection.isCollapsed === true) return false;
    for (let index = 0; index < Math.min(selection.rangeCount, 16); index += 1) {
      const range = selection.getRangeAt(index);
      if (!range || range.collapsed === true) continue;
      let container: Element | null = (range.commonAncestorContainer || range.startContainer) as Element;
      if (container?.nodeType === 3) container = container.parentElement;
      if (container) {
        if (container.isConnected === false) continue;
        const style = root.getComputedStyle?.(container);
        if (style?.display === "none" || style?.visibility === "hidden") continue;
      }
      const hasClientRects = typeof range.getClientRects === "function";
      const hasBoundingRect = typeof range.getBoundingClientRect === "function";
      if (!hasClientRects && !hasBoundingRect) return true;
      const rects = hasClientRects ? Array.from(range.getClientRects() || []) : [];
      if (rects.some(rect => rect && rect.width > 0 && rect.height > 0)) return true;
      if (hasBoundingRect) {
        const rect = range.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) return true;
      }
    }
    return false;
  }

  function selectionText() {
    const selection = root.getSelection ? root.getSelection() : null;
    if (!selection || !selection.rangeCount || selection.isCollapsed === true) return "";
    if (isCollapsedOrEmptyFormSelection(selection)) return "";
    const raw = String(selection.toString() || "").replace(/\r\n?/g, "\n").replace(EDGE_INVISIBLE_RE, "");
    const visible = raw.replace(INVISIBLE_SELECTION_RE, "").replace(/\s+/g, "").trim();
    if (!visible) return "";
    if (!selectionHasVisibleGeometry(selection)) return "";
    return raw.length > MAX_SELECTION ? raw.slice(0, MAX_SELECTION) : raw;
  }

  function contextAroundSelection() {
    try {
      const selection = root.getSelection ? root.getSelection() : null;
      if (!selection || !selection.rangeCount) return "";
      let node: Element | null = selection.getRangeAt(0).startContainer as Element;
      if (node && node.nodeType === 3) node = node.parentElement;
      let container = node;
      for (let depth = 0; container && depth < 5; depth += 1) {
        if (/^(P|LI|BLOCKQUOTE|TD|TH|PRE|H1|H2|H3|H4|SECTION|ARTICLE)$/.test(container.tagName || "")) break;
        container = container.parentElement;
      }
      if (!container) return "";
      const text = String((container as HTMLElement).innerText || container.textContent || "").replace(/\s+/g, " ").trim();
      const selected = selectionText().replace(/\s+/g, " ").trim();
      const at = selected ? text.indexOf(selected) : -1;
      if (at < 0) return text.slice(0, 700);
      return text.slice(Math.max(0, at - 260), Math.min(text.length, at + selected.length + 260));
    } catch {
      return "";
    }
  }

  function clearLocateOverlay() {
    if (!activeLocateOverlay) return;
    const state = activeLocateOverlay;
    activeLocateOverlay = null;
    clearTimeout(state.timer!);
    if (state.rafId && typeof root.cancelAnimationFrame === "function") {
      root.cancelAnimationFrame(state.rafId);
    }
    document.removeEventListener?.("scroll", state.onViewportChange, true);
    root.removeEventListener?.("scroll", state.onViewportChange, true);
    root.removeEventListener?.("resize", state.onViewportChange, true);
    state.container?.remove?.();
  }

  function collectSelectionRects(): LocateRect[] {
    const rects: LocateRect[] = [];
    const selection = root.getSelection ? root.getSelection() : null;
    if (selection?.rangeCount && selection.isCollapsed !== true) {
      for (let index = 0; index < Math.min(selection.rangeCount, 16); index += 1) {
        const range = selection.getRangeAt(index);
        if (!range) continue;
        const clientRects = typeof range.getClientRects === "function" ? Array.from(range.getClientRects() || []) : [];
        let found = false;
        for (const rect of clientRects) {
          if (rect && rect.width > 0 && rect.height > 0) {
            rects.push({ left: rect.left, top: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height, width: rect.width, height: rect.height });
            found = true;
          }
        }
        if (!found && typeof range.getBoundingClientRect === "function") {
          const rect = range.getBoundingClientRect();
          if (rect && rect.width > 0 && rect.height > 0) {
            rects.push({ left: rect.left, top: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height, width: rect.width, height: rect.height });
          }
        }
      }
    }
    if (!rects.length && selectedElements.size) {
      for (const element of selectedElements.values()) {
        if (!element || element.isConnected === false) continue;
        const rect = element.getBoundingClientRect?.();
        if (rect && rect.width > 0 && rect.height > 0) {
          rects.push({ left: rect.left, top: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height, width: rect.width, height: rect.height });
        }
      }
    }
    return rects;
  }

  function selectionTargetElement(): Element | null {
    const selection = root.getSelection ? root.getSelection() : null;
    if (selection?.rangeCount) {
      let node: Element | null | undefined = selection.getRangeAt(0)?.startContainer as Element | undefined;
      if (node?.nodeType === 3) node = node.parentElement;
      if (node && node.isConnected !== false) return node;
    }
    for (const element of selectedElements.values()) {
      if (element && element.isConnected !== false) return element;
    }
    return null;
  }

  function findScrollContainer(element: Element | null | undefined): Element | null {
    let current = element;
    const docEl = document.documentElement;
    const body = document.body;
    while (current && current !== docEl && current !== body) {
      const style = root.getComputedStyle?.(current);
      const overflowY = String(style?.overflowY || style?.overflow || "").toLowerCase();
      if ((overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay")
        && current.scrollHeight > current.clientHeight + 1) {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }

  function capLocateRects(rects: LocateRect[]): LocateRect[] {
    if (rects.length <= LOCATE_MAX_BOXES) return rects;
    let minLeft = Infinity;
    let minTop = Infinity;
    let maxRight = -Infinity;
    let maxBottom = -Infinity;
    for (const rect of rects) {
      if (rect.left < minLeft) minLeft = rect.left;
      if (rect.top < minTop) minTop = rect.top;
      if (rect.right > maxRight) maxRight = rect.right;
      if (rect.bottom > maxBottom) maxBottom = rect.bottom;
    }
    return [{
      left: minLeft,
      top: minTop,
      right: maxRight,
      bottom: maxBottom,
      width: Math.max(0, maxRight - minLeft),
      height: Math.max(0, maxBottom - minTop),
    }];
  }

  function showLocateOverlay(measureRects: () => LocateRect[], { reducedMotion = false, accentRgb = "" }: LocateOptions = {}): void {
    clearLocateOverlay();
    const initialRects = capLocateRects(measureRects());
    if (!initialRects.length) return;
    const host = document.documentElement || document.body;
    if (!host || typeof document.createElement !== "function") return;
    const rgb = parseAccentRgb(accentRgb);
    const container = document.createElement("div");
    container.setAttribute?.(LOCATE_OVERLAY_ATTR, "1");
    if (container.style) {
      container.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;";
    }
    const styleEl = document.createElement("style");
    styleEl.textContent = [
      `@keyframes unkAiLocatePulse{0%{opacity:0;transform:scale(0.985)}14%{opacity:1;transform:scale(1.008)}34%{opacity:.92;transform:scale(1)}72%{opacity:.9;transform:scale(1)}100%{opacity:0;transform:scale(1)}}`,
      `@keyframes unkAiLocateFade{0%{opacity:0}15%{opacity:1}72%{opacity:.92}100%{opacity:0}}`,
      `.unk-ai-locate-box{position:fixed;box-sizing:border-box;border-radius:5px;pointer-events:none;background:rgba(${rgb},.22);border:1.5px solid rgba(${rgb},.72);box-shadow:0 0 0 3px rgba(${rgb},.14),0 4px 14px rgba(${rgb},.16);animation:${reducedMotion ? "unkAiLocateFade" : "unkAiLocatePulse"} ${LOCATE_OVERLAY_DURATION_MS}ms cubic-bezier(.22,1,.36,1) forwards;}`,
      `@media (prefers-reduced-motion:reduce){.unk-ai-locate-box{animation-name:unkAiLocateFade;}}`,
    ].join("");
    container.appendChild?.(styleEl);

    const boxes: HTMLElement[] = [];
    const syncBoxes = () => {
      const nextRects = capLocateRects(measureRects());
      if (!nextRects.length) return;
      while (boxes.length < nextRects.length) {
        const box = document.createElement("div");
        box.className = "unk-ai-locate-box";
        container.appendChild?.(box);
        boxes.push(box);
      }
      for (let index = 0; index < boxes.length; index += 1) {
        const box = boxes[index]!;
        const rect = nextRects[index];
        if (!box.style) continue;
        if (!rect) {
          box.style.display = "none";
          continue;
        }
        box.style.display = "block";
        box.style.left = `${Math.round(rect.left - 3)}px`;
        box.style.top = `${Math.round(rect.top - 2)}px`;
        box.style.width = `${Math.max(4, Math.round(rect.width + 6))}px`;
        box.style.height = `${Math.max(4, Math.round(rect.height + 4))}px`;
      }
    };
    syncBoxes();
    host.appendChild?.(container);

    const state: Overlay = {
      container,
      timer: null,
      rafId: 0,
      onViewportChange: () => {
        if (!activeLocateOverlay || activeLocateOverlay !== state) return;
        if (typeof root.requestAnimationFrame === "function") {
          if (state.rafId) return;
          state.rafId = root.requestAnimationFrame(() => {
            state.rafId = 0;
            if (activeLocateOverlay === state) syncBoxes();
          });
        } else {
          syncBoxes();
        }
      },
    };
    state.timer = setTimeout(clearLocateOverlay, LOCATE_OVERLAY_DURATION_MS + 50);
    activeLocateOverlay = state;
    document.addEventListener?.("scroll", state.onViewportChange, true);
    root.addEventListener?.("scroll", state.onViewportChange, true);
    root.addEventListener?.("resize", state.onViewportChange, true);
  }

  function scrollToTarget(targetElement: Element | null, primaryRect: LocateRect | null): { reducedMotion: boolean } {
    const reducedMotion = Boolean(root.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    const behavior = reducedMotion ? "auto" : "smooth";
    const scrollContainer = findScrollContainer(targetElement);
    if (scrollContainer) {
      if (primaryRect && typeof scrollContainer.getBoundingClientRect === "function"
        && typeof scrollContainer.scrollTo === "function") {
        const containerRect = scrollContainer.getBoundingClientRect();
        const visibleHeight = Number(scrollContainer.clientHeight || containerRect.height || 0);
        const offsetInContainer = primaryRect.top - containerRect.top;
        const desiredOffset = Math.max(24, (visibleHeight - Math.min(primaryRect.height, visibleHeight)) / 2);
        const nextTop = Math.max(0, Number(scrollContainer.scrollTop || 0) + offsetInContainer - desiredOffset);
        scrollContainer.scrollTo({ top: nextTop, behavior });
      } else {
        targetElement?.scrollIntoView?.({ behavior, block: "center", inline: "nearest" });
      }
    } else if (primaryRect && typeof root.scrollTo === "function"
      && Number(root.innerHeight || document.documentElement?.clientHeight || 0) > 0) {
      const viewportHeight = Number(root.innerHeight || document.documentElement?.clientHeight || 0);
      const currentY = Number(root.scrollY ?? root.pageYOffset ?? 0);
      const desiredTop = Math.max(24, (viewportHeight - Math.min(primaryRect.height, viewportHeight)) / 2);
      const nextY = Math.max(0, currentY + primaryRect.top - desiredTop);
      root.scrollTo({ top: nextY, behavior });
    } else {
      targetElement?.scrollIntoView?.({ behavior, block: "center", inline: "nearest" });
    }
    return { reducedMotion };
  }

  function locateSelection(expected: Partial<UnkContentSelection> | null = null, { accentRgb = "" }: LocateOptions = {}) {
    const current = readSelection();
    if (!current) return { ok: false, reason: "EMPTY", selection: null };
    if (expected && selectionKey(current) !== selectionKey(expected)) {
      return { ok: false, reason: "CHANGED", selection: current };
    }
    const rects = collectSelectionRects();
    const targetElement = selectionTargetElement();
    if (!rects.length && !targetElement) {
      return { ok: false, reason: "UNAVAILABLE", selection: current };
    }
    const primaryRect = rects[0] || targetElement?.getBoundingClientRect?.() || null;
    const { reducedMotion } = scrollToTarget(targetElement, primaryRect);
    showLocateOverlay(collectSelectionRects, { reducedMotion, accentRgb });
    return { ok: true, selection: current };
  }

  function bigramCoverage(elText: string, needle: string): number {
    const cleanA = elText.replace(/\s+/g, "");
    const cleanB = needle.replace(/\s+/g, "");
    if (cleanA.length < 4 || cleanB.length < 4) return 0;
    const bigrams = new Set<string>();
    for (let i = 0; i < cleanB.length - 1; i += 1) bigrams.add(cleanB.slice(i, i + 2));
    if (!bigrams.size) return 0;
    let hits = 0;
    for (const pair of bigrams) {
      if (cleanA.includes(pair)) hits += 1;
    }
    return hits / bigrams.size;
  }

  function locatePageAnchor({ anchorId = "", snippet = "", tag = "", accentRgb = "" }: AnchorOptions = {}) {
    const needle = String(snippet || "").replace(/\s+/g, " ").trim();
    if (!needle) {
      return { ok: false, reason: "NOT_FOUND", message: "未在当前页面找到对应原文段落，页面内容可能已变化。" };
    }
    const candidates: Iterable<HTMLElement> = document.querySelectorAll?.<HTMLElement>("h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,tr,section,article,div") || [];
    let bestEl: HTMLElement | null = null;
    let bestScore = 0;
    let scanned = 0;
    const targetTag = String(tag || "").toLowerCase();
    for (const el of candidates) {
      if (scanned++ >= 1200) break;
      if (!el || el.isConnected === false || el.hidden === true || el.getAttribute?.("aria-hidden") === "true") continue;
      const style = root.getComputedStyle?.(el);
      if (style?.display === "none" || style?.visibility === "hidden") continue;
      if (typeof el.getBoundingClientRect === "function") {
        const bounds = el.getBoundingClientRect();
        if (!bounds || bounds.width <= 0 || bounds.height <= 0) continue;
      }
      const elText = String(el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!elText) continue;
      let score = 0;
      if (elText === needle || elText.startsWith(needle)) score = 100;
      else if (elText.includes(needle)) score = 70;
      else if (elText.length >= 16 && needle.startsWith(elText)) score = 55;
      else {
        const overlap = bigramCoverage(elText, needle);
        if (overlap >= 0.6) score = Math.round(overlap * 45);
      }
      if (!score) continue;
      if (targetTag && String(el.tagName || "").toLowerCase() === targetTag) score += 10;
      score -= Math.min(20, Math.floor(Math.max(0, elText.length - needle.length) / 80));
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }
    if (!bestEl || bestScore < 24) {
      return { ok: false, reason: "NOT_FOUND", message: "未在当前页面找到对应原文段落，页面内容可能已变化。" };
    }
    const primaryRect = bestEl.getBoundingClientRect?.() || null;
    const { reducedMotion } = scrollToTarget(bestEl, primaryRect);
    const measureElementRect = () => {
      if (!bestEl || bestEl.isConnected === false) return [];
      const rect = bestEl.getBoundingClientRect?.();
      if (!rect || rect.width <= 0 || rect.height <= 0) return [];
      return [{
        left: rect.left,
        top: rect.top,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        width: rect.width,
        height: rect.height,
      }];
    };
    showLocateOverlay(measureElementRect, { reducedMotion, accentRgb });
    return { ok: true, anchorId: String(anchorId || "") };
  }

  function send() {
    timer = null;
    const allowClear = pendingAllowClear;
    pendingAllowClear = false;
    const payload = readSelection();
    // Empty selections are cleared from user-driven selection updates, never blur/focusout.
    if (!payload) {
      if (allowClear && lastVisuals) {
        lastVisuals = "";
        lastText = "";
        lastUrl = String(root.location?.href || "");
        try {
          Promise.resolve(chrome.runtime.sendMessage({
            type: "PAGE_SELECTION_CHANGED",
            payload: null,
          })).catch(() => {});
        } catch {
          // The extension may be reloading; the next selection event retries.
        }
      }
      return;
    }
    const key = selectionKey(payload);
    if (key === lastVisuals) return;
    lastVisuals = key;
    lastText = payload.text;
    lastUrl = payload.url;
    try {
      Promise.resolve(chrome.runtime.sendMessage({
        type: "PAGE_SELECTION_CHANGED",
        payload,
      })).catch(() => {});
    } catch {
      // The extension may be reloading; the next selection event retries.
    }
  }

  function schedule(allowClear = true) {
    if (allowClear) pendingAllowClear = true;
    clearTimeout(timer!);
    // Wait for the pointer gesture to settle; selectionchange fires many times.
    timer = setTimeout(send, 90);
  }

  function clearSelection() {
    clearTimeout(timer!);
    timer = null;
    pendingAllowClear = false;
    clearLocateOverlay();
    const selection = root.getSelection ? root.getSelection() : null;
    selection?.removeAllRanges();
    lastText = "";
    lastVisuals = "";
    lastUrl = String(root.location && root.location.href || "");
  }

  function listenInIframe() {
    if (iframeListening) return;
    iframeListening = true;
    try {
      for (const frame of document.querySelectorAll("iframe")) {
        try {
          if (frame.contentDocument) {
            frame.contentDocument.addEventListener("selectionchange", () => {
              if (frame.contentWindow?.getSelection()?.toString().trim()) schedule(true);
            }, true);
          }
        } catch {
          // Cross-origin iframe: content scripts run separately when permitted.
        }
      }
    } catch {
      // Not every page exposes its iframe collection.
    }
  }

  const scheduleFromInteraction = () => schedule(true);
  const scheduleFromFocusLoss = () => schedule(false);
  document.addEventListener("selectionchange", scheduleFromInteraction, true);
  document.addEventListener("mouseup", scheduleFromInteraction, true);
  document.addEventListener("keyup", scheduleFromInteraction, true);
  document.addEventListener("focusout", scheduleFromFocusLoss, true);
  window.addEventListener("blur", scheduleFromFocusLoss, true);
  window.addEventListener("pagehide", () => {
    clearTimeout(timer!);
    timer = null;
    pendingAllowClear = false;
    clearLocateOverlay();
    if (lastVisuals) {
      lastVisuals = "";
      lastText = "";
      lastUrl = String(root.location && root.location.href || "");
      try {
        Promise.resolve(chrome.runtime.sendMessage({
          type: "PAGE_SELECTION_CHANGED",
          payload: null,
        })).catch(() => {});
      } catch {}
    }
  });
  document.addEventListener("load", listenInIframe, true);
  listenInIframe();
  runtime.onMessage.addListener((message: SelectionMessage | null | undefined, _sender, sendResponse) => {
    if (message?.type === "CLEAR_PAGE_SELECTION") {
      clearSelection();
      return false;
    }
    if (message?.type === "LOCATE_PAGE_SELECTION") {
      sendResponse(locateSelection(message.expected || null, { accentRgb: message.accentRgb || "" }));
      return false;
    }
    if (message?.type === "LOCATE_PAGE_ANCHOR") {
      sendResponse(locatePageAnchor(message));
      return false;
    }
    if (message?.type !== "GET_PAGE_SELECTION") return undefined;
    if (message.type === "GET_PAGE_SELECTION") {
      sendResponse(readSelection());
    }
    return false;
  });
})(typeof globalThis !== "undefined" ? globalThis : this);
