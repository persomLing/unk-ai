(function (root: typeof globalThis | undefined, factory: (index: UnkPageFigureIndex) => UnkContentExtractor) {
  const index = root?.__unkAiPageFigureIndex ?? {
    prefix: Math.random().toString(36).slice(2), sequence: 0, elements: new WeakMap(), ids: new Map(),
  };
  if (root) root.__unkAiPageFigureIndex = index;
  const api = factory(index);
  if (typeof module === "object" && module.exports) module.exports = api;
  // The worker reinjects this file for a fresh read. Replace an older loaded
  // implementation as well, so retrying after an extension update uses it.
  if (root) root.__unkAiExtractor = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (figureIndex) {
  "use strict";

  type ExtractNode = Node & Partial<Pick<HTMLElement, "attributes" | "children" | "getAttribute" | "getBoundingClientRect" | "hidden" | "isContentEditable" | "querySelectorAll" | "style" | "tagName" | "shadowRoot" | "scrollHeight" | "clientHeight">> & Partial<Pick<HTMLInputElement, "indeterminate" | "checked">> & Partial<Pick<HTMLOptionElement, "selected">> & { data?: string; host?: Node };
  type SearchRoot = { querySelectorAll?: ParentNode["querySelectorAll"]; shadowRoot?: ShadowRoot | null; childNodes?: ArrayLike<Node>; children?: ArrayLike<Element> };
  type TextBuffer = { text: string; code: boolean; cell: boolean };
  type ExtractCache = {
    styles: WeakMap<Element, CSSStyleDeclaration | null>;
    hidden: WeakMap<Node, boolean>;
    noise: WeakMap<Node, boolean>;
    textLen: WeakMap<Node, number>;
  };
  type StructureLimits = Record<UnkStructureLimit, number>;
  type LazyInput = NonNullable<Parameters<UnkContentPageStructure["materializeLazyContent"]>[0]>;
  type LazyInterrupt = { addListener(listener: () => void): void; removeListener(listener: () => void): void; isSet(): boolean };
  type ExtractedHeading = UnkExtractedPage["sections"][number];
  type ExtractedFigure = UnkExtractedPage["figures"][number];

  const DEFAULT_BUDGET = 60000;
  const LAZY_TIMEOUT_MS = 5000;
  const MAX_LAZY_STEPS = 24;
  const MAX_LAZY_STEP_DELAY_MS = 250;
  const TRUNCATION_MARKER = "\n\n[…正文已截断…]\n\n";
  const NOISE_CLASS_PATTERNS = new RegExp(
    "(?:^|[\\s_-])(?:ad|ads|advert|sponsor|promo|banner|cookie|consent|gdpr|newsletter|popup|social|share|comment|comments|recommend|related|sidebar|widget|breadcrumb|pagination|subscribe|skip-link|visually-hidden|sr-only|toolbar|footer-nav|back-to-top|floating|sticky-bottom)(?:$|[\\s_-])",
    "i",
  );
  const MODAL_CLASS_PATTERNS = /(?:^|[\s_-])(?:modal|dialog|drawer)(?:$|[\s_-])/i;
  const MODAL_NOISE_PATTERNS = /(?:^|[\s_-])(?:cookie|consent|gdpr|newsletter|subscribe|promo|advert|sponsor|ad|ads)(?:$|[\s_-])/i;
  const DEFAULT_STRUCTURE_LIMITS = Object.freeze({
    nodes: 6000,
    landmarks: 40,
    headings: 120,
    links: 300,
    tables: 20,
    rowsPerTable: 100,
    cellsPerRow: 30,
    forms: 20,
    fieldsPerForm: 60,
    figures: 80,
  });
  const TEXT_LIMITS = Object.freeze({
    label: 300,
    link: 300,
    cell: 400,
    caption: 500,
    heading: 180,
  });
  const BLOCK_TAGS = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DETAILS", "DIALOG",
    "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM",
    "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HGROUP", "HR", "LI",
    "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "TABLE", "TBODY", "TD", "BUTTON",
    "TFOOT", "TH", "THEAD", "TR", "UL",
  ]);
  const SEPARATED_CELL_TAGS = new Set(["TD", "TH"]);
  const NOISE_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "NAV", "FOOTER",
    "INPUT", "TEXTAREA", "SELECT", "OPTION", "OPTGROUP", "DATALIST",
    "IFRAME", "FRAME", "OBJECT", "EMBED", "SVG", "CANVAS",
  ]);
  const NOISE_ROLES = new Set(["navigation", "contentinfo", "search"]);
  const LANDMARK_ROLES = new Set([
    "article", "banner", "complementary", "contentinfo", "dialog", "form",
    "main", "navigation", "region", "search",
  ]);
  const NATIVE_LANDMARK_ROLES = Object.freeze({
    ARTICLE: "article",
    ASIDE: "complementary",
    FOOTER: "contentinfo",
    FORM: "form",
    HEADER: "banner",
    MAIN: "main",
    NAV: "navigation",
    SECTION: "region",
  });
  const FORM_FIELD_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA", "BUTTON"]);
  const CHECKABLE_ROLES = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);
  const SELECTABLE_ROLES = new Set(["option", "tab", "row", "gridcell", "treeitem"]);
  const ARIA_TABLE_ROLES = new Set(["table", "grid", "treegrid"]);
  const ARIA_HEADER_CELL_ROLES = new Set(["columnheader", "rowheader"]);
  const ARIA_CELL_ROLES = new Set(["cell", "gridcell", "columnheader", "rowheader"]);
  const MAX_SHADOW_ROOTS = 64;
  const MAX_ACTIVE_MODALS = 4;
  let extractCache: ExtractCache | null = null;

  function tagOf(node: ExtractNode | null | undefined): string {
    return String(node && (node.tagName || node.nodeName) || "").toUpperCase();
  }

  function parentOf(node: Node | null | undefined): Node | null {
    if (!node) return null;
    if (node.parentNode) return node.parentNode;
    return (node as ExtractNode).host || null;
  }

  function childrenOf(node: ExtractNode | null | undefined): ExtractNode[] {
    if (!node) return [];
    const light = Array.from<ExtractNode>(node.childNodes || node.children || []);
    const shadow = node.shadowRoot;
    if (shadow && shadow.nodeType === 11) {
      const shadowChildren = Array.from<ExtractNode>(shadow.childNodes || shadow.children || []);
      return light.length ? [...shadowChildren, ...light] : shadowChildren;
    }
    return light;
  }

  function computedStyleOf(node: ExtractNode, doc: Document | null | undefined): CSSStyleDeclaration | null {
    if (extractCache?.styles.has(node as Element)) return extractCache.styles.get(node as Element)!;
    const view = doc && doc.defaultView;
    if (!view || typeof view.getComputedStyle !== "function") return null;
    try {
      const style = view.getComputedStyle(node as Element) || null;
      extractCache?.styles.set(node as Element, style);
      return style;
    } catch (_) {
      extractCache?.styles.set(node as Element, null);
      return null;
    }
  }

  function getAttribute(node: ExtractNode, name: string): string | null {
    if (typeof node.getAttribute === "function") return node.getAttribute(name);
    return node.attributes && (node.attributes as NamedNodeMap & Record<string, unknown>)[name] != null
      ? String((node.attributes as NamedNodeMap & Record<string, unknown>)[name])
      : null;
  }

  function inlineStyleHides(node: ExtractNode): boolean {
    const style = node.style;
    if (style && (
      style.display === "none" ||
      style.visibility === "hidden" || style.visibility === "collapse" ||
      style.contentVisibility === "hidden"
    )) return true;

    const text = getAttribute(node, "style");
    return typeof text === "string" && (
      /(?:^|;)\s*display\s*:\s*none(?:\s*!important)?\s*(?:;|$)/i.test(text) ||
      /(?:^|;)\s*visibility\s*:\s*(?:hidden|collapse)(?:\s*!important)?\s*(?:;|$)/i.test(text) ||
      /(?:^|;)\s*content-visibility\s*:\s*hidden(?:\s*!important)?\s*(?:;|$)/i.test(text)
    );
  }

  function isHidden(node: ExtractNode, doc: Document | null | undefined): boolean {
    if (extractCache?.hidden.has(node)) return extractCache.hidden.get(node)!;
    let hidden = false;
    if (node.hidden === true || getAttribute(node, "hidden") != null) hidden = true;
    else if (String(getAttribute(node, "aria-hidden") || "").toLowerCase() === "true") hidden = true;
    else if (tagOf(node) === "DIALOG" && getAttribute(node, "open") == null && (node as unknown as { open?: boolean }).open !== true) hidden = true;
    else if (inlineStyleHides(node)) hidden = true;
    else {
      const style = computedStyleOf(node, doc);
      hidden = Boolean(style && (
        style.display === "none" ||
        style.visibility === "hidden" || style.visibility === "collapse" ||
        style.contentVisibility === "hidden" ||
        (style.opacity === "0" && style.pointerEvents === "none")
      ));
    }
    extractCache?.hidden.set(node, hidden);
    return hidden;
  }

  function isSemanticDialog(node: ExtractNode): boolean {
    const tag = tagOf(node);
    const role = String(getAttribute(node, "role") || "").toLowerCase();
    return tag === "DIALOG" || role === "dialog" || role === "alertdialog"
      || String(getAttribute(node, "aria-modal") || "").toLowerCase() === "true";
  }

  function isNoise(node: ExtractNode): boolean {
    if (extractCache?.noise.has(node)) return extractCache.noise.get(node)!;
    let noise = false;
    if (NOISE_TAGS.has(tagOf(node))) noise = true;
    else {
      const editable = getAttribute(node, "contenteditable");
      const role = String(getAttribute(node, "role") || "").toLowerCase();
      const className = String(getAttribute(node, "class") || "");
      const id = String(getAttribute(node, "id") || "");
      if ((editable !== null && editable !== undefined && String(editable).toLowerCase() !== "false") || node.isContentEditable === true) {
        noise = true;
      } else if (["textbox", "searchbox", "combobox"].includes(role) || NOISE_ROLES.has(role)) {
        noise = true;
      } else if (/^__unk_ai_/i.test(id)) {
        noise = true;
      } else if (isSemanticDialog(node)) {
        noise = MODAL_NOISE_PATTERNS.test(className) || MODAL_NOISE_PATTERNS.test(id);
      } else if (NOISE_CLASS_PATTERNS.test(className) || NOISE_CLASS_PATTERNS.test(id)) {
        noise = true;
      }
    }
    extractCache?.noise.set(node, noise);
    return noise;
  }

  function linkDensity(element: ExtractNode, doc: Document | null | undefined): number {
    const links = matchingElements(element, "a[href]");
    if (!links.length) return 0;
    const allText = collectText(element, doc).length;
    if (!allText) return 1;
    const linkText = links.reduce((sum, link) => sum + collectText(link, doc).length, 0);
    return linkText / allText;
  }

  function collectAriaAwareText(container: ExtractNode, doc: Document | null | undefined, excluded?: ReadonlySet<Node> | null): string {
    // Generic ARIA snapshots include live input values (including passwords)
    // and editable drafts. Keep reading text on the value-free traversal;
    // collectSemanticStructure below still supplies headings, links and tables.
    return collectText(container, doc, excluded);
  }

  function normalizeInlineText(text: unknown): string {
    return String(text)
      .replace(/\r\n?/g, "\n")
      .replace(/\u00a0/g, " ")
      .replace(/[\u200b\u200c\u200d\ufeff]/g, "")
      .replace(/[\t\f\v ]+/g, " ")
      .replace(/ *\n */g, " ")
      .trim();
  }

  function normalizeCodeText(text: unknown): string {
    return String(text)
      .replace(/^\n/, "")
      .replace(/\r\n?/g, "\n")
      .replace(/\u00a0/g, " ")
      .replace(/[\t ]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/^[\t ]+|[\t \n]+$/g, "")
      .trim();
  }

  // A read-only recursive walk avoids innerText (and form .value entirely).
  // Each block owns its buffer, so a nested block cannot erase or duplicate
  // text that appeared before it in its parent.
  function collectText(root: ExtractNode | null | undefined, doc: Document | null | undefined, excluded?: ReadonlySet<Node> | null): string {
    const blocks: TextBuffer[] = [];
    if (!root || excluded?.has(root)) return "";
    if (root.nodeType === 1 && (isNoise(root) || isHidden(root, doc))) return "";

    function push(buffer: TextBuffer) {
      const text = buffer.code
        ? normalizeCodeText(buffer.text)
        : normalizeInlineText(buffer.text);
      buffer.text = "";
      if (text) blocks.push({ text, code: buffer.code, cell: buffer.cell });
    }

    function walk(node: ExtractNode, buffer: TextBuffer) {
      if (excluded?.has(node)) return;
      const type = node.nodeType == null ? 1 : node.nodeType;
      if (type === 3 || type === 4) {
        buffer.text += node.nodeValue == null ? (node.data || "") : node.nodeValue;
        return;
      }
      if (type !== 1) {
        for (const child of childrenOf(node)) walk(child, buffer);
        return;
      }
      if (isNoise(node) || isHidden(node, doc)) return;

      const tag = tagOf(node);
      if (tag === "BR") {
        buffer.text += " ";
        return;
      }
      if (tag === "PRE") {
        push(buffer);
        const code = { text: collectCodeText(node, doc), code: true, cell: false };
        push(code);
        return;
      }

      const isBlock = BLOCK_TAGS.has(tag);
      const own = isBlock
        ? { text: "", code: false, cell: SEPARATED_CELL_TAGS.has(tag) }
        : buffer;
      if (isBlock) push(buffer);

      // Alt text is useful readable content; aria-label on generic containers
      // often duplicates their descendants and is therefore not substituted.
      if (tag === "IMG") {
        const alt = getAttribute(node, "alt");
        const src = getAttribute(node, "src") || getAttribute(node, "data-src");
        if (alt) own.text += alt;
        if (!alt && src && !src.startsWith("data:")) own.text += "[图片]";
      }

      for (const child of childrenOf(node)) walk(child, own);
      if (isBlock) push(own);
    }

    const rootBuffer = { text: "", code: false, cell: false };
    for (const child of childrenOf(root)) walk(child, rootBuffer);
    push(rootBuffer);

    let output = "";
    for (const block of blocks) {
      if (!output) {
        output = block.text;
      } else {
        output += (block.cell ? "\t" : "\n\n") + block.text;
      }
    }

    // Inline text is already single-spaced. This also handles whitespace-only
    // block boundaries without collapsing intentional newlines inside pre.
    return output.replace(/\n{3,}/g, "\n\n").trim();
  }

  function collectCodeText(root: ExtractNode | null | undefined, doc: Document | null | undefined): string {
    let text = "";
    function walk(node: ExtractNode): void {
      const type = node.nodeType == null ? 1 : node.nodeType;
      if (type === 3 || type === 4) {
        text += node.nodeValue == null ? (node.data || "") : node.nodeValue;
        return;
      }
      if (type !== 1 || isNoise(node) || isHidden(node, doc)) return;
      if (tagOf(node) === "BR") {
        text += "\n";
        return;
      }
      for (const child of childrenOf(node)) walk(child);
    }
    for (const child of childrenOf(root)) walk(child);
    return text;
  }

  function matchingElements<E extends Element = Element>(root: SearchRoot | null | undefined, selector: string): E[] {
    if (!root || typeof root.querySelectorAll !== "function") return [];
    const results: E[] = [];
    const seen = new Set<E>();
    const visitedShadows = new Set<ShadowRoot>();
    const collect = (scope: SearchRoot): void => {
      try {
        for (const el of Array.from(scope.querySelectorAll!<E>(selector))) {
          if (!seen.has(el)) { seen.add(el); results.push(el); }
        }
      } catch (_) { /* Ignore invalid selectors on unusual adapters. */ }
      if (visitedShadows.size >= MAX_SHADOW_ROOTS) return;
      const startNode = (scope as Document).documentElement || scope;
      const stack: ExtractNode[] = Array.from<ExtractNode>((startNode as ExtractNode).childNodes || (startNode as ExtractNode).children || []);
      if ((startNode as ExtractNode).shadowRoot) stack.push(startNode as ExtractNode);
      let scanned = 0;
      while (stack.length && scanned < 2500 && visitedShadows.size < MAX_SHADOW_ROOTS) {
        const node = stack.pop()!;
        scanned += 1;
        if (node.shadowRoot && node.shadowRoot.nodeType === 11 && !visitedShadows.has(node.shadowRoot)) {
          visitedShadows.add(node.shadowRoot);
          collect(node.shadowRoot);
        }
        const kids = node.childNodes || node.children;
        if (kids) {
          for (let index = kids.length - 1; index >= 0; index -= 1) {
            const child = kids[index] as ExtractNode | undefined;
            if (child && (child.nodeType == null || child.nodeType === 1)) stack.push(child);
          }
        }
      }
    };
    collect(root);
    return results;
  }

  function contains(parent: Node | null | undefined, node: Node | null | undefined): boolean {
    for (let current = node; current; current = parentOf(current)) {
      if (current === parent) return true;
    }
    return false;
  }

  function commonParent(elements: Node[]): Node | null {
    if (!elements.length) return null;
    const ancestors = [];
    for (let node: Node | null | undefined = elements[0]; node; node = parentOf(node)) ancestors.push(node);
    return ancestors.find((ancestor) => elements.every((element) => contains(ancestor, element))) || null;
  }

  function hasReadableText(element: Element, doc: Document | null | undefined): boolean {
    return !isHidden(element, doc) && !isNoise(element) && readableLength(element, doc) > 0;
  }

  /** Memoized single-pass readable character count so container scoring stays O(N). */
  function readableLength(element: ExtractNode, doc: Document | null | undefined): number {
    if (extractCache?.textLen.has(element)) return extractCache.textLen.get(element)!;
    const type = element.nodeType == null ? 1 : element.nodeType;
    if (type === 3 || type === 4) {
      const value = String(element.nodeValue == null ? (element.data || "") : element.nodeValue).replace(/\s+/g, "");
      extractCache?.textLen.set(element, value.length);
      return value.length;
    }
    if (type === 1 && (isHidden(element, doc) || isNoise(element))) {
      extractCache?.textLen.set(element, 0);
      return 0;
    }
    let total = 0;
    if (type === 1 && tagOf(element) === "IMG") {
      const alt = getAttribute(element, "alt");
      const src = getAttribute(element, "src") || getAttribute(element, "data-src");
      if (alt) total += alt.replace(/\s+/g, "").length;
      else if (src && !src.startsWith("data:")) total += 4;
    }
    for (const child of childrenOf(element)) {
      total += readableLength(child, doc);
    }
    extractCache?.textLen.set(element, total);
    return total;
  }

  function scoreCandidate(element: Element, doc: Document | null | undefined) {
    const length = readableLength(element, doc);
    if (length < 80) return null;
    const score = length
      + matchingElements(element, "p").length * 45
      + matchingElements(element, "h1,h2,h3,h4").length * 25
      + matchingElements(element, "pre,code,table").length * 30
      + Math.min(40, matchingElements(element, "tr,li,dt").length) * 12;
    return { element, length, score };
  }

  function chooseContainer(doc: Document | null | undefined): ExtractNode | null {
    if (!doc) return null;
    // Docsify renders the article asynchronously inside this root. An empty
    // root is still authoritative: falling back to the surrounding shell would
    // turn the site title and chapter navigation into apparent page content.
    const documentationRoots = matchingElements(doc, "article,main,section,div")
      .filter((element) => String(getAttribute(element, "class") || "").split(/\s+/).includes("markdown-section"))
      .filter((element) => !isHidden(element, doc) && !isNoise(element));
    if (documentationRoots.length) {
      return documentationRoots.sort((left, right) => readableLength(right, doc) - readableLength(left, doc))[0]!;
    }
    const docsifyLoading = matchingElements(doc, "script").some((element) =>
      /(?:^|[/@._-])docsify(?:[/.@_-]|$)/i.test(String(getAttribute(element, "src") || "")));
    if (docsifyLoading) {
      const app = matchingElements(doc, "div,main,section")
        .find((element) => getAttribute(element, "id") === "app");
      if (app) return app;
    }
    for (const tag of ["article", "main"]) {
      const candidates = matchingElements(doc, tag).filter((element) => {
        if (!hasReadableText(element, doc)) return false;
        // A nested landmark does not make an otherwise unique outer article
        // ambiguous; the outer container includes both pieces of content.
        return !matchingElements(doc, tag).some((other) => other !== element && contains(other, element));
      });
      if (candidates.length === 1) return candidates[0]!;
      if (candidates.length > 1) return commonParent(candidates) || doc.body || doc.documentElement;
    }
    // Sites frequently build a lesson reader from generic <div> blocks with a
    // navigation/sidebar nearby. Prefer the densest readable article-like
    // subtree instead of returning the entire document-body shell.
    const candidates = ["section", "div"]
      .flatMap((tag) => matchingElements(doc, tag))
      .filter((element) => !isHidden(element, doc) && !isNoise(element))
      .map((element) => scoreCandidate(element, doc))
      .filter(Boolean)
      .sort((left, right) => right!.score - left!.score);
    if (candidates.length) {
      const best = candidates[0]!;
      if (best.length >= 500) return best.element;
    }
    return doc.body || doc.documentElement || null;
  }

  function hasHiddenOrNoiseAncestor(node: ExtractNode, doc: Document | null | undefined): boolean {
    for (let current = parentOf(node) as ExtractNode | null; current; current = parentOf(current) as ExtractNode | null) {
      if (current.nodeType === 1 && (isHidden(current, doc) || isNoise(current))) return true;
    }
    return false;
  }

  function zIndexOf(element: Element, doc: Document | null | undefined): number {
    let best = 0;
    let current: Node | null = element;
    for (let depth = 0; current && depth < 6; depth += 1, current = parentOf(current)) {
      if (current.nodeType !== 1) continue;
      const style = computedStyleOf(current as ExtractNode, doc);
      if (!style) continue;
      const parsed = Number.parseInt(String(style.zIndex || ""), 10);
      if (Number.isFinite(parsed) && parsed > best) best = parsed;
    }
    return best;
  }

  function modalTitleOf(element: Element, doc: Document | null | undefined): string {
    const explicit = trimmedText(getAttribute(element, "aria-label"), 120);
    if (explicit) return explicit;
    const labelledBy = String(getAttribute(element, "aria-labelledby") || "").split(/\s+/).filter(Boolean);
    if (labelledBy.length && doc) {
      const ids = new Set(labelledBy);
      const label = matchingElements(doc, "h1,h2,h3,h4,div,span,p")
        .find((node) => ids.has(getAttribute(node, "id") || ""));
      if (label) {
        const text = textOf(label, doc, 120);
        if (text) return text;
      }
    }
    const heading = matchingElements(element, "h1,h2,h3,h4")[0];
    if (heading && !isHidden(heading, doc) && !isNoise(heading)) {
      const text = textOf(heading, doc, 120);
      if (text) return text;
    }
    return "";
  }

  function hasScrollableChild(element: Element, doc: Document | null | undefined): boolean {
    const check = (node: ExtractNode) => {
      const sh = Number(node.scrollHeight || 0);
      const ch = Number(node.clientHeight || 0);
      if (!(sh > ch + 40 && ch >= 60)) return false;
      const style = computedStyleOf(node, doc);
      return !style || /auto|scroll|overlay/i.test(String(style.overflowY || style.overflow || ""));
    };
    if (check(element)) return true;
    for (const child of matchingElements(element, "div,section,ul,ol,table").slice(0, 60)) {
      if (check(child)) return true;
    }
    return false;
  }

  function isFixedOverlayDialog(element: Element, doc: Document | null | undefined): boolean {
    const view = doc?.defaultView;
    if (!view || typeof view.getComputedStyle !== "function") return false;
    const tag = tagOf(element);
    if (["HEADER", "NAV", "FOOTER", "ASIDE", "MAIN", "ARTICLE"].includes(tag)) return false;
    const style = computedStyleOf(element, doc);
    if (!style || style.position !== "fixed") return false;
    const zIndex = Number.parseInt(String(style.zIndex || ""), 10);
    const hasBackdrop = Boolean(style.backdropFilter && style.backdropFilter !== "none");
    const rect = typeof element.getBoundingClientRect === "function" ? element.getBoundingClientRect() : null;
    const vw = Number(view.innerWidth || 0);
    const vh = Number(view.innerHeight || 0);
    if (rect && vw > 0 && vh > 0) {
      if (rect.height < 120 && (rect.top <= 24 || rect.bottom >= vh - 24)) return false;
      if (rect.width < 280 && rect.height >= vh * 0.65) return false;
      const coversBackdrop = rect.width >= vw * 0.5 && rect.height >= vh * 0.5;
      const elevatedPanel = Number.isFinite(zIndex) && zIndex >= 10 && rect.width >= 260 && rect.height >= 140;
      return coversBackdrop || elevatedPanel || (hasBackdrop && rect.width >= 240 && rect.height >= 120);
    }
    return (Number.isFinite(zIndex) && zIndex >= 10) || hasBackdrop;
  }

  interface ActiveModalEntry {
    element: Element;
    zIndex: number;
    domOrder: number;
    nestingDepth: number;
    title: string;
    kind: string;
    scrollable: boolean;
  }

  /**
   * Locate visible foreground modals/drawers in stacking order (topmost first).
   * Collapses backdrop-wrapper/card pairs into one layer while preserving truly
   * nested or stacked multi-layer dialogs so users can compare open layers.
   */
  function findActiveModals(doc: Document | null | undefined): ActiveModalEntry[] {
    if (!doc) return [];
    const candidates = matchingElements(doc, "dialog,div,section,aside,article,form");
    const matched: Array<{
      element: Element; length: number; zIndex: number; domOrder: number;
      title: string; kind: string; semantic: boolean; fixed: boolean;
    }> = [];
    for (let index = 0; index < Math.min(candidates.length, 3000); index += 1) {
      const el = candidates[index]!;
      if (el === doc.body || el === doc.documentElement) continue;
      if (isHidden(el, doc) || isNoise(el)) continue;
      const className = String(getAttribute(el, "class") || "");
      const id = String(getAttribute(el, "id") || "");
      const semantic = isSemanticDialog(el);
      const classMatch = MODAL_CLASS_PATTERNS.test(className) || MODAL_CLASS_PATTERNS.test(id);
      const fixed = isFixedOverlayDialog(el, doc);
      if (!semantic && !classMatch && !fixed) continue;
      if (MODAL_NOISE_PATTERNS.test(className) || MODAL_NOISE_PATTERNS.test(id)) continue;
      if (hasHiddenOrNoiseAncestor(el, doc)) continue;
      const length = readableLength(el, doc);
      if (length < 20) continue;
      const kind = /drawer/i.test(`${className} ${id}`) ? "抽屉"
        : semantic ? "弹窗" : fixed ? "浮层" : "弹窗";
      matched.push({
        element: el,
        length,
        zIndex: zIndexOf(el, doc),
        domOrder: index,
        title: modalTitleOf(el, doc),
        kind,
        semantic,
        fixed,
      });
    }
    if (!matched.length) return [];

    const dropped = new Set<Element>();
    for (const outer of matched) {
      if (dropped.has(outer.element)) continue;
      for (const inner of matched) {
        if (inner === outer || dropped.has(inner.element)) continue;
        if (!contains(outer.element, inner.element)) continue;
        const ratio = inner.length / Math.max(1, outer.length);
        if (ratio >= 0.85) {
          inner.zIndex = Math.max(inner.zIndex, outer.zIndex);
          if (!inner.title && outer.title) inner.title = outer.title;
          dropped.add(outer.element);
          break;
        }
        const distinctChildLayer = inner.semantic || inner.fixed
          || (Boolean(inner.title) && inner.title !== outer.title && inner.zIndex > outer.zIndex);
        if (!distinctChildLayer) {
          dropped.add(inner.element);
        }
      }
    }

    const retained = matched.filter((item) => !dropped.has(item.element));
    const entries: ActiveModalEntry[] = retained.map((item) => {
      const nestingDepth = retained.filter((other) => other !== item && contains(other.element, item.element)).length;
      return {
        element: item.element,
        zIndex: item.zIndex,
        domOrder: item.domOrder,
        nestingDepth,
        title: item.title,
        kind: item.kind,
        scrollable: hasScrollableChild(item.element, doc),
      };
    });

    entries.sort((left, right) =>
      (right.zIndex - left.zIndex)
      || (right.nestingDepth - left.nestingDepth)
      || (right.domOrder - left.domOrder));
    return entries.slice(0, MAX_ACTIVE_MODALS);
  }

  function nearestAncestor(node: Node | null | undefined, container: Node | null | undefined, predicate: (node: Node) => boolean): Node | null {
    for (let current = parentOf(node); current && current !== container; current = parentOf(current)) {
      if (predicate(current)) return current;
    }
    return null;
  }

  function resolvePageUrl(value: unknown, doc: Document | null | undefined): string {
    const source = String(value || "").trim();
    if (!source || source.startsWith("data:")) return "";
    try {
      return new URL(source, doc?.location?.href || "").href.slice(0, 500);
    } catch {
      return source.slice(0, 500);
    }
  }

  function trimmedText(value: unknown, limit: number = TEXT_LIMITS.label): string {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
  }

  function numericAttribute(node: ExtractNode, name: string): number {
    const value = Number.parseInt(getAttribute(node, name)!, 10);
    return Number.isFinite(value) && value > 0 ? value : 1;
  }

  function textOf(node: ExtractNode | null | undefined, doc: Document | null | undefined, limit: number = TEXT_LIMITS.label): string {
    return trimmedText(node ? collectText(node, doc) : "", limit);
  }

  function accessibleName(node: ExtractNode, doc: Document | null | undefined, limit: number = TEXT_LIMITS.label): string {
    const labelledBy = String(getAttribute(node, "aria-labelledby") || "")
      .split(/\s+/)
      .filter(Boolean);
    if (labelledBy.length) {
      const ids = new Set(labelledBy);
      const labels = matchingElements(doc || node.ownerDocument, "[id]")
        .filter((item) => ids.has(getAttribute(item, "id")!))
        .map((item) => textOf(item, doc, limit));
      const joined = trimmedText(labels.join(" "), limit);
      if (joined) return joined;
    }

    const ariaLabel = trimmedText(getAttribute(node, "aria-label"), limit);
    if (ariaLabel) return ariaLabel;

    const tag = tagOf(node);
    if (tag === "IMG" || tag === "AREA" || tag === "INPUT") {
      const alt = trimmedText(getAttribute(node, "alt"), limit);
      if (alt) return alt;
    }
    if (tag === "INPUT") {
      const value = getAttribute(node, "type");
      if (String(value || "").toLowerCase() === "submit") {
        const submitted = trimmedText(getAttribute(node, "value"), limit);
        if (submitted) return submitted;
      }
    }
    if (["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(tag)) {
      const id = trimmedText(getAttribute(node, "id"), 120);
      if (id) {
        const label = matchingElements(doc, "label[for]")
          .find((item) => getAttribute(item, "for") === id);
        const labelText = label ? textOf(label, doc, limit) : "";
        if (labelText) return labelText;
      }
      const wrappingLabel = nearestAncestor(node, null, (item) => tagOf(item) === "LABEL");
      if (wrappingLabel) {
        const labelText = textOf(wrappingLabel, doc, limit);
        if (labelText) return labelText;
      }
    }
    const title = trimmedText(getAttribute(node, "title"), limit);
    return title || textOf(node, doc, limit);
  }

  function roleOf(node: ExtractNode): string {
    const explicit = trimmedText(getAttribute(node, "role"), 80).toLowerCase().split(/\s+/)[0];
    return explicit || NATIVE_LANDMARK_ROLES[tagOf(node) as keyof typeof NATIVE_LANDMARK_ROLES] || "";
  }

  function hasAccessibleName(node: ExtractNode): boolean {
    return Boolean(
      trimmedText(getAttribute(node, "aria-label"), 80) ||
      trimmedText(getAttribute(node, "aria-labelledby"), 80) ||
      trimmedText(getAttribute(node, "title"), 80),
    );
  }

  function normalizeLimits(options?: UnkExtractPageOptions | null): StructureLimits {
    const raw = options && typeof options === "object" ? (options.limits || options) : {};
    const limits = {} as StructureLimits;
    for (const [name, fallback] of (Object.entries(DEFAULT_STRUCTURE_LIMITS) as [UnkStructureLimit, number][])) {
      const number = Number(raw[name]);
      limits[name] = Number.isFinite(number)
        ? Math.max(0, Math.floor(number))
        : fallback;
    }
    return limits;
  }

  function normalizeExtractOptions(budgetOrOptions?: number | UnkExtractPageOptions | null): ReturnType<UnkContentExtractor['normalizeExtractOptions']> {
    if (budgetOrOptions && typeof budgetOrOptions === "object") {
      return {
        budget: normalizeBudget(budgetOrOptions.maxBudget ?? budgetOrOptions.budget),
        includeStructure: Boolean(budgetOrOptions.includeStructure || budgetOrOptions.structure),
        includeAnchors: Boolean(budgetOrOptions.includeAnchors),
        includeLinks: budgetOrOptions.includeLinks !== false,
        limits: normalizeLimits(budgetOrOptions.limits ? { limits: budgetOrOptions.limits } : budgetOrOptions),
      };
    }
    return {
      budget: normalizeBudget(budgetOrOptions),
      includeStructure: false,
      includeAnchors: false,
      includeLinks: true,
      limits: normalizeLimits(),
    };
  }

  function isTableNode(node: ExtractNode): boolean {
    if (tagOf(node) === "TABLE") return true;
    return ARIA_TABLE_ROLES.has(roleOf(node));
  }

  function tableRows(table: ExtractNode): ExtractNode[] {
    if (tagOf(table) === "TABLE") {
      const rows = [];
      for (const child of childrenOf(table)) {
        if (tagOf(child) === "TR") rows.push(child);
        if (["THEAD", "TBODY", "TFOOT"].includes(tagOf(child))) {
          rows.push(...childrenOf(child).filter((node) => tagOf(node) === "TR"));
        }
      }
      return rows.length ? rows : matchingElements(table, "tr");
    }
    const rows: ExtractNode[] = [];
    const stack = childrenOf(table).reverse();
    let visited = 0;
    while (stack.length && visited < 4000) {
      const node = stack.pop()!;
      visited += 1;
      if (node.nodeType !== 1) continue;
      if (node !== table && isTableNode(node)) continue;
      const role = roleOf(node);
      if (tagOf(node) === "TR" || role === "row") {
        rows.push(node);
        continue;
      }
      stack.push(...childrenOf(node).reverse());
    }
    return rows;
  }

  function tableCells(row: ExtractNode): ExtractNode[] {
    const direct = Array.from<ExtractNode>(row?.children || row?.childNodes || [])
      .filter((node) => ["TD", "TH"].includes(tagOf(node)) || ARIA_CELL_ROLES.has(roleOf(node)));
    if (direct.length) return direct;
    const cells: ExtractNode[] = [];
    const stack = childrenOf(row).reverse();
    let visited = 0;
    while (stack.length && visited < 400) {
      const node = stack.pop()!;
      visited += 1;
      if (node.nodeType !== 1) continue;
      if (["TD", "TH"].includes(tagOf(node)) || ARIA_CELL_ROLES.has(roleOf(node))) {
        cells.push(node);
        continue;
      }
      stack.push(...childrenOf(node).reverse());
    }
    return cells;
  }

  function collectTable(table: ExtractNode, doc: Document | null | undefined, limits: StructureLimits): Omit<UnkExtractedStructure['tables'][number], 'section'> {
    const captionNode = tagOf(table) === "TABLE" ? matchingElements(table, "caption")[0] : undefined;
    const ariaCaption = !captionNode ? trimmedText(getAttribute(table, "aria-label"), TEXT_LIMITS.caption) : "";
    const output: Omit<UnkExtractedStructure['tables'][number], 'section'> = {
      caption: captionNode ? textOf(captionNode, doc, TEXT_LIMITS.caption) : ariaCaption,
      headers: [],
      rows: [],
      rowCount: 0,
      truncated: false,
    };
    const allRows = tableRows(table);
    output.rowCount = allRows.length;
    const headerSet = new Set<string>();

    for (const [rowIndex, row] of allRows.slice(0, limits.rowsPerTable).entries()) {
      const cells: UnkExtractedTableCell[] = [];
      const sourceCells = tableCells(row);
      for (const [cellIndex, cell] of sourceCells.slice(0, limits.cellsPerRow).entries()) {
        const header = tagOf(cell) === "TH" || ARIA_HEADER_CELL_ROLES.has(roleOf(cell));
        const text = textOf(cell, doc, TEXT_LIMITS.cell);
        const cellOutput: UnkExtractedTableCell = {
          text,
          column: cellIndex,
          row: rowIndex,
          header,
        };
        const colspan = numericAttribute(cell, "colspan");
        const rowspan = numericAttribute(cell, "rowspan");
        if (colspan > 1) cellOutput.colspan = colspan;
        if (rowspan > 1) cellOutput.rowspan = rowspan;
        if (header) {
          cellOutput.scope = trimmedText(getAttribute(cell, "scope"), 20) || "auto";
          if (text) headerSet.add(text);
        }
        cells.push(cellOutput);
      }
      if (sourceCells.length > limits.cellsPerRow) output.truncated = true;
      output.rows.push(cells);
    }
    if (allRows.length > limits.rowsPerTable) output.truncated = true;
    output.headers = Array.from(headerSet).slice(0, limits.cellsPerRow);
    return output;
  }

  function formField(node: ExtractNode, doc: Document | null | undefined): UnkExtractedFormField {
    const tag = tagOf(node).toLowerCase();
    const field: UnkExtractedFormField = {
      tag,
      type: trimmedText(getAttribute(node, "type"), 40).toLowerCase() || (tag === "button" ? "button" : ""),
      name: trimmedText(getAttribute(node, "name"), 100),
      label: accessibleName(node, doc),
      required: getAttribute(node, "required") != null || getAttribute(node, "aria-required") === "true",
      disabled: getAttribute(node, "disabled") != null || getAttribute(node, "aria-disabled") === "true",
    };
    const role = roleOf(node);
    if (CHECKABLE_ROLES.has(role) || SELECTABLE_ROLES.has(role)) field.role = role;
    // Live choice properties are public control states, not input values. The
    // checked/selected HTML attributes describe defaults and may now be stale.
    if (tag === "input" && ["checkbox", "radio"].includes(field.type)) {
      if (field.type === "checkbox" && node.indeterminate === true) field.checked = "mixed";
      else if (typeof node.checked === "boolean") field.checked = node.checked;
    } else if (!FORM_FIELD_TAGS.has(tagOf(node)) || tag === "button") {
      const checked = getAttribute(node, "aria-checked");
      const selected = getAttribute(node, "aria-selected");
      if (CHECKABLE_ROLES.has(role) && (["true", "false"].includes(checked!)
          || checked === "mixed" && ["checkbox", "menuitemcheckbox"].includes(role))) {
        field.checked = checked === "mixed" ? "mixed" : checked === "true";
      }
      if (SELECTABLE_ROLES.has(role) && ["true", "false"].includes(selected!)) field.selected = selected === "true";
    }
    const options = [];
    if (tag === "select") {
      const allOptions = matchingElements<HTMLOptionElement>(node, "option");
      const selectedOptions = [];
      let selectionKnown = allOptions.length <= 40;
      for (const option of allOptions.slice(0, 40)) {
        if (isEditableNode(option)) { selectionKnown = false; continue; }
        // OPTION is excluded from the article traversal; read its label text
        // explicitly without consulting option.value or select.value.
        const label = trimmedText(getAttribute(option, "label"), 120)
          || trimmedText(collectText({ childNodes: childrenOf(option) } as unknown as ExtractNode, doc), 120);
        if (label) options.push(label);
        if (typeof option.selected !== "boolean") selectionKnown = false;
        if (option.selected === true && label) selectedOptions.push(label);
        if (option.selected === true && !label) selectionKnown = false;
      }
      field.selectedOptions = selectedOptions;
      field.selectionKnown = selectionKnown;
      if (allOptions.length > 40) field.selectionTruncated = true;
    }
    if (options.length) field.options = options;
    return field;
  }

  function collectForm(form: ExtractNode, doc: Document | null | undefined, limits: StructureLimits): Omit<UnkExtractedStructure['forms'][number], 'section'> {
    const fields: UnkExtractedFormField[] = [];
    const pending = childrenOf(form).reverse();
    let visited = 0;
    while (pending.length && visited < limits.nodes && fields.length < limits.fieldsPerForm) {
      const node = pending.pop()!;
      visited += 1;
      if (node.nodeType !== 1 || isHidden(node, doc)) continue;
      const tag = tagOf(node);
      const native = FORM_FIELD_TAGS.has(tag);
      // Skip editable/hidden subtrees even when controls are nested inside them.
      if ((!native && isNoise(node)) || isEditableNode(node)) continue;
      if (native || isChoiceControl(node)) fields.push(formField(node, doc));
      if (native && tag !== "BUTTON") continue;
      pending.push(...childrenOf(node).reverse());
    }
    return {
      label: accessibleName(form, doc),
      action: resolvePageUrl(getAttribute(form, "action"), doc),
      method: trimmedText(getAttribute(form, "method"), 20).toLowerCase() || "get",
      fields,
      ...(pending.length ? { truncated: true } : {}),
    };
  }

  function isEditableNode(node: ExtractNode): boolean {
    const editable = getAttribute(node, "contenteditable");
    return node.isContentEditable === true
      || (editable != null && String(editable).toLowerCase() !== "false")
      || (tagOf(node) !== "SELECT" && ["textbox", "searchbox", "combobox"].includes(roleOf(node)));
  }

  function isChoiceControl(node: ExtractNode): boolean {
    const tag = tagOf(node);
    if (tag === "SELECT") return true;
    if (tag === "INPUT") return ["checkbox", "radio"].includes(String(getAttribute(node, "type") || "").toLowerCase());
    return CHECKABLE_ROLES.has(roleOf(node)) || SELECTABLE_ROLES.has(roleOf(node));
  }

  function collectSemanticStructure(container: ExtractNode | null | undefined, doc: Document | null | undefined, inputLimits?: Partial<StructureLimits>): UnkExtractedStructure {
    const limits = normalizeLimits({ limits: inputLimits });
    const output: UnkExtractedStructure = {
      landmarks: [],
      headings: [],
      links: [],
      tables: [],
      forms: [],
      figures: [],
    };
    if (!container) return output;

    // Document-order DFS. Heading state is intentionally shared across
    // siblings: a heading opens a section for every following node until a
    // heading of the same or a higher level replaces it.
    const headingLevels: ExtractedHeading[] = [];
    let headingPath: string[] = [];
    let ungroupedChoices: UnkExtractedStructure['forms'][number] | null = null;
    const pending = [container];
    let visited = 0;
    while (pending.length && visited < limits.nodes) {
      const node = pending.pop()!;
      visited += 1;
      const type = node.nodeType == null ? 1 : node.nodeType;
      if (type !== 1) continue;
      const tag = tagOf(node);
      const hidden = isHidden(node, doc);
      // Configuration UIs often have semantic controls outside a <form>.
      // Reuse the bounded form index so frame merging retains their states.
      if (!hidden && isChoiceControl(node) && !isEditableNode(node)
          && !nearestAncestor(node, container, item => tagOf(item) === "FORM")) {
        if (!ungroupedChoices && output.forms.length < limits.forms) {
          ungroupedChoices = { label: "页面选项（表单外）", fields: [], section: [] };
          output.forms.push(ungroupedChoices);
        }
        if (ungroupedChoices && ungroupedChoices.fields.length < limits.fieldsPerForm) {
          ungroupedChoices.fields.push({ ...formField(node, doc), section: headingPath.slice(-3) });
        } else if (ungroupedChoices) ungroupedChoices.truncated = true;
      }
      if (hidden || (isNoise(node) && !["NAV", "SVG", "CANVAS"].includes(tag))) continue;
      const section = headingPath.slice(-3);

      if (isTableNode(node) && output.tables.length < limits.tables) {
        output.tables.push({ ...collectTable(node, doc, limits), section });
      }
      if (tag === "FORM" && output.forms.length < limits.forms) {
        output.forms.push({ ...collectForm(node, doc, limits), section });
      }
      if (output.figures.length < limits.figures && ["IMG", "CANVAS", "SVG"].includes(tag)) {
        const figure = describePageFigure(node, container, doc, section);
        if (figure) output.figures.push({ ...figure, index: output.figures.length });
      } else if (output.figures.length < limits.figures && tag === "FIGURE" && !matchingElements(node, "img,canvas,svg").length) {
        output.figures.push({ index: output.figures.length, type: "figure", section,
          title: trimmedText(getAttribute(node, "aria-label") || getAttribute(node, "title")),
          caption: figureCaption(node, container, doc), figureText: textOf(node, doc, TEXT_LIMITS.caption) });
      }

      const role = roleOf(node);
      if (LANDMARK_ROLES.has(role) && (!["region", "form"].includes(role) || hasAccessibleName(node))) {
        const landmark = {
          role,
          tag: tag.toLowerCase(),
          label: accessibleName(node, doc),
        };
        if (output.landmarks.length < limits.landmarks) output.landmarks.push(landmark);
      }

      if (/^H[1-6]$/.test(tag) && output.headings.length < limits.headings) {
        const heading: ExtractedHeading = {
          level: Number(tag.slice(1)),
          text: textOf(node, doc, TEXT_LIMITS.heading),
        };
        if (heading.text) {
          while (headingLevels.length && headingLevels.at(-1)!.level >= heading.level) {
            headingLevels.pop();
          }
          headingLevels.push({ level: heading.level, text: heading.text });
          headingPath = headingLevels.map((item) => item.text).slice(-3);
          heading.section = headingPath.slice(0, -1);
          output.headings.push(heading);
        }
      }

      if ((tag === "A" || tag === "AREA") && output.links.length < limits.links) {
        const href = resolvePageUrl(getAttribute(node, "href"), doc);
        if (href) {
          output.links.push({
            text: accessibleName(node, doc, TEXT_LIMITS.link),
            href,
            title: trimmedText(getAttribute(node, "title"), TEXT_LIMITS.label),
            section,
          });
        }
      }

      const children = childrenOf(node);
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const childType = children[index]!.nodeType;
        if (childType == null || childType === 1) pending.push(children[index]!);
      }
    }

    output.truncated = {
      visited: visited >= limits.nodes && pending.length > 0,
      landmarks: output.landmarks.length >= limits.landmarks,
      headings: output.headings.length >= limits.headings,
      links: output.links.length >= limits.links,
      tables: output.tables.length >= limits.tables,
      forms: output.forms.length >= limits.forms,
      figures: output.figures.length >= limits.figures,
    };
    return output;
  }

  function figureCaption(node: ExtractNode, container: ExtractNode | null | undefined, doc: Document | null | undefined): string {
    const figure = tagOf(node) === "FIGURE" ? node : nearestAncestor(node, container, (element) =>
      tagOf(element) === "FIGURE" || tagOf(element) === "FIELDSET");
    if (!figure) return "";
    const caption = matchingElements(figure as ExtractNode, "figcaption")[0];
    const text = caption ? collectText(caption, doc) : collectText(figure, doc);
    return text.replace(/\s+/g, " ").trim().slice(0, 500);
  }

  const FIGURE_ATTRIBUTE = "data-unk-figure-id";
  const FIGURE_DECORATION = /(?:^|[^a-z0-9])(?:avatar\d*|useravatar|profile[-_ ]?(?:pic|photo|image)|gravatar|favicon|emoji|icons?|logo|sprite|tracking[-_ ]?pixel)(?:$|[^a-z0-9])/i;

  function imageSource(node: ExtractNode, doc: Document | null | undefined): string {
    const raw = (node as HTMLImageElement).currentSrc || getAttribute(node, "currentSrc") || getAttribute(node, "src") || getAttribute(node, "data-src");
    if (!raw) return "";
    try { return new URL(raw, doc?.baseURI || doc?.location?.href).href; } catch { return ""; }
  }

  function decorativeFigure(node: ExtractNode, boundary: Node | null | undefined): boolean {
    let ancestor: Node | null = node;
    for (let depth = 0; ancestor && ancestor !== boundary && depth < 5; depth += 1, ancestor = ancestor.parentNode) {
      const labels = ["class", "id", "data-testid", "role"].map(name => getAttribute(ancestor!, name)).join(" ");
      if (FIGURE_DECORATION.test(labels) || getAttribute(ancestor, "role") === "presentation") return true;
    }
    return false;
  }

  function figureDimensions(node: ExtractNode, tag: string, rect: DOMRect | undefined) {
    const image = node as HTMLImageElement;
    const native = tag === "IMG" ? { width: image.naturalWidth, height: image.naturalHeight }
      : tag === "CANVAS" ? { width: (node as HTMLCanvasElement).width, height: (node as HTMLCanvasElement).height }
        : tag === "SVG" && !rect?.width ? (node as SVGSVGElement).viewBox?.baseVal : undefined;
    const width = native?.width || rect?.width || Number(getAttribute(node, "width"));
    const height = native?.height || rect?.height || Number(getAttribute(node, "height"));
    return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
      ? { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) } : undefined;
  }

  function figureIdFor(node: ExtractNode, source: string): string {
    const element = node as Element;
    if (typeof element.setAttribute !== "function" || !element.isConnected) return "";
    let record = figureIndex.elements.get(node);
    if (!record || record.source !== source) {
      record = { id: `figure-${figureIndex.prefix}-${++figureIndex.sequence}`, source };
      figureIndex.elements.set(node, record);
    }
    if (element.getAttribute(FIGURE_ATTRIBUTE) !== record.id) element.setAttribute(FIGURE_ATTRIBUTE, record.id);
    figureIndex.ids.delete(record.id);
    figureIndex.ids.set(record.id, new WeakRef(element));
    if (figureIndex.ids.size > 240) figureIndex.ids.delete(figureIndex.ids.keys().next().value!);
    return record.id;
  }

  function findPageFigure(doc: Document, id: string): Element | null {
    const element = figureIndex.ids.get(id)?.deref();
    if (!element?.isConnected || element.ownerDocument !== doc || element.getAttribute(FIGURE_ATTRIBUTE) !== id
      || isHidden(element, doc) || decorativeFigure(element, doc.body)) return null;
    const bounds = element.getBoundingClientRect();
    if (bounds.width < 1 || bounds.height < 1) return null;
    const record = figureIndex.elements.get(element);
    if (record?.id !== id || (tagOf(element) === "IMG" && imageSource(element, doc) !== record.source)) return null;
    return element;
  }

  function describePageFigure(node: ExtractNode, container: ExtractNode, doc: Document | null | undefined, section: string[]): ExtractedFigure | null {
    const tag = tagOf(node);
    const rect = node.getBoundingClientRect?.();
    if (rect && (!rect.width || !rect.height)) return null;
    const dimensions = figureDimensions(node, tag, rect);
    const source = tag === "IMG" ? imageSource(node, doc) : "";
    const threshold = tag === "IMG" ? 120 : 48;
    if (decorativeFigure(node, container) || (dimensions && dimensions.width < threshold && dimensions.height < threshold)) return null;
    const figureId = figureIdFor(node, source);
    const view = doc?.defaultView;
    const vv = view?.visualViewport;
    const left = vv?.offsetLeft || 0, top = vv?.offsetTop || 0;
    const inViewport = rect && view?.innerWidth && view.innerHeight
      ? rect.right > left && rect.bottom > top && rect.left < left + (vv?.width || view.innerWidth)
        && rect.top < top + (vv?.height || view.innerHeight)
      : undefined;
    const svgTitle = tag === "SVG" ? matchingElements(node, "title")[0] : undefined;
    const nearby = nearestAncestor(node, container, element => ["FIGURE", "P", "LI", "SECTION", "DIV"].includes(tagOf(element)));
    const safeSource = source.length <= 2048 && /^(?:https?:\/\/|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i.test(source) ? source : "";
    return { type: tag.toLowerCase(), section, caption: figureCaption(node, container, doc),
      title: (svgTitle ? textOf(svgTitle, doc) : "") || trimmedText(getAttribute(node, "aria-label") || getAttribute(node, "title")),
      ...(tag === "IMG" ? { alt: trimmedText(getAttribute(node, "alt")), src: safeSource } : {}),
      nearby: nearby ? textOf(nearby, doc, 600) : "", ...dimensions, ...(figureId ? { figureId } : {}),
      ...(typeof inViewport === "boolean" ? { inViewport } : {}) };
  }

  /**
   * Build a lightweight reading outline and figure index. This deliberately
   * captures metadata, not pixels: the model can locate and reason about a
   * figure, while the UI tells it to request a real screenshot when visual
   * judgement is required.
   */
  function collectStructure(container: ExtractNode | null | undefined, doc: Document | null | undefined): Pick<UnkExtractedPage, 'sections' | 'figures'> {
    if (!container) return { sections: [], figures: [] };
    const sections: ExtractedHeading[] = [];
    const figures: ExtractedFigure[] = [];
    const headingStack: ExtractedHeading[] = [];

    function sectionPath() {
      return headingStack.map((item) => item.text).filter(Boolean).slice(-3);
    }

    function walk(node: ExtractNode): void {
      const type = node.nodeType == null ? 1 : node.nodeType;
      if (type !== 1 || isHidden(node, doc)) return;
      const tag = tagOf(node);
      if (isNoise(node) && !["SVG", "CANVAS"].includes(tag)) return;

      if (/^H[1-4]$/.test(tag)) {
        const text = collectText(node, doc).replace(/\s+/g, " ").trim().slice(0, 180);
        if (text) {
          const level = Number(tag.slice(1));
          while (headingStack.length && headingStack.at(-1)!.level >= level) headingStack.pop();
          headingStack.push({ level, text });
          if (sections.length < 120) sections.push({ level, text });
        }
      }

      if (figures.length < 80 && (tag === "IMG" || tag === "CANVAS" || tag === "SVG")) {
        const figure = describePageFigure(node, container!, doc, sectionPath());
        if (figure) figures.push(figure);
      }

      for (const child of childrenOf(node)) walk(child);
    }

    walk(container);
    return { sections, figures };
  }

  function normalizeBudget(value: unknown): number {
    if (value === undefined) return DEFAULT_BUDGET;
    const budget = Number(value);
    return Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : DEFAULT_BUDGET;
  }

  function truncateText(text: string, budget: number): { text: string; truncated: boolean } {
    if (text.length <= budget) return { text, truncated: false };
    if (budget === 0) return { text: "", truncated: true };
    if (budget <= TRUNCATION_MARKER.length) {
      return { text: TRUNCATION_MARKER.trim().slice(0, budget), truncated: true };
    }

    const available = budget - TRUNCATION_MARKER.length;
    const headLength = Math.ceil(available / 2);
    const tailLength = Math.floor(available / 2);
    return {
      text: text.slice(0, headLength) + TRUNCATION_MARKER + text.slice(text.length - tailLength),
      truncated: true,
    };
  }

  function numberOr(value: unknown, fallback: number): number {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : fallback;
  }

  function namedError(name: string, message: string): Error {
    const error = new Error(message);
    error.name = name;
    return error;
  }

  function delayOrAbort(ms: number, signal: AbortSignal | undefined, interrupted: LazyInterrupt | undefined): Promise<void> {
    if (!ms) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted || interrupted?.isSet?.()) {
        reject(namedError("AbortError", "懒加载材料化已取消。"));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener?.("abort", onAbort);
        interrupted?.removeListener?.(onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer!);
        signal?.removeEventListener?.("abort", onAbort);
        interrupted?.removeListener?.(onAbort);
        reject(namedError("AbortError", "懒加载材料化已取消。"));
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });
      interrupted?.addListener?.(onAbort);
    });
  }

  /**
   * Read-only lazy-load materialization. It only scrolls and restores the
   * original position; it never clicks, types, focuses, or mutates content.
   */
  async function materializeLazyContent(input: LazyInput = {}): ReturnType<UnkContentPageStructure['materializeLazyContent']> {
    const view = input.window || (typeof window !== "undefined" ? window : null);
    const doc = input.document || view?.document ||
      (typeof document !== "undefined" ? document : null);
    const externalSignal = input.signal || null;
    const timeoutMs = numberOr(input.timeoutMs, LAZY_TIMEOUT_MS);
    const stepDelayMs = Math.min(
      numberOr(input.stepDelayMs, 80),
      MAX_LAZY_STEP_DELAY_MS,
    );
    const maxSteps = Math.max(1, Math.min(
      MAX_LAZY_STEPS,
      Math.floor(numberOr(input.maxSteps, 8)),
    ));
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let interruption: Error | null = null;
    const interruptListeners = new Set<() => void>();
    const notifyInterruption = () => {
      for (const listener of interruptListeners) listener();
    };
    const interrupted: LazyInterrupt = {
      addListener(listener) { interruptListeners.add(listener); },
      removeListener(listener) { interruptListeners.delete(listener); },
      isSet() { return Boolean(interruption); },
    };
    const onExternalAbort = () => {
      controller?.abort();
      if (interruption) return;
      interruption = namedError("AbortError", "懒加载材料化已取消。");
      notifyInterruption();
    };
    const onControllerAbort = () => {
      if (!interruption) {
        interruption = namedError("AbortError", "懒加载材料化已取消。");
        notifyInterruption();
      }
    };
    externalSignal?.addEventListener?.("abort", onExternalAbort, { once: true });
    controller?.signal.removeEventListener?.("abort", onControllerAbort);
    controller?.signal.addEventListener?.("abort", onControllerAbort, { once: true });
    if (externalSignal?.aborted) onExternalAbort();
    if (!externalSignal && controller?.signal.aborted) onControllerAbort();
    timer = setTimeout(() => {
      controller?.abort();
      interruption = namedError("TimeoutError", "懒加载材料化超时。");
      notifyInterruption();
    }, timeoutMs);

    const scrollingElement = doc?.scrollingElement || doc?.documentElement || doc?.body;
    const root = doc?.documentElement;
    const body = doc?.body;
    const original = {
      x: numberOr(view?.scrollX ?? doc?.defaultView?.scrollX, 0),
      y: numberOr(view?.scrollY ?? doc?.defaultView?.scrollY, 0),
    };
    const documentOriginal = {
      x: numberOr(scrollingElement?.scrollLeft, 0),
      y: numberOr(scrollingElement?.scrollTop, 0),
    };
    const viewportHeight = numberOr(
      view?.innerHeight ?? doc?.defaultView?.innerHeight,
      800,
    );
    const totalHeight = Math.max(
      numberOr(root?.scrollHeight, 0),
      numberOr(body?.scrollHeight, 0),
      numberOr(scrollingElement?.scrollHeight, 0),
      viewportHeight,
    );
    const bottom = Math.max(0, totalHeight - viewportHeight);
    const positions: number[] = [];
    for (let index = 0; index < maxSteps; index += 1) {
      const y = Math.min(
        bottom,
        Math.round(index * Math.max(1, viewportHeight * 0.85)),
      );
      if (!positions.includes(y)) positions.push(y);
    }
    if (!positions.includes(bottom)) positions.push(bottom);

    function restore() {
      try {
        if (typeof view?.scrollTo === "function") {
          view.scrollTo({ top: original.y, left: original.x, behavior: "auto" });
        } else if (scrollingElement) {
          scrollingElement.scrollTop = documentOriginal.y;
          scrollingElement.scrollLeft = documentOriginal.x;
          if (body && body !== scrollingElement) {
            body.scrollTop = documentOriginal.y;
            body.scrollLeft = documentOriginal.x;
          }
        }
      } catch (_) {
        // Navigation or a detached document can make restoration impossible.
      }
    }

    const run = (async () => {
      try {
        for (const top of positions) {
          if (interruption) throw interruption;
          if (typeof view?.scrollTo === "function") {
            view.scrollTo({ top, left: original.x, behavior: "auto" });
          } else if (scrollingElement) {
            scrollingElement.scrollTop = top;
            scrollingElement.scrollLeft = original.x;
          }
          await delayOrAbort(stepDelayMs, controller?.signal, interrupted);
          if (interruption) throw interruption;
        }
        return { steps: positions.length, positions, restored: true };
      } finally {
        restore();
        clearTimeout(timer!);
        externalSignal?.removeEventListener?.("abort", onExternalAbort);
      }
    })();

    try {
      return await run;
    } catch (error) {
      if (interruption) throw interruption;
      throw error;
    }
  }

  const COMMENT_PAGE_URL_RE = /^https?:\/\/(?:[^/]*\.)?(?:bilibili\.com\/video\/|youtube\.com\/watch|youtu\.be\/|x\.com\/|twitter\.com\/|reddit\.com\/|zhihu\.com\/|v2ex\.com\/t\/|news\.ycombinator\.com\/item|github\.com\/[^/]+\/[^/]+\/(?:issues|pull|discussions)\/)/i;

  function rectIntersectsViewport(rect: DOMRectReadOnly | null | undefined, view: Window | null | undefined): boolean {
    if (!rect || !(rect.width > 0 && rect.height > 0)) return false;
    const vh = Number(view?.innerHeight || 0);
    const vw = Number(view?.innerWidth || 0);
    if (vh <= 0) return true;
    const horizOk = vw <= 0 || (rect.right > 0 && rect.left < vw);
    return rect.bottom > 0 && rect.top < vh && horizOk;
  }

  function collectVideoPlayerContext(doc: Document | null | undefined): UnkExtractedPage['videoPlayer'] | null {
    if (!doc) return null;
    const view = doc.defaultView;
    const videos = matchingElements<HTMLVideoElement>(doc, "video");
    let primary: HTMLVideoElement | null = null;
    let primaryArea = 0;
    let primaryInViewport = false;
    for (const video of videos) {
      if (!video || video.isConnected === false || isHidden(video, doc)) continue;
      if (typeof video.getBoundingClientRect === "function") {
        const rect = video.getBoundingClientRect();
        if (!rect || rect.width < 200 || rect.height < 120) continue;
        const area = rect.width * rect.height;
        const visible = rectIntersectsViewport(rect, view);
        if (!primary || (visible && !primaryInViewport) || (visible === primaryInViewport && area > primaryArea)) {
          primary = video;
          primaryArea = area;
          primaryInViewport = visible;
        }
      } else if (Number(video.duration) > 0 || Number(video.currentTime) > 0
        || Number(video.readyState) > 0 || video.src || video.currentSrc) {
        primary = video;
        primaryInViewport = true;
        break;
      }
    }
    if (!primary) return null;

    let chapter = "";
    const chapterCandidates = matchingElements(
      doc,
      ".ytp-chapter-title-content, .bpx-player-ctrl-viewpoint, [class*='chapter-title'], [data-chapter-active='true']",
    );
    for (const node of chapterCandidates) {
      if (!node || isHidden(node, doc)) continue;
      const text = trimmedText(collectText(node, doc), 160);
      if (text) { chapter = text; break; }
    }

    const subtitleLines = [];
    const seenSubtitles = new Set();
    let subtitlesTruncated = false;
    let subtitleChars = 0;
    const subtitleNodes = matchingElements(
      doc,
      ".bpx-player-subtitle-panel-text, .ytd-transcript-segment-renderer, [class*='subtitle-list'], [class*='transcript-segment']",
    );
    for (const node of subtitleNodes) {
      if (!node || isHidden(node, doc)) continue;
      const line = trimmedText(collectText(node, doc), 300);
      if (!line || seenSubtitles.has(line)) continue;
      if (subtitleChars + line.length + 1 > 2000) {
        subtitlesTruncated = true;
        break;
      }
      seenSubtitles.add(line);
      subtitleLines.push(line);
      subtitleChars += line.length + 1;
    }

    const descriptionLinks = [];
    const seenHrefs = new Set();
    const descLinks = matchingElements(
      doc,
      "#v_desc a, .video-desc-container a, #description-inner a, [class*='video-desc'] a",
    );
    for (const link of descLinks) {
      if (!link || isHidden(link, doc)) continue;
      const href = resolvePageUrl(getAttribute(link, "href"), doc);
      if (!/^https?:\/\//i.test(href) || seenHrefs.has(href)) continue;
      seenHrefs.add(href);
      descriptionLinks.push({
        text: trimmedText(collectText(link, doc), 120) || href,
        href,
      });
      if (descriptionLinks.length >= 12) break;
    }

    const currentTime = Number.isFinite(Number(primary.currentTime)) ? Math.max(0, Math.floor(Number(primary.currentTime))) : 0;
    const duration = Number.isFinite(Number(primary.duration)) && Number(primary.duration) > 0 ? Math.floor(Number(primary.duration)) : 0;
    const playbackRate = Number.isFinite(Number(primary.playbackRate)) && Number(primary.playbackRate) > 0
      ? Number(primary.playbackRate) : 1;
    return {
      currentTime,
      duration,
      paused: Boolean(primary.paused),
      playbackRate,
      inViewport: primaryInViewport,
      ...(chapter ? { chapter } : {}),
      ...(subtitleLines.length ? { subtitles: subtitleLines.join("\n"), subtitlesTruncated } : {}),
      ...(descriptionLinks.length ? { descriptionLinks } : {}),
    };
  }

  function collectViewportSlice(container: ExtractNode | null | undefined, doc: Document | null | undefined, bodyText: string, bodyTruncated: boolean): UnkExtractedPage['viewportSlice'] | null {
    const view = doc?.defaultView;
    const viewportHeight = Number(view?.innerHeight || 0);
    if (!container || viewportHeight <= 0) return null;
    if (!bodyTruncated && String(bodyText || "").length <= 2500) return null;

    const candidates = matchingElements(
      container,
      "h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,td,th,dt,dd",
    );
    const chosen: Element[] = [];
    const seenText = new Set();
    const parts: string[] = [];
    let chars = 0;
    let truncated = false;
    for (let index = 0; index < Math.min(candidates.length, 600); index += 1) {
      const el = candidates[index];
      if (!el || isHidden(el, doc) || isNoise(el)) continue;
      if (typeof el.getBoundingClientRect !== "function") continue;
      const rect = el.getBoundingClientRect();
      if (!rect || !(rect.width > 0 && rect.height > 0) || rect.bottom <= 0 || rect.top >= viewportHeight) continue;
      if (chosen.some((prev) => contains(prev, el))) continue;
      const text = collectText(el, doc).trim();
      if (!text || seenText.has(text)) continue;
      if (chars + text.length + 2 > 2500) {
        const remaining = 2500 - chars - (parts.length ? 2 : 0);
        if (remaining >= 40) parts.push(text.slice(0, remaining));
        truncated = true;
        break;
      }
      chosen.push(el);
      seenText.add(text);
      parts.push(text);
      chars += text.length + (parts.length > 1 ? 2 : 0);
    }
    const output = parts.join("\n\n").trim();
    return output ? { text: output, truncated } : null;
  }

  function isInteractiveOrScriptNoise(node: ExtractNode): boolean {
    const tag = tagOf(node);
    if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "INPUT", "TEXTAREA", "SELECT", "BUTTON", "NAV"].includes(tag)) {
      return true;
    }
    const editable = getAttribute(node, "contenteditable");
    return editable !== null && editable !== undefined && String(editable).toLowerCase() !== "false";
  }

  function collectCommentText(root: ExtractNode, doc: Document | null | undefined): string {
    if (!root || root.nodeType !== 1 || isHidden(root, doc) || isInteractiveOrScriptNoise(root)) return "";
    const parts: string[] = [];
    function walk(node: ExtractNode): void {
      const type = node.nodeType == null ? 1 : node.nodeType;
      if (type === 3 || type === 4) {
        parts.push(node.nodeValue == null ? (node.data || "") : node.nodeValue);
        return;
      }
      if (type !== 1) {
        for (const child of childrenOf(node)) walk(child);
        return;
      }
      if (isHidden(node, doc) || isInteractiveOrScriptNoise(node)) return;
      const tag = tagOf(node);
      if (tag === "BR") {
        parts.push(" ");
        return;
      }
      const isBlock = BLOCK_TAGS.has(tag);
      if (isBlock) parts.push(" ");
      for (const child of childrenOf(node)) walk(child);
      if (isBlock) parts.push(" ");
    }
    walk(root);
    return parts.join("").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().slice(0, 500);
  }

  function collectPageComments(doc: Document | null | undefined, url: string, hasVideo: boolean, bodyText: string): UnkExtractedPage['pageComments'] | null {
    if (!doc) return null;
    if (!hasVideo && !COMMENT_PAGE_URL_RE.test(String(url || ""))) return null;
    const commentNodes = matchingElements(
      doc,
      "[data-testid='tweetText'], .reply-item, .root-reply-container, ytd-comment-thread-renderer #content-text, .comment-body, .CommentItem, [class*='comment-content'], [class*='reply-content'], shreddit-comment [slot='comment']",
    );
    const items = [];
    const seen = new Set();
    let chars = 0;
    let truncated = false;
    const normalizedBody = String(bodyText || "").replace(/\s+/g, " ");
    for (const node of commentNodes) {
      if (!node || isHidden(node, doc) || isInteractiveOrScriptNoise(node)) continue;
      const text = collectCommentText(node, doc);
      if (text.length < 4 || seen.has(text)) continue;
      if (text.length > 40 && normalizedBody.includes(text)) continue;
      if (items.length >= 15 || chars + text.length > 3000) {
        truncated = true;
        break;
      }
      seen.add(text);
      items.push({ text });
      chars += text.length;
    }
    return items.length ? { items, count: items.length, truncated, loadedOnly: true } : null;
  }

  function collectVisualSignal(doc: Document | null | undefined, bodyText: string, videoPlayer: UnkExtractedPage['videoPlayer'] | null): UnkExtractedPage['visualSignal'] | null {
    const hasVisibleVideo = Boolean(videoPlayer?.inViewport);
    let visualDominant = false;
    const compactLength = String(bodyText || "").replace(/\s+/g, "").length;
    if (!hasVisibleVideo && doc && compactLength < 300) {
      const view = doc.defaultView;
      const media = matchingElements(doc, "canvas,img,svg");
      for (let index = 0; index < Math.min(media.length, 60); index += 1) {
        const el = media[index];
        if (!el || isHidden(el, doc) || typeof el.getBoundingClientRect !== "function") continue;
        const rect = el.getBoundingClientRect();
        if (rect && rect.width >= 240 && rect.height >= 160 && rectIntersectsViewport(rect, view)) {
          visualDominant = true;
          break;
        }
      }
      if (!visualDominant) {
        const cards = matchingElements(doc, "[class*='card'], [class*='panel'], [class*='stat'], [class*='widget']");
        let visibleCards = 0;
        for (let index = 0; index < Math.min(cards.length, 60); index += 1) {
          const el = cards[index];
          if (!el || isHidden(el, doc) || typeof el.getBoundingClientRect !== "function") continue;
          const rect = el.getBoundingClientRect();
          if (rect && rect.width >= 120 && rect.height >= 60 && rectIntersectsViewport(rect, view)) {
            visibleCards += 1;
            if (visibleCards >= 4) { visualDominant = true; break; }
          }
        }
      }
    }
    if (!hasVisibleVideo && !visualDominant) return null;
    return { hasVisibleVideo, visualDominant };
  }

  function collectPageAnchors(container: ExtractNode | null | undefined, doc: Document | null | undefined): NonNullable<UnkExtractedPage['anchors']> {
    if (!container || !doc) return [];
    const blocks = matchingElements(container, "h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,tr");
    const chosen: Element[] = [];
    const anchors = [];
    const seen = new Set();
    for (let index = 0; index < Math.min(blocks.length, 800); index += 1) {
      const el = blocks[index];
      if (!el || isHidden(el, doc) || isNoise(el)) continue;
      if (chosen.some((prev) => contains(prev, el))) continue;
      const text = collectText(el, doc).replace(/\s+/g, " ").trim();
      if (text.length < 8) continue;
      const snippet = text.slice(0, 120);
      if (seen.has(snippet)) continue;
      chosen.push(el);
      seen.add(snippet);
      anchors.push({
        id: `p${anchors.length + 1}`,
        tag: tagOf(el).toLowerCase(),
        text: snippet,
      });
      if (anchors.length >= 160) break;
    }
    return anchors;
  }

  function extractPageContent(maxBudgetOrOptions: number | UnkExtractPageOptions = DEFAULT_BUDGET, maybeOptions?: UnkExtractPageOptions): UnkExtractedPage {
    const options = maybeOptions && typeof maybeOptions === "object"
      ? normalizeExtractOptions({ ...maybeOptions, maxBudget: maxBudgetOrOptions as number })
      : normalizeExtractOptions(maxBudgetOrOptions);
    const doc = (maybeOptions && maybeOptions.document) ||
      (maxBudgetOrOptions && typeof maxBudgetOrOptions === "object" ? maxBudgetOrOptions.document : null) ||
      (typeof document !== "undefined" ? document : null);
    const title = doc && typeof doc.title === "string" ? doc.title : "";
    const url = doc && doc.location && typeof doc.location.href === "string"
      ? doc.location.href
      : "";
    extractCache = { styles: new WeakMap(), hidden: new WeakMap(), noise: new WeakMap(), textLen: new WeakMap() };
    try {
    const container = chooseContainer(doc);
    const activeModals = findActiveModals(doc);
    const multiModal = activeModals.length >= 2;
    const extractedModals = container
      ? activeModals.filter((entry) =>
        multiModal || (entry.element !== container && !contains(container, entry.element) && !contains(entry.element, container)))
      : activeModals;
    const modalElementSet = new Set<Node>(extractedModals.map((entry) => entry.element));
    const totalLayers = extractedModals.length;
    const activeOverlays: NonNullable<UnkExtractedPage['activeOverlays']> = [];
    const modalSections: string[] = [];
    for (let index = 0; index < extractedModals.length; index += 1) {
      const entry = extractedModals[index]!;
      const layer = totalLayers - index;
      const nestedExcluded = new Set<Node>();
      for (const other of extractedModals) {
        if (other !== entry && contains(entry.element, other.element)) nestedExcluded.add(other.element);
      }
      const layerText = collectAriaAwareText(entry.element, doc, nestedExcluded.size ? nestedExcluded : null);
      if (!layerText) continue;
      const overlayTitle = entry.title || `${entry.kind} ${layer}`;
      activeOverlays.push({
        layer,
        totalLayers,
        title: overlayTitle,
        kind: entry.kind,
        chars: layerText.length,
        ...(entry.scrollable ? { scrollable: true } : {}),
      });
      if (totalLayers === 1) {
        modalSections.push(`[当前打开的弹窗内容${entry.title ? ` · ${entry.title}` : ""}]\n\n${layerText}`);
      } else {
        const rankLabel = layer === totalLayers ? "（最顶层）" : "";
        modalSections.push(`[弹窗第 ${layer} 层${rankLabel} · ${overlayTitle}]\n\n${layerText}`);
      }
    }
    const modalText = modalSections.length > 1
      ? `[当前页面共打开 ${modalSections.length} 层弹窗/浮层（按最顶层到下层排列，可直接对照比较）]\n\n${modalSections.join("\n\n")}`
      : modalSections[0] || "";
    const mainText = container ? collectAriaAwareText(container, doc, modalElementSet.size ? modalElementSet : null) : "";
    const text = modalText
      ? (mainText ? `${modalText}\n\n[页面主体内容]\n\n${mainText}` : modalText)
      : mainText;
    const structure = collectStructure(container, doc);
    const externalModals = container
      ? extractedModals.filter((entry) => entry.element !== container && !contains(container, entry.element))
      : extractedModals;
    for (const entry of externalModals) {
      const modalStructure = collectStructure(entry.element, doc);
      for (const section of modalStructure.sections) {
        if (structure.sections.length < 120) structure.sections.push(section);
      }
      for (const figure of modalStructure.figures) {
        if (structure.figures.length < 80) structure.figures.push(figure);
      }
    }
    const result = truncateText(text, options.budget);
    const videoPlayer = collectVideoPlayerContext(doc);
    const viewportSlice = collectViewportSlice(container, doc, text, result.truncated);
    const pageComments = collectPageComments(doc, url, Boolean(videoPlayer), result.text);
    const visualSignal = collectVisualSignal(doc, result.text, videoPlayer);
    const output: UnkExtractedPage = {
      title,
      url,
      text: result.text,
      truncated: result.truncated,
      sections: structure.sections,
      figures: structure.figures,
      ...(activeOverlays.length ? { activeOverlays } : {}),
      ...(videoPlayer ? { videoPlayer } : {}),
      ...(viewportSlice ? { viewportSlice } : {}),
      ...(pageComments ? { pageComments } : {}),
      ...(visualSignal ? { visualSignal } : {}),
    };
    if (options.includeStructure || options.includeAnchors) {
      const anchors = [
        ...externalModals.flatMap((entry) => collectPageAnchors(entry.element, doc)),
        ...collectPageAnchors(container, doc),
      ].slice(0, 160).map((anchor, index) => ({ ...anchor, id: `p${index + 1}` }));
      if (anchors.length) output.anchors = anchors;
    }
    if (options.includeStructure) {
      const semantics = collectSemanticStructure(container, doc, options.limits);
      for (const entry of externalModals) {
        const extra = collectSemanticStructure(entry.element, doc, options.limits);
        semantics.landmarks.push(...extra.landmarks);
        semantics.headings.push(...extra.headings);
        semantics.links.push(...extra.links);
        semantics.tables.push(...extra.tables);
        semantics.forms.push(...extra.forms);
        semantics.figures.push(...extra.figures);
      }
      output.structure = semantics;
      if (options.includeLinks) output.links = semantics.links;
    }
    return output;
    } finally {
      extractCache = null;
    }
  }

  return {
    extractPageContent,
    collectSemanticStructure,
    collectAriaAwareText,
    findPageFigure,
    normalizeExtractOptions,
    materializeLazyContent,
  };
});
