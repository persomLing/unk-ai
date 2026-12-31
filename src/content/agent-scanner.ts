type AgentScannerNode = Element & Partial<Pick<HTMLElement, 'innerText' | 'isContentEditable' | 'focus' | 'click' | 'hidden'>
  & Pick<HTMLInputElement, 'type' | 'labels' | 'disabled' | 'multiple' | 'files' | 'webkitdirectory' | 'checked' | 'indeterminate' | 'value' | 'readOnly' | 'form' | 'select'>
  & Pick<HTMLSelectElement, 'options' | 'selectedOptions'> & Pick<HTMLDetailsElement, 'open'>>;
type AgentScannerTreeNode = Node & Partial<Pick<AgentScannerNode, 'id' | 'tagName' | 'children' | 'hidden' | 'isContentEditable' | 'getAttribute' | 'attributes'>> & { data?: string };
type AgentScannerRegion = 'table' | 'list' | 'cards' | 'main';
type AgentScannerOwner = { taskId?: string; epoch?: number };
type AgentScannerRect = Pick<DOMRectReadOnly, 'top' | 'left' | 'right' | 'bottom'>;
type AgentScannerFileControl = { accept?: string; multiple?: boolean; directory?: boolean; viaLabel?: boolean; viaOverlay?: boolean };
interface AgentScannerMeta extends Record<string, unknown> {
  tag: string; role: string; name: string; text: string; disabled: boolean;
  href?: string; readOnly?: boolean; readable?: boolean; regionKind?: AgentScannerRegion; uploadOnly?: boolean;
}
interface AgentScannerLayout { region: string; regionName: string; position: string; visible: boolean; centerHit?: boolean; hitBlocker?: string; scrollContainerId?: string; scrollContainerKey?: string }
interface AgentScannerRecord {
  element: AgentScannerNode; meta: AgentScannerMeta;
  bounds: { top: number; left: number; x: number; y: number; width: number; height: number } | null;
  portal?: AgentScannerNode;
  uploadAnchor?: AgentScannerNode; uploadAnchorSignature?: string;
  choiceAnchor?: AgentScannerNode; choiceAnchorSignature?: string;
  fileOverlayParent?: AgentScannerNode; fileOverlayAnchorSignature?: string;
}
type AgentScannerSnapshot = Map<string, AgentScannerRecord> & { taskId: string; epoch?: number; url: string; createdAt: number };
type AgentScannerWindow = typeof globalThis & Window & { __unkAiAgentSnapshots?: Map<string, AgentScannerSnapshot> };
type AgentScannerObservation = { styles: WeakMap<Node, CSSStyleDeclaration | null>; rects: WeakMap<Element, DOMRect>; metrics: Record<string, string | number | boolean> };
type AgentScannerContract = NonNullable<typeof globalThis.__unkAiAgentScanner>;
type AgentScannerResult = { ok?: boolean; error?: string; message?: string } & Record<string, unknown>;
type AgentScannerLookup = { record?: AgentScannerRecord; error?: string; message?: string; rect?: DOMRect };
type AgentScannerInspect = { meta?: AgentScannerMeta | Record<string, never>; signature?: string; url?: string; error?: string; message?: string };
type AgentScannerTrace = { stage: string; stages: Record<string, unknown>[]; executionStatus?: 'not-started' | 'started' | 'verified' | 'uncertain'; snapshotAgeMs?: number; changedFields?: string[]; errorName?: string };
type AgentScannerExpected = AgentScannerOwner & { expiresAt?: number; frameUrl?: string; pageUrl?: string; regionId?: string; query?: string; frameOrigin?: string; signature?: string; actionId?: string; tabId?: number; frameId?: number; documentId?: string; topUrl?: string; referenceId?: string };
type AgentScannerUploadTarget = Pick<AgentScannerExpected, 'taskId' | 'epoch' | 'tabId' | 'frameId' | 'documentId' | 'frameUrl' | 'frameOrigin'> & { url?: string; snapshotId?: string; elementId?: string };
type AgentScannerUpload = { target?: AgentScannerUploadTarget; referenceId?: string; name?: string; mime?: string; size?: number; base64?: string };
type AgentScannerArgs = { key?: unknown; amount?: unknown; direction?: unknown; text?: unknown; value?: unknown; submit?: boolean; referenceId?: string; upload?: AgentScannerUpload };
type AgentScannerProbe = AgentScannerOwner & { actionId: string; referenceId?: string; tabId?: number; frameId?: number; documentId?: string; frameUrl: string; pageUrl?: string; element: AgentScannerNode; scope: AgentScannerNode; baseline: Map<HTMLImageElement, string>; base64: string; mime?: string; size: number; createdAt: number };
type AgentScannerRow = { label: string; text: string; truncated: boolean; labelSource?: string; cells?: { label: string; text: string }[] };
type AgentScannerSettlement = AgentScannerOwner & { finish(): void };
type AgentScannerReceiptWait = AgentScannerOwner & { controller: AbortController };

(function (root: AgentScannerWindow) {
  "use strict";

  if (root.__unkAiAgentScanner?.version === 23) return;
  root.__unkAiAgentScanner?.removeOverlay?.();
  root.__unkAiAgentSnapshots?.clear();

  const INTERACTIVE_SELECTOR = [
    "a[href]",
    "button",
    "input",
    "select",
    "textarea",
    "summary",
    "[role='button']",
    "[role='link']",
    "[role='menuitem']",
    "[role='menuitemradio']",
    "[role='menuitemcheckbox']",
    "[role='option']",
    "[role='treeitem']",
    "[role='tab']",
    "[role='checkbox']",
    "[role='radio']",
    "[role='switch']",
    "[role='combobox']",
    "[role='textbox']",
    "[contenteditable='true']",
    "[tabindex]:not([tabindex='-1'])",
  ].join(",");
  const PORTAL_SELECTOR = 'dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="menu"],.semi-modal-wrap,.semi-modal,.semi-dropdown-menu';
  const ANIMATED_PORTAL_SELECTOR = `${PORTAL_SELECTOR},.semi-portal,.semi-modal-mask,.semi-toast-wrapper,.ant-modal-wrap,.ant-modal-mask,.el-overlay`;
  const MAX_SNAPSHOTS = 3;
  const MAX_ELEMENTS = 80;
  const MAX_SCROLL_CONTAINERS = 8;
  const MAX_READABLE_REGIONS = 6;
  const MAX_POINTER_CLICKABLES = 20;
  const MAX_ARIA_TREE = 3600;
  const MAX_ALERTS = 6;
  const MAX_CANDIDATES = 6000;
  const readableNodes = new WeakMap<Element, AgentScannerRegion>();
  const pointerClickableNodes = new WeakSet<Element>();
  let observationCache: AgentScannerObservation | null = null;
  const nodeKeys = new WeakMap<Element, string>();
  const documentKey = Math.random().toString(36).slice(2, 10);
  let nodeSequence = 0;
  const MAX_SUMMARY = 1600;
  const MAX_NAME = 180;
  const MAX_SELECT_OPTIONS = 40;
  const MAX_SELECT_SELECTED = 10;
  const SELECT_SETTLE_MS = 120;
  const ELEMENT_SEMANTIC_FIELDS = 'tag role name text type autocomplete domId fieldName disabled contentEditable inputMode href targetOrigin targetBlank download formRole formAction formOrigin formIsSearch scrollOnly readable readOnly regionKind fileInput uploadOnly'.split(' ');
  const semanticValue = (key: string, value: unknown): unknown => key === 'fileInput' && value
    ? { accept: (value as AgentScannerFileControl).accept || '', multiple: (value as AgentScannerFileControl).multiple === true, directory: (value as AgentScannerFileControl).directory === true,
      viaLabel: (value as AgentScannerFileControl).viaLabel === true, viaOverlay: (value as AgentScannerFileControl).viaOverlay === true } : value;
  const semanticSignature = (value: Record<string, unknown>) => JSON.stringify(Object.fromEntries(ELEMENT_SEMANTIC_FIELDS
    .filter(key => Object.prototype.hasOwnProperty.call(value || {}, key)).map(key => [key, semanticValue(key, value[key])])));
  const changedSemanticFields = (before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined) => ELEMENT_SEMANTIC_FIELDS.filter(key =>
    JSON.stringify(semanticValue(key, before?.[key])) !== JSON.stringify(semanticValue(key, after?.[key])));
  const CAPTCHA_HINT = /captcha|recaptcha|hcaptcha|验证码|人机验证|verify you are human|not a robot|安全验证/i;
  const LOGIN_HINT = /login|signin|sign-in|登录|登陆/i;
  const MONEY_HINT = /(?:[¥￥$€£]\s?\d[\d,.]*|\d[\d,.]*\s?(?:元|美元|USD|CNY|credits?|积分))/i;
  const PERCENT_HINT = /\d+(?:\.\d+)?\s?%/;
  const STATUS_HINT = /(?:已启用|未启用|运行中|正常|异常|已禁用|已过期|过期|有效|无效|未确认|成功|失败)/;
  const OVERLAY_ID = "__unk_ai_agent_overlay";
  const OVERLAY_STYLE_ID = "__unk_ai_agent_overlay_style";
  const OVERLAY_EVENT = "__unk_ai_agent_takeover";
  const TAKEOVER_EVENTS = ["pointerdown", "click", "keydown", "wheel", "beforeinput", "input"];
  const cancelledTasks = new Map<string, number>();
  const pendingSettlements = new Set<AgentScannerSettlement>();
  const uploadReceiptProbes = new Map<string, AgentScannerProbe>();
  const uploadReceiptReads = new Set<AgentScannerReceiptWait>();
  let takeoverGuard: (Required<AgentScannerOwner> & { handler: EventListener }) | null = null;
  let overlayOwner: AgentScannerOwner | null = null;
  let performing = false;
  let releaseTakeoverClick: (() => void) | null = null;
  let cdpClickGuard: { taskId: string; epoch: number; x: number; y: number; expiresAt: number } | null = null;

  function text(value: unknown, max = MAX_NAME) {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
  }

  function safeStyle(element: AgentScannerTreeNode | null | undefined): CSSStyleDeclaration | null | undefined {
    if (observationCache?.styles.has(element!)) return observationCache.styles.get(element!);
    try {
      const result = root.getComputedStyle ? root.getComputedStyle(element as Element) : null;
      observationCache?.styles.set(element!, result);
      return result;
    } catch {
      return null;
    }
  }

  function rectOf(element: Element): DOMRect {
    if (observationCache?.rects.has(element)) return observationCache.rects.get(element)!;
    const result = element.getBoundingClientRect();
    observationCache?.rects.set(element, result);
    return result;
  }

  function hiddenByAncestor(element: AgentScannerNode): boolean {
    let node: AgentScannerNode | null = element;
    while (node && node.nodeType === 1) {
      if (node.getAttribute?.("aria-hidden") === "true") return true;
      node = parentOf(node);
    }
    return false;
  }

  function parentOf(element: AgentScannerNode | null | undefined): AgentScannerNode | null {
    return element?.parentElement || (element?.getRootNode?.() as ShadowRoot | undefined)?.host || null;
  }

  function stableKey(element: Element): string {
    if (!nodeKeys.has(element)) nodeKeys.set(element, `${documentKey}:${++nodeSequence}`);
    return nodeKeys.get(element)!;
  }

  // Document hit tests stop at a shadow host. Descend only through the actual
  // hit host's open roots; never infer an inner hit from its host alone.
  function deepElementFromPoint(x: number, y: number): Element | null {
    let hit = root.document.elementFromPoint(x, y);
    const visited = new Set();
    while (hit?.shadowRoot && typeof hit.shadowRoot.elementFromPoint === 'function') {
      const shadow = hit.shadowRoot;
      if (visited.has(shadow) || visited.size >= 32) return null;
      visited.add(shadow);
      const inner = shadow.elementFromPoint(x, y);
      if (!inner) return null;
      if (inner === hit) break;
      hit = inner;
    }
    return hit;
  }

  function containsHit(element: Element, hit: Element | null): boolean {
    for (let depth = 0; hit && depth < 32; depth++, hit = (hit.getRootNode?.() as ShadowRoot | undefined)?.host!) {
      if (element.contains(hit)) return true;
    }
    return false;
  }

  function isHiddenDocument(): boolean {
    return root.document.visibilityState === 'hidden';
  }

  // Chromium pauses CSS animations/transitions in occluded or screen-locked
  // scheduled windows. Finish short finite enter/exit animations on overlay
  // portals before scanning so modal controls do not stay frozen at opacity 0
  // and closing backdrops can unmount.
  function settlePortalAnimations(): void {
    let portals: ArrayLike<AgentScannerNode> = [];
    try { portals = root.document.querySelectorAll?.(ANIMATED_PORTAL_SELECTOR) || []; } catch { portals = []; }
    const seenAnimations = new Set<Animation>();
    for (let i = 0; i < portals.length && i < 16; i++) {
      const portal = portals[i];
      if (!portal || portal.closest?.('#' + OVERLAY_ID) || typeof portal.getAnimations !== 'function') continue;
      let animations: Animation[] = [];
      try { animations = portal.getAnimations({ subtree: true }); } catch { animations = []; }
      for (const anim of animations) {
        if (!anim || seenAnimations.has(anim)) continue;
        seenAnimations.add(anim);
        try {
          if (anim.playState !== 'running' && anim.pending !== true) continue;
          const timing = anim.effect?.getTiming?.();
          const iterations = timing ? Number(timing.iterations ?? 1) : 1;
          const duration = timing ? Number(timing.duration) : NaN;
          if (!Number.isFinite(iterations) || iterations <= 0 || iterations > 3) continue;
          if (!Number.isFinite(duration) || duration <= 0 || duration > 2000) continue;
          anim.finish();
        } catch { /* Ignore unsupported or already-finished animations. */ }
      }
    }
  }

  function visibleRect(element: AgentScannerNode): AgentScannerRect | null {
    let rect;
    try { rect = rectOf(element); } catch { return null; }
    if (!rect || rect.width < 4 || rect.height < 4) return null;
    if (!inViewport(rect)) return null;
    const clipped = { left: Math.max(0, rect.left), right: Math.min(root.innerWidth, rect.right),
      top: Math.max(0, rect.top), bottom: Math.min(root.innerHeight, rect.bottom) };
    if (safeStyle(element)?.position === 'fixed') {
      return clipped.right - clipped.left >= 2 && clipped.bottom - clipped.top >= 2 ? clipped : null;
    }
    let parent = parentOf(element);
    for (let depth = 0; parent && depth < 40; depth += 1, parent = parentOf(parent)) {
      const style = safeStyle(parent);
      if (!style) continue;
      let bounds;
      try { bounds = (parent.getBoundingClientRect as (() => DOMRect) | undefined) ? rectOf(parent) : null; } catch { continue; }
      if (!bounds) continue;
      if (/auto|scroll|hidden|clip|overlay/.test(style.overflowX || style.overflow || '')) {
        clipped.left = Math.max(clipped.left, bounds.left);
        clipped.right = Math.min(clipped.right, bounds.right);
      }
      if (/auto|scroll|hidden|clip|overlay/.test(style.overflowY || style.overflow || '')) {
        clipped.top = Math.max(clipped.top, bounds.top);
        clipped.bottom = Math.min(clipped.bottom, bounds.bottom);
      }
      if (style.position === 'fixed') break;
    }
    return clipped.right - clipped.left >= 2 && clipped.bottom - clipped.top >= 2 ? clipped : null;
  }

  function isPortalControlVisible(
    element: AgentScannerNode | null | undefined,
    portal: AgentScannerNode | null | undefined,
    { requireInViewport = false, allowHiddenOpacity = false } = {},
  ): boolean {
    if (!element || !element.isConnected || !portal || !portal.isConnected) return false;
    if (hiddenByAncestor(element)) return false;
    const style = safeStyle(element);
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.pointerEvents === 'none')) return false;
    if (!allowHiddenOpacity && style && Number(style.opacity) === 0) return false;
    if (typeof element.checkVisibility === 'function'
      && !element.checkVisibility({ checkOpacity: !allowHiddenOpacity, checkVisibilityCSS: true })) {
      return false;
    }
    let rect: DOMRect;
    try { rect = rectOf(element); } catch { return false; }
    if (!rect || rect.width < 4 || rect.height < 4) return false;
    let parent: AgentScannerNode | null = parentOf(element);
    for (let depth = 0; parent && depth < 40; depth += 1) {
      const pStyle = safeStyle(parent);
      if (pStyle) {
        if (pStyle.display === 'none' || pStyle.visibility === 'hidden' || pStyle.visibility === 'collapse' || pStyle.pointerEvents === 'none') {
          return false;
        }
        if (!allowHiddenOpacity && Number(pStyle.opacity) === 0) return false;
        if (!requireInViewport) {
          const ovX = pStyle.overflowX || pStyle.overflow || '';
          const ovY = pStyle.overflowY || pStyle.overflow || '';
          const hardClipX = /hidden|clip/.test(ovX) && !/auto|scroll|overlay/.test(ovX);
          const hardClipY = /hidden|clip/.test(ovY) && !/auto|scroll|overlay/.test(ovY);
          if (hardClipX || hardClipY) {
            let bounds: DOMRect | null = null;
            try { bounds = (parent.getBoundingClientRect as (() => DOMRect) | undefined) ? rectOf(parent) : null; } catch { bounds = null; }
            if (bounds) {
              if (hardClipX && Math.min(rect.right, bounds.right) - Math.max(rect.left, bounds.left) < 2) return false;
              if (hardClipY && Math.min(rect.bottom, bounds.bottom) - Math.max(rect.top, bounds.top) < 2) return false;
            }
          }
        }
      }
      if (parent === portal || pStyle?.position === 'fixed') break;
      parent = parentOf(parent);
    }
    return requireInViewport ? Boolean(visibleRect(element)) : true;
  }

  function isVisible(element: AgentScannerNode | null | undefined): boolean {
    if (!element || !element.isConnected) return false;
    if (hiddenByAncestor(element)) return false;
    const style = safeStyle(element);
    if (style && (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")) return false;
    if (style && Number(style.opacity) === 0) return false;
    if (typeof element.checkVisibility === "function"
      && !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      return false;
    }
    return Boolean(visibleRect(element));
  }

  function visibleAssociatedLabel(element: AgentScannerNode, types: string[]): HTMLLabelElement | null {
    if (element?.tagName?.toLowerCase() !== 'input' || !types.includes(element.type!) || isVisible(element)) return null;
    const labels = element.labels;
    for (let index = 0; index < Math.min(Number(labels?.length) || 0, 8); index++) {
      const label = labels![index];
      if (label?.tagName?.toLowerCase() === 'label' && label.control === element && isVisible(label)
        && safeStyle(label)?.pointerEvents !== 'none') return label;
    }
    return null;
  }

  function visibleUploadLabel(element: AgentScannerNode) { return visibleAssociatedLabel(element, ['file']); }
  function visibleChoiceLabel(element: AgentScannerNode) { return visibleAssociatedLabel(element, ['checkbox', 'radio']); }

  // An opacity-zero native input can be the actual hit-testable upload surface.
  // Require a visible, named upload area and a meaningful hit-testable rectangle;
  // offscreen, display-none, 1px and pointer-events-none inputs stay unsupported.
  function transparentUploadArea(element: AgentScannerNode, { requireUploadMeaning = true } = {}) {
    if (element?.tagName?.toLowerCase() !== 'input' || element.type !== 'file' || isVisible(element)
      || !element.isConnected || hiddenByAncestor(element)) return null;
    const style = safeStyle(element);
    if (!style || Number(style.opacity) !== 0 || style.display === 'none'
      || ['hidden', 'collapse'].includes(style.visibility) || style.pointerEvents === 'none') return null;
    const parent = parentOf(element);
    if (!parent || ['BODY', 'HTML'].includes(parent.tagName) || !isVisible(parent)) return null;
    const bounds = rectOf(element), area = rectOf(parent);
    if (!(['left', 'right', 'top', 'bottom'] as const).every(key => Number.isFinite(bounds[key]) && Number.isFinite(area[key]))
      || bounds.left < area.left - 1 || bounds.right > area.right + 1
      || bounds.top < area.top - 1 || bounds.bottom > area.bottom + 1) return null;
    const meaning = accessibleName(element) || accessibleName(parent);
    if (requireUploadMeaning && !/上传|参考图|图片|图像|upload|image|file/i.test(meaning)) return null;
    const clipped = visibleRect(element);
    if (!clipped || clipped.right - clipped.left < 24 || clipped.bottom - clipped.top < 24) return null;
    try {
      const top = deepElementFromPoint((clipped.left + clipped.right) / 2, (clipped.top + clipped.bottom) / 2);
      return top === element ? parent : null;
    } catch { return null; }
  }

  function observableTarget(element: AgentScannerNode): boolean {
    if (isVisible(element) || visibleUploadLabel(element) || visibleChoiceLabel(element) || transparentUploadArea(element)) return true;
    if (element?.tagName?.toLowerCase() === 'input' && element.type === 'file' && observationCache) {
      observationCache.metrics.uploadRequiresHandoff = true;
    }
    return false;
  }

  function scrollState(element: AgentScannerNode | null = null) {
    const page = !element;
    const node = element || root.document.scrollingElement || root.document.documentElement;
    const style = page ? null : safeStyle(node);
    const clientHeight = Number(page ? root.innerHeight : node?.clientHeight) || 0;
    const clientWidth = Number(page ? root.innerWidth : node?.clientWidth) || 0;
    const vertical = page || /auto|scroll|overlay/.test(style?.overflowY || style?.overflow || '');
    const horizontal = page || /auto|scroll|overlay/.test(style?.overflowX || style?.overflow || '');
    const maxTop = vertical ? Math.max(0, (Number(node?.scrollHeight) || 0) - clientHeight) : 0;
    const maxLeft = horizontal ? Math.max(0, (Number(node?.scrollWidth) || 0) - clientWidth) : 0;
    if (!page && (!(maxTop > 1 || maxLeft > 1) || clientHeight < 4 || clientWidth < 4)) return null;
    const top = Math.round(Number(page ? root.scrollY : node.scrollTop) || 0);
    const left = Math.round(Number(page ? root.scrollX : node.scrollLeft) || 0);
    return { top, left, maxTop: Math.round(maxTop), maxLeft: Math.round(maxLeft),
      clientHeight, clientWidth,
      directions: [top > 1 && 'up', top < maxTop - 1 && 'down', left > 1 && 'left', left < maxLeft - 1 && 'right'].filter(Boolean) };
  }

  function regionFor(element: AgentScannerNode) {
    let node: AgentScannerNode | null = element;
    for (let depth = 0; node && depth < 40; depth += 1, node = parentOf(node)) {
      const role = node.getAttribute?.('role') || '';
      const tag = String(node.tagName || '').toLowerCase();
      const hint = `${node.id || ''} ${typeof node.className === 'string' ? node.className : ''}`;
      const region = role === 'navigation' || tag === 'nav' || /(?:^|[\s_-])(?:sidebar|toc|navigation)(?:$|[\s_-])/i.test(hint) ? 'navigation'
        : role === 'main' || tag === 'main' || tag === 'article' ? 'main'
          : role === 'toolbar' || tag === 'header' ? 'toolbar'
            : role === 'complementary' || tag === 'aside' ? 'complementary' : '';
      if (region) return { region, name: text(node.getAttribute?.('aria-label') || referencedText(node) || node.getAttribute?.('title'), 80) ||
        ({ navigation: '导航目录', main: '主正文', toolbar: '工具栏', complementary: '侧栏' })[region] };
    }
    return { region: 'content', name: '' };
  }

  function interactive(element: AgentScannerNode): boolean {
    if (typeof element.matches === 'function') return element.matches(INTERACTIVE_SELECTOR);
    return /^(A|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(element.tagName || '')
      || Boolean(element.isContentEditable) || Boolean(element.getAttribute?.('role'));
  }

  function isPointerClickable(element: AgentScannerNode, portalScope?: AgentScannerNode, allowHiddenOpacity = false): boolean {
    if (!element?.tagName || interactive(element) || excludedTextNode(element)) return false;
    if (!/^(DIV|SPAN|LI|I|ARTICLE|SECTION|P|IMG|SVG|H[1-6]|LABEL)$/.test(element.tagName)) return false;
    const style = safeStyle(element);
    if (style?.cursor !== 'pointer' || style?.pointerEvents === 'none') return false;
    if (element.closest?.('#' + OVERLAY_ID)) return false;
    const parent = parentOf(element);
    if (parent && (interactive(parent) || safeStyle(parent)?.cursor === 'pointer')) return false;
    try {
      if (element.querySelector?.(INTERACTIVE_SELECTOR)) return false;
    } catch { /* Ignore selector failures on minimal DOM adapters. */ }
    const rect = visibleRect(element)
      || (portalScope && isPortalControlVisible(element, portalScope, { allowHiddenOpacity }) ? rectOf(element) : null);
    if (!rect) return false;
    const width = rect.right - rect.left;
    const height = rect.bottom - rect.top;
    if (width < 12 || width > 600 || height < 12 || height > 160) return false;
    const label = accessibleName(element) || readOnlyText(element, 121);
    return label.length >= 1 && label.length <= 120;
  }

  function navigationKind(href: string) {
    try {
      const target = new URL(href), current = new URL(root.location.href);
      const documentPart = (url: URL) => {
        const route = /^#!?\//.test(url.hash) ? url.hash.replace(/^#!/, '#').split('?') : null;
        const params = new URLSearchParams(route?.[1] || '');
        params.delete('id');
        return `${url.origin}${url.pathname}${url.search}${route ? route[0] + (params.size ? '?' + params : '') : ''}`;
      };
      return target.href === current.href ? 'current_document'
        : documentPart(target) === documentPart(current) ? 'section' : 'document';
    } catch { return 'document'; }
  }

  function layoutOf(element: AgentScannerNode, ids: Map<Element, string>, visualTarget = element) {
    const region = regionFor(visualTarget);
    const rect = rectOf(visualTarget);
    const x = (rect.left + rect.width / 2) / Math.max(1, root.innerWidth);
    const y = (rect.top + rect.height / 2) / Math.max(1, root.innerHeight);
    let container = parentOf(visualTarget);
    while (container && (!ids.has(container) || !scrollState(container))) container = parentOf(container);
    const layout: AgentScannerLayout = { region: region.region, regionName: region.name,
      position: `${x < 0.34 ? 'left' : x > 0.66 ? 'right' : 'center'}-${y < 0.34 ? 'top' : y > 0.66 ? 'bottom' : 'middle'}`,
      visible: Boolean(visibleRect(visualTarget)) };
    if (container && scrollState(container)) {
      layout.scrollContainerId = ids.get(container);
      layout.scrollContainerKey = stableKey(container);
    }
    const state: Record<string, string | boolean> = {};
    for (const name of ['expanded', 'selected']) {
      const value = element.getAttribute?.(`aria-${name}`);
      if (value === 'true' || value === 'false') state[name] = value === 'true';
    }
    for (const name of ['checked', 'pressed']) {
      const value = element.getAttribute?.(`aria-${name}`);
      if (value === 'true' || value === 'false' || value === 'mixed') state[name] = value === 'mixed' ? 'mixed' : value === 'true';
    }
    if (element.tagName === 'INPUT' && ['checkbox', 'radio'].includes(element.type!)) {
      state.checked = element.type === 'checkbox' && element.indeterminate ? 'mixed' : Boolean(element.checked);
    }
    const current = element.getAttribute?.('aria-current');
    if (current && current !== 'false') state.current = text(current, 30);
    if (element.tagName === 'SUMMARY' && element.parentElement?.tagName === 'DETAILS') state.expanded = Boolean((element.parentElement as HTMLDetailsElement).open);
    return { stableKey: stableKey(element), layout, ...(Object.keys(state).length ? { state } : {}),
      ...(scrollState(element) ? { scroll: scrollState(element) } : {}),
      ...(element.tagName === 'SELECT' ? { select: selectState(element) } : {}) };
  }

  function selectState(element: AgentScannerNode) {
    const source: HTMLOptionsCollection | HTMLOptionElement[] = element.options || [];
    const optionCount = source.length;
    let truncated = optionCount > MAX_SELECT_OPTIONS;
    const describe = (option: HTMLOptionElement) => {
      const value = String(option.value ?? '');
      const label = String(option.text ?? option.label ?? '').replace(/\s+/g, ' ').trim();
      truncated ||= value.length > 160 || label.length > 160;
      return { value: value.slice(0, 160), text: label.slice(0, 160) };
    };
    const options = [];
    for (let index = 0; index < Math.min(optionCount, MAX_SELECT_OPTIONS); index++) {
      const option = source[index]!;
      options.push({ ...describe(option), selected: Boolean(option.selected),
        disabled: Boolean(option.disabled || (option.parentElement?.tagName === 'OPTGROUP' && (option.parentElement as HTMLOptGroupElement).disabled)) });
    }
    const selected = [];
    const selectedOptions = element.selectedOptions;
    if (selectedOptions) {
      for (let index = 0; index < Math.min(selectedOptions.length, MAX_SELECT_SELECTED); index++) selected.push(describe(selectedOptions[index]!));
      truncated ||= selectedOptions.length > MAX_SELECT_SELECTED;
    } else {
      for (let index = 0; index < Math.min(optionCount, MAX_CANDIDATES); index++) {
        if (!source[index]!.selected) continue;
        if (selected.length < MAX_SELECT_SELECTED) selected.push(describe(source[index]!));
        else truncated = true;
      }
      truncated ||= optionCount > MAX_CANDIDATES;
    }
    return { multiple: Boolean(element.multiple), optionCount, options, selected, truncated };
  }

  function labelsFor(element: AgentScannerNode): string[] {
    const values = [];
    if (element.labels && typeof element.labels[Symbol.iterator] === "function") {
      for (const label of element.labels) values.push(text(label.innerText || label.textContent));
    }
    const rootNode = element.getRootNode?.() as (ShadowRoot | Document) | undefined;
    const id = element.getAttribute?.("id");
    if (rootNode?.querySelector && id) {
      try {
        for (const label of rootNode.querySelectorAll<HTMLLabelElement>(`label[for="${CSS.escape(id)}"]`)) {
          values.push(text(label.innerText || label.textContent));
        }
      } catch {
        // Ignore invalid selectors on unusual pages.
      }
    }
    return values.filter(Boolean);
  }

  function referencedText(element: AgentScannerNode): string {
    const ids = text(element.getAttribute?.("aria-labelledby"), 500).split(/\s+/).filter(Boolean);
    if (!ids.length) return "";
    const rootNode = element.getRootNode?.() as (ShadowRoot | Document) | undefined;
    return ids.map((id) => {
      try {
        return text(rootNode?.getElementById?.(id)?.innerText || "");
      } catch {
        return "";
      }
    }).filter(Boolean).join(" ");
  }

  function iconName(element: AgentScannerNode): string {
    if (!/^(BUTTON|SPAN|DIV|I|A)$/.test(element.tagName)) return '';
    const markers = [element.getAttribute?.('class'), element.getAttribute?.('data-icon')];
    const icon = element.querySelector?.('svg, [data-icon], .semi-icon-close, .anticon-close');
    if (icon) markers.push(icon.getAttribute('class'), icon.getAttribute('data-icon'));
    if (markers.some(value => /(?:^|\s)(?:(?:[\w-]*[-_])?(?:modal|dialog|icon|drawer|btn|button)[-_])?close(?:\s|$)|\blucide-x\b/i.test(value || ''))) return '关闭';
    return text(icon?.getAttribute('aria-label') || icon?.querySelector?.('title')?.textContent, 80);
  }

  function accessibleName(element: AgentScannerNode): string {
    const editable = /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName) || element.isContentEditable;
    const candidates = [
      element.getAttribute?.("aria-label"),
      referencedText(element),
      ...labelsFor(element),
      element.getAttribute?.("alt"),
      element.getAttribute?.("placeholder"),
      element.getAttribute?.("title"),
      editable ? "" : element.innerText,
      editable ? "" : element.textContent,
    ];
    for (const candidate of candidates) {
      const value = text(candidate);
      if (value) return value;
    }
    try {
      const ariaName = root.__unkAiAriaSnapshot?.ariaIdentityOf?.(element)?.name;
      if (ariaName) return text(ariaName);
    } catch { /* Ignore optional aria-snapshot failures. */ }
    return editable ? '' : iconName(element);
  }

  function isSafeSearchInput(node: HTMLElement): boolean {
    if (!(node instanceof HTMLInputElement)) return false;
    const inputType = (node.type || 'text').toLowerCase();
    if (inputType !== 'search' && inputType !== 'text') return false;
    if (node.closest('form')?.querySelector('input[type="password"]')) return false;
    const identity = [node.id, node.getAttribute('name'), node.getAttribute('autocomplete')].join(' ');
    if (/password|验证码|captcha|one-time-code|cc-|信用卡|密码|otp|email|phone|tel|mobile|user|account/i.test(identity)) return false;
    if (inputType === 'search') return true;
    if (node.getAttribute('role') === 'searchbox' || Boolean(node.closest('[role="search"], search'))) return true;
    const hint = [node.placeholder, node.getAttribute('aria-label'), node.getAttribute('name'), node.id].join(' ');
    return /搜索|检索|查找|\bsearch\b/i.test(hint);
  }

  // Recording and playback must agree on the clickable ancestor and its name.
  // Prefer a semantic control over a nested glyph or a pointer-styled child.
  function lessonTarget(path: EventTarget[]) {
    let pointer: HTMLElement | undefined;
    for (const node of path) {
      if (!(node instanceof HTMLElement)) continue;
      if (node.isContentEditable || node.id === OVERLAY_ID) return null;
      if (node.matches('textarea')) return null;
      if (node instanceof HTMLInputElement) {
        return isSafeSearchInput(node) ? { element: node, name: accessibleName(node) } : null;
      }
      if (node.matches('button,a[href],select,summary,[role="button"],[role="tab"],[role="link"],[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[role="option"],[role="treeitem"],[role="switch"],[role="checkbox"],[role="radio"]')) {
        return { element: node, name: accessibleName(node) };
      }
      if (!pointer && (isPointerClickable(node) || (interactive(node) && safeStyle(node)?.cursor === 'pointer'))) pointer = node;
    }
    return pointer ? { element: pointer, name: accessibleName(pointer) } : null;
  }

  function roleOf(element: AgentScannerNode): string {
    const explicit = text(element.getAttribute?.("role"), 40).toLowerCase();
    if (explicit) return explicit;
    if (pointerClickableNodes.has(element)) return "button";
    const tag = element.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const type = text(element.type, 30).toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "range") return "slider";
      if (type === "file") return "button";
      if (["button", "submit", "reset", "image"].includes(type)) return "button";
      return "textbox";
    }
    if (element.isContentEditable) return "textbox";
    return tag;
  }

  function absoluteUrl(value: unknown): string {
    try {
      return new URL(String(value || ""), root.location.href).href;
    } catch {
      return "";
    }
  }

  function originOfUrl(value: unknown): string {
    try {
      const parsed = new URL(String(value || ""));
      return ["http:", "https:"].includes(parsed.protocol) ? parsed.origin : "";
    } catch {
      return "";
    }
  }

  function formOf(element: AgentScannerNode) {
    return element.form || element.closest?.("form") || null;
  }

  function metaOf(element: AgentScannerNode, { checkOverlayMeaning = true } = {}): AgentScannerMeta {
    const tag = element.tagName.toLowerCase();
    const uploadLabel = visibleUploadLabel(element);
    const choiceLabel = visibleChoiceLabel(element);
    const inputLabel = uploadLabel || choiceLabel;
    const uploadArea = transparentUploadArea(element, { requireUploadMeaning: checkOverlayMeaning });
    const readable = readableNodes.get(element);
    if (readable) return { tag, role: 'region', name: regionName(element, readable), text: '',
      readable: true, readOnly: true, regionKind: readable, disabled: false };
    const href = tag === "a" ? absoluteUrl(element.getAttribute("href")) : "";
    const form = formOf(element);
    const formAction = form ? absoluteUrl(element.getAttribute("formaction") || form.getAttribute("action") || "") : "";
    const inputType = ["input", "button"].includes(tag) ? text(element.type || "text", 30).toLowerCase() : "";
    const searchInput = Boolean(form?.querySelector?.("input[type='search']"));
    const scrollOnly = Boolean(scrollState(element)) && !interactive(element);
    return {
      tag,
      role: scrollOnly ? 'region' : roleOf(element),
      name: inputLabel ? accessibleName(inputLabel) : scrollOnly ? regionFor(element).name || '滚动区域'
        : accessibleName(element) || (uploadArea ? accessibleName(uploadArea) : ''),
      text: (scrollOnly || ["input", "textarea", "select"].includes(tag) || element.isContentEditable)
        ? "" : text(element.innerText || element.textContent, 180),
      type: inputType,
      autocomplete: text(element.getAttribute("autocomplete"), 80),
      domId: text(element.id, 80),
      fieldName: text(element.getAttribute("name"), 80),
      disabled: Boolean(element.disabled) || element.getAttribute("aria-disabled") === "true"
        || inputLabel?.getAttribute?.('aria-disabled') === 'true' || uploadArea?.getAttribute?.('aria-disabled') === 'true',
      contentEditable: Boolean(element.isContentEditable),
      inputMode: text(element.getAttribute("inputmode"), 30),
      href,
      targetOrigin: originOfUrl(href),
      targetBlank: element.getAttribute("target") === "_blank" || form?.getAttribute("target") === "_blank",
      download: element.hasAttribute("download"),
      formRole: text(form?.getAttribute("role"), 40),
      formAction,
      formOrigin: originOfUrl(formAction),
      formIsSearch: form?.getAttribute("role") === "search" || searchInput,
      ...(tag === 'input' && inputType === 'file' ? { uploadOnly: true, fileInput: {
        accept: text(element.getAttribute('accept'), 200), multiple: element.multiple === true,
        viaLabel: Boolean(uploadLabel),
        viaOverlay: Boolean(uploadArea),
        directory: element.webkitdirectory === true || element.hasAttribute('webkitdirectory'),
        selectedFileCount: Math.min(1000, Number(element.files?.length) || 0),
        supported: typeof root.File === 'function' && typeof root.DataTransfer === 'function' && typeof root.atob === 'function'
          && typeof Object.getOwnPropertyDescriptor(root.HTMLInputElement?.prototype || {}, 'files')?.set === 'function',
      } } : {}),
      ...(scrollOnly ? { scrollOnly: true } : {}),
    };
  }

  function isAlertNode(node: AgentScannerNode): boolean {
    if (!node?.tagName || node.id === OVERLAY_ID || node.closest?.('#' + OVERLAY_ID)) return false;
    const role = text(node.getAttribute?.('role'), 30).toLowerCase();
    const live = text(node.getAttribute?.('aria-live'), 20).toLowerCase();
    return role === 'alert' || role === 'status' || live === 'assertive' || live === 'polite'
      || node.classList?.contains?.('semi-toast-content-text') === true;
  }

  function collectElements(limit = MAX_ELEMENTS, checkHit = false) {
    const elements: AgentScannerNode[] = [];
    const containers: AgentScannerNode[] = [];
    const regions: AgentScannerNode[] = [];
    const alertNodes: AgentScannerNode[] = [];
    const portalControls = new Map<AgentScannerNode, AgentScannerNode>();
    const allowHiddenOpacity = checkHit && isHiddenDocument();
    const layoutCandidates = new Set();
    const seen = new Set();
    const visitedShadowRoots = new Set();
    let visited = 0;
    let layoutVisited = 0;
    let pointerCount = 0;
    let workTruncated = false;
    const tryPointerClickable = (host: AgentScannerNode, portalScope?: AgentScannerNode): void => {
      if (pointerCount >= MAX_POINTER_CLICKABLES || seen.has(host)) return;
      if (!isPointerClickable(host, portalScope, allowHiddenOpacity)) return;
      pointerClickableNodes.add(host);
      pointerCount += 1;
      visited += 1;
      seen.add(host);
      if (portalScope && !isVisible(host)) portalControls.set(host, portalScope);
      elements.push(host);
    };
    const inspectLayout = (host: AgentScannerNode, portalScope?: AgentScannerNode): void => {
      if (alertNodes.length < 40 && isAlertNode(host) && isVisible(host)) {
        alertNodes.push(host);
      }
      const kind = readableKind(host);
      if (kind && isVisible(host)) {
        layoutCandidates.add(host);
        if (regions.length < 32) {
          readableNodes.set(host, kind);
          regions.push(host);
        }
      }
      if (host !== root.document.body && host !== root.document.documentElement
        && !host.closest?.('#' + OVERLAY_ID) && scrollState(host) && isVisible(host)) {
        layoutCandidates.add(host);
        if (containers.length < MAX_SCROLL_CONTAINERS) containers.push(host);
      }
      if (host.shadowRoot && !visitedShadowRoots.has(host.shadowRoot)) {
        visitedShadowRoots.add(host.shadowRoot);
        visit(host.shadowRoot, portalScope);
      }
    };
    const visit = (scope: Document | ShadowRoot, portalScope?: AgentScannerNode): void => {
      if (!scope?.querySelectorAll || visited >= MAX_CANDIDATES) return;
      // Browsers traverse candidates incrementally instead of materializing a
      // whole-document NodeList. The fallback is for limited DOM adapters.
      if (typeof root.document.createTreeWalker === 'function') {
        const walker = root.document.createTreeWalker(scope, 1);
        let host: AgentScannerNode | null;
        while ((host = walker.nextNode() as AgentScannerNode | null)) {
          if (++layoutVisited > MAX_CANDIDATES) { workTruncated = true; break; }
          if (interactive(host)) {
            visited += 1;
            if (!seen.has(host) && !host.closest?.('#' + OVERLAY_ID)) {
              seen.add(host);
              if (observableTarget(host)) elements.push(host);
              else if (portalScope && isPortalControlVisible(host, portalScope, { allowHiddenOpacity })) {
                portalControls.set(host, portalScope);
                elements.push(host);
              }
            }
          } else {
            tryPointerClickable(host, portalScope);
          }
          inspectLayout(host, portalScope);
        }
        return;
      }
      let nodes;
      try {
        nodes = scope.querySelectorAll(INTERACTIVE_SELECTOR);
      } catch {
        nodes = [];
      }
      for (const element of nodes) {
        visited += 1;
        if (visited > MAX_CANDIDATES) break;
        if (seen.has(element)) continue;
        seen.add(element);
        if (element.closest?.("#" + OVERLAY_ID)) continue;
        if (observableTarget(element)) elements.push(element);
        else if (portalScope && isPortalControlVisible(element, portalScope, { allowHiddenOpacity })) {
          portalControls.set(element, portalScope);
          elements.push(element);
        }
      }
      let shadowHosts;
      try {
        shadowHosts = scope.querySelectorAll("*");
      } catch {
        shadowHosts = [];
      }
      for (const host of shadowHosts) {
        if (++layoutVisited > MAX_CANDIDATES) { workTruncated = true; break; }
        if (!interactive(host)) tryPointerClickable(host, portalScope);
        inspectLayout(host, portalScope);
      }
    };
    if (checkHit) {
      // React/Semi/AntD portals are appended at the end of document.body and
      // can sit past MAX_CANDIDATES on dense dashboards. Visit them first.
      let portals: ArrayLike<AgentScannerNode> = [];
      try { portals = root.document.querySelectorAll?.(PORTAL_SELECTOR) || []; } catch { portals = []; }
      let portalVisited = 0;
      for (let i = 0; i < portals.length && portalVisited < 8; i++) {
        const portal = portals[i];
        if (!portal || portal.closest?.('#' + OVERLAY_ID)) continue;
        if (!isVisible(portal) && !(allowHiddenOpacity && isPortalControlVisible(portal, portal, { allowHiddenOpacity: true }))) continue;
        portalVisited += 1;
        visit(portal as unknown as Document, portal);
      }
    }
    visit(root.document);
    // Reserve entries for scroll targets, then share the remaining capacity
    // among page regions instead of letting a long first menu consume it all.
    const priority = (node: AgentScannerNode) => ({ table: 100, cards: 70, list: 50, main: 10 })[readableNodes.get(node)!] + Math.min(30, elementChildren(node).length);
    const mainRegion = regions.find(node => node.tagName === 'MAIN' || node.getAttribute?.('role') === 'main')
      || regions.find(node => readableNodes.get(node) === 'main');
    const selectedRegions = [...(mainRegion ? [mainRegion] : []), ...regions.filter(node => node !== mainRegion)
      .sort((a, b) => priority(b) - priority(a))].slice(0, MAX_READABLE_REGIONS);
    // Portals are often mounted after a long dashboard. Keep a bounded share
    // for their controls before trimming the replay observation.
    const popups = checkHit ? elements.filter(node =>
      node.closest?.(PORTAL_SELECTOR)
    ).slice(0, 32) : [];
    const result = [...new Set([...popups, ...containers, ...selectedRegions])];
    const groups = new Map<string, AgentScannerNode[]>();
    for (const element of elements) {
      if (result.includes(element)) continue;
      const region = regionFor(element).region;
      if (!groups.has(region)) groups.set(region, []);
      groups.get(region)!.push(element);
    }
    while (result.length < limit && [...groups.values()].some(group => group.length)) {
      for (const group of groups.values()) {
        if (group.length && result.length < limit) result.push(group.shift()!);
      }
    }
    const selected = result.slice(0, limit);
    // This counts known, observed candidates omitted from the result. Nodes
    // beyond the work budget remain unknown and are covered by scanTruncated.
    const omittedCount = new Set([...elements, ...layoutCandidates]).size - selected.length;
    if (observationCache) Object.assign(observationCache.metrics, { candidateCount: new Set([...seen, ...layoutCandidates]).size,
      layoutNodeCount: Math.min(layoutVisited, MAX_CANDIDATES), omittedCount, candidateTruncated: omittedCount > 0,
      scanTruncated: workTruncated || visited > MAX_CANDIDATES || omittedCount > 0 });
    return { selected, alertNodes, portalControls };
  }

  function childrenOf(node: AgentScannerTreeNode | null | undefined): AgentScannerTreeNode[] {
    return Array.from(node?.childNodes || node?.children || []);
  }

  function excludedTextNode(node: AgentScannerTreeNode | null | undefined): boolean {
    const tag = String(node?.tagName || '').toUpperCase();
    if (/^(INPUT|TEXTAREA|SELECT|SCRIPT|STYLE|NOSCRIPT|TEMPLATE|IFRAME|SVG|TITLE)$/.test(tag)) return true;
    const editable = node?.getAttribute?.('contenteditable') ?? (node?.attributes as unknown as Record<string, string> | undefined)?.contenteditable;
    if (node?.isContentEditable || (editable != null && editable !== 'false')) return true;
    if (node?.id === OVERLAY_ID || node?.id === OVERLAY_STYLE_ID || node?.hidden
      || node?.getAttribute?.('aria-hidden') === 'true') return true;
    const style = safeStyle(node);
    return style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse'
      || (style?.opacity !== undefined && Number(style.opacity) === 0);
  }

  // Stop traversing once the output or work budget is reached. Never clone a
  // subtree or touch form values/innerText to build a short observation.
  function boundedText(node: AgentScannerTreeNode | null | undefined, maxChars = MAX_SUMMARY, maxNodes = 4000) {
    const stack: (AgentScannerTreeNode | null | undefined | string)[] = [node];
    let output = '', visited = 0, truncated = false;
    while (stack.length) {
      if (visited >= maxNodes || output.length >= maxChars) { truncated = true; break; }
      const current = stack.pop();
      if (!current) continue;
      if (typeof current === 'string') { output += current; continue; }
      visited += 1;
      const type = current.nodeType ?? 1;
      if (type === 3 || type === 4) {
        const raw = String(current.nodeValue ?? current.data ?? '').replace(/\s+/g, ' ');
        const remaining = maxChars - output.length;
        output += raw.slice(0, remaining);
        if (raw.length > remaining) truncated = true;
        continue;
      }
      if (type === 1 && excludedTextNode(current)) continue;
      const children = childrenOf(current);
      const block = /^(P|DIV|SECTION|ARTICLE|MAIN|LI|TR|TH|TD|H[1-6]|UL|OL|BR)$/.test(current.tagName || '');
      if (block && output && !output.endsWith('\n')) output += '\n';
      if (children.length) {
        if (block) stack.push('\n');
        for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
      } else if (!('childNodes' in (current as Partial<Node>)) && typeof current.textContent === 'string') {
        // Minimal DOM adapters can supply leaf text without Text nodes.
        const raw = current.textContent.replace(/\s+/g, ' ');
        const remaining = maxChars - output.length;
        output += raw.slice(0, remaining);
        if (raw.length > remaining) truncated = true;
      }
    }
    return { text: output.slice(0, maxChars).replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim(), truncated, visited };
  }

  function readOnlyText(node: AgentScannerTreeNode | null | undefined, maxChars = MAX_SUMMARY) { return boundedText(node, maxChars).text; }

  function elementChildren(node: AgentScannerTreeNode | null | undefined): AgentScannerNode[] { return childrenOf(node).filter(child => (child.nodeType ?? 1) === 1) as AgentScannerNode[]; }

  function meaningfulName(value: unknown): boolean {
    const label = String(value || '').trim();
    return label.length > 0 && label.length <= 160 && /[\p{L}]/u.test(label)
      && !/^(?:暂无数据|未知|N\/?A|null|undefined|详情|展开|收起|点击|查看|信用分|评分|缓存命中率|输入价格|输出价格|价格|rank|index|details?|view|expand|collapse)(?:\b|\s|[:：]|$)/i.test(label);
  }

  function visibleTextLeaves(node: AgentScannerNode, maxNodes = 200) {
    return descendants(node, maxNodes).nodes.filter(child => {
      if (elementChildren(child).length) return false;
      for (let ancestor: AgentScannerNode | null = child; ancestor && ancestor !== node; ancestor = parentOf(ancestor)) {
        if (ancestor.tagName === 'BUTTON' || ancestor.getAttribute?.('role') === 'button' || excludedTextNode(ancestor)) return false;
      }
      return Boolean(readOnlyText(child, 161));
    });
  }

  function blockLinkCard(node: AgentScannerNode): boolean {
    if (node.tagName !== 'A' || !node.getAttribute?.('href')) return false;
    const children = elementChildren(node);
    const block = /^(?:block|flex|grid|inline-block|inline-flex|inline-grid)$/.test(safeStyle(node)?.display || '')
      || children.some(child => /^(DIV|SECTION|ARTICLE)$/.test(child.tagName || ''));
    // A normal menu link has one label, perhaps with an icon. Require a
    // compound block and at least three independently rendered text fields.
    return block && children.length > 0 && visibleTextLeaves(node, 160).length >= 3;
  }

  function repeatedChildren(node: AgentScannerNode): AgentScannerNode[] {
    const groups = new Map<string, AgentScannerNode[]>();
    for (const child of elementChildren(node).slice(0, 1000)) {
      if (excludedTextNode(child)) continue;
      const ordinaryCard = /^(DIV|SECTION|ARTICLE|LI)$/.test(child.tagName || '') && elementChildren(child).length >= 2;
      if (!ordinaryCard && !blockLinkCard(child)) continue;
      const key = `${child.tagName}:${String(typeof child.className === 'string' ? child.className : '').split(/\s+/).slice(0, 3).join('.')}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(child);
    }
    return [...groups.values()].filter(group => group.length >= 3).sort((a, b) => b.length - a.length)[0] || [];
  }

  function readableKind(node: AgentScannerNode): AgentScannerRegion | "" {
    if (!node?.tagName || node.closest?.('nav, header, [role="navigation"], #' + OVERLAY_ID) || excludedTextNode(node)) return '';
    const tag = node.tagName.toLowerCase(), role = node.getAttribute?.('role');
    if (tag === 'table' || role === 'table' || role === 'grid') return 'table';
    if (tag === 'ul' || tag === 'ol' || role === 'list') return 'list';
    if (tag === 'main' || tag === 'article' || role === 'main') return 'main';
    if ((tag === 'div' || tag === 'section') && repeatedChildren(node).length >= 3) return 'cards';
    return '';
  }

  function regionName(node: AgentScannerNode, kind: AgentScannerRegion): string {
    const explicit = text(node.getAttribute?.('aria-label') || node.getAttribute?.('title'), 100);
    const heading = node.querySelector?.('h1, h2, h3, caption');
    return explicit || readOnlyText(heading, 100) || ({ table: '数据表格', list: '列表内容', cards: '重复卡片列表', main: '主内容区域' })[kind] || '页面区域';
  }

  function descendants(node: AgentScannerNode | null | undefined, maxNodes = 6000) {
    const result: AgentScannerNode[] = [], stack = [...elementChildren(node)].reverse();
    let visited = 0;
    while (stack.length && visited < maxNodes) {
      const current = stack.pop()!; visited += 1;
      if (excludedTextNode(current)) continue;
      result.push(current);
      for (const child of elementChildren(current).reverse()) stack.push(child);
    }
    return { nodes: result, truncated: stack.length > 0, visited };
  }

  function readRegion(snapshotId: string, elementId: string, expected: AgentScannerExpected = {}) {
    const started = root.performance?.now?.() ?? Date.now();
    const verifyRegion = (): AgentScannerLookup => {
      if (Date.now() >= expected.expiresAt!) return { error: 'ERR_PAGE_READ_TIMEOUT' };
      const snapshot = root.__unkAiAgentSnapshots?.get(snapshotId);
      if (!snapshot || snapshot.taskId !== expected.taskId || snapshot.epoch !== expected.epoch) return { error: 'ERR_SNAPSHOT_EXPIRED' };
      if (root.location.href !== expected.frameUrl || snapshot.url !== expected.frameUrl) return { error: 'ERR_PAGE_CHANGED' };
      const record = snapshot.get(elementId);
      if (!record?.meta.readable || !record.meta.readOnly) return { error: 'ERR_REGION_INVALID' };
      if (!record.element.isConnected || hiddenByAncestor(record.element) || excludedTextNode(record.element)) return { error: 'ERR_ELEMENT_DETACHED' };
      for (let ancestor = parentOf(record.element); ancestor; ancestor = parentOf(ancestor)) {
        if (excludedTextNode(ancestor)) return { error: 'ERR_REGION_INVALID' };
      }
      return { record };
    };
    const initial = verifyRegion();
    if (initial.error) return initial;
    const region = initial.record!.element;
    const query = String(expected.query || '').trim();
    if (query.length > 80) return { error: 'ERR_ACTION_INVALID' };
    const collection = descendants(region);
    const queryTerms = query.toLocaleLowerCase().split(/[\s,，、;；]+/).filter(Boolean);
    const matchesQuery = (value: unknown) => queryTerms.every(term => String(value || '').toLocaleLowerCase().includes(term));
    let source = region, sourceKind: AgentScannerRegion | '' | undefined = initial.record!.meta.regionKind;
    if (sourceKind === 'main') {
      const choices = collection.nodes.map(node => ({ node, kind: readableKind(node) }))
        .filter(choice => ['table', 'list', 'cards'].includes(choice.kind)).slice(0, 32);
      const matching = choices.map(choice => ({ ...choice, matched: matchesQuery(readOnlyText(choice.node, 6000)) }))
        .filter(choice => choice.matched)
        .sort((a, b) => elementChildren(b.node).length - elementChildren(a.node).length);
      if (matching.length) { source = matching[0]!.node; sourceKind = matching[0]!.kind; }
    }
    const table = sourceKind === 'table' ? source : null;
    let rowNodes: AgentScannerNode[] = [], headers: string[] = [];
    if (table) {
      const tableNodes = table === region ? collection.nodes : descendants(table).nodes;
      const tableRows = tableNodes.filter(node => node.tagName === 'TR' || node.getAttribute?.('role') === 'row');
      const headerRow = tableRows.find(row => elementChildren(row).some(cell => cell.tagName === 'TH' || cell.getAttribute?.('role') === 'columnheader'));
      if (headerRow) headers = elementChildren(headerRow).map(cell => readOnlyText(cell, 160));
      rowNodes = tableRows.filter(row => row !== headerRow);
    } else {
      rowNodes = sourceKind === 'list' ? elementChildren(source).filter(node => node.tagName === 'LI' || node.getAttribute?.('role') === 'listitem')
        : sourceKind === 'cards' ? repeatedChildren(source) : [];
    }
    rowNodes = rowNodes.filter(node => !excludedTextNode(node));
    const totalRows = rowNodes.length;
    const rows: AgentScannerRow[] = [];
    let remaining = 32000, truncated = collection.truncated || rowNodes.length > 200, visited = collection.visited;
    for (const row of rowNodes.slice(0, 200)) {
      if (remaining <= 0) { truncated = true; break; }
      const body = boundedText(row, Math.min(800, remaining), 1500);
      visited += body.visited; truncated ||= body.truncated;
      if (!body.text) continue;
      let label = '';
      const result: AgentScannerRow = { label: '', text: body.text, truncated: body.truncated };
      if (table) {
        result.cells = elementChildren(row).filter(cell => /^(TD|TH)$/.test(cell.tagName) || ['cell', 'gridcell', 'rowheader'].includes(cell.getAttribute?.('role')!))
          .slice(0, 30).map((cell, index) => {
            const value = boundedText(cell, 400, 1000);
            result.truncated ||= value.truncated;
            return { label: headers[index] || '', text: value.text };
          });
        const identityColumn = headers.findIndex(header => /商家|供应商|店铺|名称|(?:^|\b)(?:name|merchant|provider|vendor)(?:\b|$)/i.test(header));
        const candidate = identityColumn >= 0 ? result.cells[identityColumn] : result.cells.find((cell, index) =>
          !/排名|序号|排行|序列|^(?:rank|index|no\.?|#)$/i.test(headers[index] || '') && meaningfulName(cell.text));
        label = meaningfulName(candidate?.text) ? candidate!.text : '';
        if (label) result.labelSource = identityColumn >= 0 ? 'table-header' : 'table-cell';
      } else {
        const nodes = descendants(row, 200).nodes;
        const heading = nodes.find(node => /^H[1-4]$/.test(node.tagName) && meaningfulName(readOnlyText(node, 161)));
        const explicit = row.getAttribute?.('aria-label') || referencedText(row);
        const link = nodes.find(node => node.tagName === 'A' && node.getAttribute?.('href') && meaningfulName(readOnlyText(node, 161)));
        const leaf = visibleTextLeaves(row).find(node => meaningfulName(readOnlyText(node, 161)));
        const identity = heading || (!meaningfulName(explicit) ? link || leaf : null);
        const identityText = boundedText(identity, 160);
        label = heading ? identityText.text : meaningfulName(explicit) ? explicit : identityText.text;
        result.truncated ||= identityText.truncated;
        if (label) result.labelSource = heading ? 'heading' : meaningfulName(explicit) ? 'aria-label' : link ? 'link' : 'visible-text';
      }
      result.label = text(label, 160);
      // Include duplicated cell/label text in the transport budget as well.
      let cost = result.text.length + result.label.length + (result.cells || []).reduce((sum, cell) => sum + cell.label.length + cell.text.length, 0);
      if (cost > remaining) { delete result.cells; result.text = result.text.slice(0, Math.max(0, remaining - result.label.length)); cost = result.text.length + result.label.length; result.truncated = true; }
      truncated ||= result.truncated;
      if (!result.text) { truncated = true; break; }
      remaining -= cost; rows.push(result);
    }
    const queryMatched = matchesQuery(headers.join(' ') + '\n' + rows.map(row => row.text).join('\n'));
    if (!queryMatched) rows.length = 0;
    const body = rows.length ? { text: '', truncated: false, visited: 0 } : boundedText(region, 16000, 6000);
    visited += body.visited; truncated ||= body.truncated;
    const after = verifyRegion();
    if (after.error) return after;
    return { ok: true, regionReading: { url: expected.pageUrl, frameUrl: root.location.href, title: root.document.title || '',
      capturedAt: new Date().toISOString(), regionId: expected.regionId, regionKey: stableKey(region), query,
      text: body.text, rows, truncated, totalRows, queryMatched,
      ...(!queryMatched ? { notice: '提供的区域数据中未定位到请求字段；未提供可用于排名的数据行。' } : {}) },
      metrics: { readMs: Math.max(0, (root.performance?.now?.() ?? Date.now()) - started), visitedNodeCount: visited, returnedRowCount: rows.length } };
  }

  function pageSummary() {
    const document = root.document;
    const bodyText = readOnlyText(document.body)
      .replace(/\s+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    const headings = Array.from(document.querySelectorAll<HTMLElement>("h1, h2, h3"))
      .filter((node) => !node.closest?.("[contenteditable]:not([contenteditable='false'])"))
      .slice(0, 12)
      .map((heading) => text(heading.innerText || heading.textContent, 160))
      .filter(Boolean);
    const description = text(document.querySelector("meta[name='description']")?.getAttribute("content"), 300);
    const facts: string[] = [];
    const factPairs: string[] = [];
    const pushFact = (value: unknown) => {
      const raw = String(value || "").replace(/\s+/g, " ").trim();
      if (!raw || raw.length > 240) return;
      const line = raw;
      if (!line || facts.includes(line)) return;
      facts.push(line);
    };
    const factNodes = descendants(document.body, 1600).nodes;
    for (const node of factNodes) {
      if (facts.length >= 16) break;
      if (node.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) continue;
      if (!node.childElementCount) {
        const value = readOnlyText(node, 240);
        if (value && (MONEY_HINT.test(value) || PERCENT_HINT.test(value) || STATUS_HINT.test(value))) {
          pushFact(value);
          const parentText = text(readOnlyText(node.parentElement), 240);
          if (parentText && parentText !== value) factPairs.push(parentText);
        }
      }
    }
    const summary = [
      description,
      headings.length ? `标题结构：${headings.join(" / ")}` : "",
      facts.length
        ? `关键数据：${[...new Set([...factPairs, ...facts])].slice(0, 12).join("；").slice(0, 1200)}`
        : "",
      bodyText.slice(0, MAX_SUMMARY),
    ].filter(Boolean).join("\n\n").slice(0, MAX_SUMMARY);
    const passwordFields = Array.from(document.querySelectorAll("input[type='password']"))
      .filter((input) => isVisible(input)).length;
    const pageText = `${document.title || ""} ${bodyText}`;
    return {
      summary,
      viewport: { width: root.innerWidth || 0, height: root.innerHeight || 0 },
      scroll: scrollState(),
      ...mainContent(),
      scrollY: Math.round(root.scrollY || 0),
      pageHeight: Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0),
      flags: {
        passwordField: passwordFields > 0,
        captcha: CAPTCHA_HINT.test(pageText),
        login: passwordFields > 0 && (LOGIN_HINT.test(document.title || "") || LOGIN_HINT.test(root.location.href)),
        uploadRequiresHandoff: observationCache?.metrics.uploadRequiresHandoff === true,
      },
    };
  }

  function mainContent() {
    const main = root.document.querySelector('main, article, [role="main"], .markdown-section');
    if (!main) return {};
    const heading = main.querySelector?.<HTMLElement>('h1, h2') || null;
    return { content: { heading: text(heading?.innerText || heading?.textContent, 180), text: text(readOnlyText(main), 1200) } };
  }

  function pruneSnapshots() {
    while (root.__unkAiAgentSnapshots!.size >= MAX_SNAPSHOTS) {
      const oldest = root.__unkAiAgentSnapshots!.keys().next().value!;
      root.__unkAiAgentSnapshots!.delete(oldest);
    }
  }

  function semanticContainerLabel(node: AgentScannerNode): { role: string; name: string } | null {
    if (!node?.tagName || ['BODY', 'HTML'].includes(node.tagName)) return null;
    const explicitRole = text(node.getAttribute?.('role'), 40).toLowerCase();
    const tag = node.tagName.toLowerCase();
    let role = '';
    if (['dialog', 'alertdialog', 'form', 'navigation', 'main', 'article', 'table', 'grid', 'row', 'listitem', 'tabpanel', 'menu', 'listbox', 'toolbar', 'complementary', 'region'].includes(explicitRole)) {
      role = explicitRole;
    } else if (tag === 'dialog') role = 'dialog';
    else if (tag === 'form') role = 'form';
    else if (tag === 'nav') role = 'navigation';
    else if (tag === 'main') role = 'main';
    else if (tag === 'article') role = 'article';
    else if (tag === 'table') role = 'table';
    else if (tag === 'tr') role = 'row';
    else if (tag === 'li') role = 'listitem';
    else if (tag === 'header') role = 'banner';
    else if (tag === 'aside') role = 'complementary';
    else if (tag === 'footer') role = 'contentinfo';
    else if (tag === 'section' && (node.getAttribute?.('aria-label') || node.getAttribute?.('aria-labelledby'))) role = 'region';
    if (!role) return null;

    let name = text(node.getAttribute?.('aria-label') || referencedText(node) || node.getAttribute?.('title'), 80);
    if (!name && (role === 'dialog' || role === 'alertdialog' || role === 'table' || role === 'article' || role === 'section' || role === 'region')) {
      const heading = node.querySelector?.('h1, h2, h3, caption');
      if (heading) name = readOnlyText(heading, 80);
    }
    if (!name && (role === 'row' || role === 'listitem')) {
      const ownParts: string[] = [];
      for (const child of childrenOf(node)) {
        const type = child.nodeType ?? 1;
        if (type === 3 || type === 4) {
          const piece = text(child.nodeValue ?? child.data, 64);
          if (piece) ownParts.push(piece);
        } else if (type === 1 && !interactive(child as AgentScannerNode) && !excludedTextNode(child)) {
          const piece = readOnlyText(child, 64).replace(/\n+/g, ' ');
          if (piece) ownParts.push(piece);
        }
        if (ownParts.join(' ').length >= 64) break;
      }
      name = text(ownParts.join(' '), 64) || readOnlyText(node, 64).replace(/\n+/g, ' ');
    }
    if (!name) {
      try {
        const aria = root.__unkAiAriaSnapshot?.ariaIdentityOf?.(node);
        if (aria?.name) name = text(aria.name, 80);
      } catch { /* Ignore optional aria-snapshot failures. */ }
    }
    return { role, name };
  }

  function buildAriaOutline(found: AgentScannerNode[], ids: Map<Element, string>, observed: Array<{ id: string; role: string; name: string; disabled?: boolean; state?: Record<string, unknown>; readOnly?: boolean; scrollOnly?: boolean }>): string {
    if (!found.length) return '';
    type TreeNode = { key: string; label: string; children: Map<string, TreeNode>; items: string[] };
    const rootNode: TreeNode = { key: 'root', label: '', children: new Map(), items: [] };
    const observedById = new Map(observed.map(item => [item.id, item]));
    const containerIds = new Set<string>();

    for (const element of found) {
      let parent = parentOf(element);
      for (let depth = 0; parent && depth < 24; depth += 1, parent = parentOf(parent)) {
        const containerId = ids.get(parent);
        if (containerId && semanticContainerLabel(parent)) containerIds.add(containerId);
      }
    }

    for (const element of found) {
      const id = ids.get(element);
      const info = id ? observedById.get(id) : null;
      if (!id || !info) continue;
      if (containerIds.has(id) && (info.readOnly || info.scrollOnly)) continue;
      const chain: { key: string; label: string }[] = [];
      let parent = parentOf(element);
      for (let depth = 0; parent && depth < 24 && chain.length < 4; depth += 1, parent = parentOf(parent)) {
        const container = semanticContainerLabel(parent);
        if (!container) continue;
        const containerId = ids.get(parent);
        const label = `${container.role}${container.name ? ` "${container.name.replace(/"/g, "'")}"` : ''}${containerId ? ` [${containerId}]` : ''}`;
        chain.unshift({ key: stableKey(parent), label });
      }
      let cursor = rootNode;
      for (const ancestor of chain) {
        let child = cursor.children.get(ancestor.key);
        if (!child) {
          child = { key: ancestor.key, label: ancestor.label, children: new Map(), items: [] };
          cursor.children.set(ancestor.key, child);
        }
        cursor = child;
      }
      const flags: string[] = [];
      if (info.disabled) flags.push('disabled');
      if (info.readOnly) flags.push('readonly');
      if (info.scrollOnly) flags.push('scrollable');
      if (info.state?.checked !== undefined) flags.push(`checked=${String(info.state.checked)}`);
      if (info.state?.expanded !== undefined) flags.push(`expanded=${String(info.state.expanded)}`);
      if (info.state?.selected !== undefined) flags.push(`selected=${String(info.state.selected)}`);
      if (info.state?.current) flags.push(`current=${String(info.state.current)}`);
      const safeName = text(info.name, 90).replace(/"/g, "'");
      const line = `${info.role || 'element'}${safeName ? ` "${safeName}"` : ''} [${id}]${flags.length ? ` (${flags.join(', ')})` : ''}`;
      cursor.items.push(line);
    }

    const lines: string[] = [];
    let chars = 0;
    let truncated = false;
    const pushLine = (line: string) => {
      if (chars + line.length + 1 > MAX_ARIA_TREE) { truncated = true; return false; }
      lines.push(line);
      chars += line.length + 1;
      return true;
    };
    const emit = (node: TreeNode, depth: number) => {
      if (truncated || depth > 6) return;
      const indent = '  '.repeat(depth);
      for (const item of node.items) {
        if (!pushLine(`${indent}- ${item}`)) return;
      }
      for (const child of node.children.values()) {
        if (!pushLine(`${indent}- ${child.label}`)) return;
        emit(child, depth + 1);
        if (truncated) return;
      }
    };
    emit(rootNode, 0);
    if (truncated && lines.length) lines.push('... (aria_tree truncated)');
    return lines.join('\n');
  }

  function collectAlerts(discovered: AgentScannerNode[] = []): string[] {
    let queried: ArrayLike<AgentScannerNode> = [];
    try {
      queried = root.document.querySelectorAll?.('[role="alert"], [role="status"], [aria-live="assertive"], [aria-live="polite"]') || [];
    } catch { queried = []; }
    const candidates = [...discovered];
    for (let index = 0; index < Math.min(queried.length, 40); index += 1) {
      const node = queried[index];
      if (node && !candidates.includes(node)) candidates.push(node);
    }
    const results: string[] = [];
    const seen = new Set<string>();
    let totalChars = 0;
    for (const node of candidates) {
      if (!node || !isAlertNode(node) || !isVisible(node)) continue;
      const message = readOnlyText(node, 200).replace(/\n+/g, ' ').trim();
      if (!message || seen.has(message)) continue;
      if (totalChars + message.length > 1000) break;
      seen.add(message);
      results.push(message);
      totalChars += message.length;
      if (results.length >= MAX_ALERTS) break;
    }
    return results;
  }

  function pageLoading(): boolean {
    const doc = root.document;
    if (doc.readyState && doc.readyState !== 'complete') return true;
    const htmlBusy = doc.documentElement?.getAttribute?.('aria-busy') === 'true';
    const bodyBusy = doc.body?.getAttribute?.('aria-busy') === 'true';
    if (htmlBusy || bodyBusy) return true;
    const main = doc.querySelector?.('main, [role="main"]');
    if (main?.getAttribute?.('aria-busy') === 'true' && isVisible(main)) return true;
    try {
      const loaders = doc.querySelectorAll?.(
        '.semi-spin-spinning, .ant-spin-spinning, .el-loading-mask, .n-spin-content--spinning, .loading-mask, .loading-overlay, .page-loading, [role="progressbar"][aria-busy="true"]'
      ) || [];
      for (let i = 0; i < Math.min(loaders.length, 20); i++) {
        const node = loaders[i];
        if (!node || !isVisible(node)) continue;
        const rect = visibleRect(node);
        if (!rect) continue;
        if (rect.right - rect.left >= 120 && rect.bottom - rect.top >= 80) return true;
      }
    } catch { /* Ignore optional loader inspection failures. */ }
    return false;
  }

  function scan(snapshotId: string, options: AgentScannerOwner & { maxElements?: number; checkHit?: boolean } = {}) {
    if (!snapshotId || typeof snapshotId !== "string") {
      return { error: "ERR_SNAPSHOT_INVALID", message: "缺少快照 ID。" };
    }
    if (!enableTakeoverGuard(options.taskId, options.epoch)) {
      return { error: "ERR_TASK_PAUSED", message: "任务已暂停，请确认后继续。" };
    }
    const limit = Math.min(MAX_ELEMENTS, Math.max(1, Number(options.maxElements) || MAX_ELEMENTS));
    const started = root.performance?.now?.() ?? Date.now();
    const checkHit = options.checkHit === true && root === root.top;
    if (checkHit) settlePortalAnimations();
    observationCache = { styles: new WeakMap(), rects: new WeakMap(), metrics: {} };
    try {
    const { selected: found, alertNodes, portalControls } = collectElements(limit, checkHit);
    const ids = new Map(found.map((element, index) => [element, `e${index + 1}`]));
    const records = new Map<string, AgentScannerRecord>() as AgentScannerSnapshot;
    records.taskId = String(options.taskId || "");
    records.epoch = options.epoch;
    records.url = root.location.href;
      records.createdAt = Date.now();
    const elements = [];
    let index = 0;
    for (const element of found) {
      index += 1;
      const id = `e${index}`;
      const meta = metaOf(element);
      const uploadAnchor = visibleUploadLabel(element);
      const choiceAnchor = visibleChoiceLabel(element);
      const fileOverlayParent = transparentUploadArea(element);
      const portal = portalControls.get(element);
      const visualTarget = uploadAnchor || choiceAnchor || element;
      let bounds;
      try {
        const rect = rectOf(visualTarget);
        bounds = {
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          top: Math.round(rect.top),
          left: Math.round(rect.left),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      } catch {
        bounds = null;
      }
      records.set(id, { element, meta, bounds, ...(portal ? { portal } : {}), ...(uploadAnchor ? { uploadAnchor,
        uploadAnchorSignature: semanticSignature(metaOf(uploadAnchor)) } : {}),
        ...(choiceAnchor ? { choiceAnchor, choiceAnchorSignature: semanticSignature(metaOf(choiceAnchor)) } : {}),
        ...(fileOverlayParent ? { fileOverlayParent,
          fileOverlayAnchorSignature: semanticSignature(metaOf(fileOverlayParent)) } : {}) });
      const placement = layoutOf(element, ids, visualTarget);
      if (portal) placement.layout.visible = true;
      // Read only. A partially visible control may still need scrolling.
      if (checkHit && bounds && bounds.x >= 0 && bounds.x < root.innerWidth && bounds.y >= 0 && bounds.y < root.innerHeight) {
        const result = centerHitResult(visualTarget, bounds.x, bounds.y, Boolean(choiceAnchor));
        placement.layout.centerHit = result.hit;
        if (!result.hit && result.blocker) placement.layout.hitBlocker = result.blocker;
      }
      elements.push({ id, ...meta, ...placement,
        ...(bounds ? { rect: { x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height } } : {}),
        ...(meta.href ? { navigation: { kind: navigationKind(meta.href) } } : {}) });
    }
    if (!root.__unkAiAgentSnapshots) root.__unkAiAgentSnapshots = new Map();
    pruneSnapshots();
    root.__unkAiAgentSnapshots.set(snapshotId, records);
    const summary = pageSummary();
    const ariaTree = buildAriaOutline(found, ids, elements);
    const alerts = collectAlerts(alertNodes);
    return {
      snapshotId,
      isTop: root.top === root,
      url: root.location.href,
      title: root.document.title || "",
      elements,
      ...(ariaTree ? { ariaTree } : {}),
      ...(alerts.length ? { alerts } : {}),
      ...summary,
      ...(checkHit ? {
        ...(root.document.readyState ? { readyState: root.document.readyState } : {}),
        loading: pageLoading(),
        ...(isHiddenDocument() ? { hidden: true } : {}),
      } : {}),
      metrics: { ...observationCache.metrics, returnedCount: elements.length,
        scanMs: Math.max(0, (root.performance?.now?.() ?? Date.now()) - started) },
    };
    } finally { observationCache = null; }
  }

  function recordFor(snapshotId: string, elementId: string): AgentScannerLookup {
    const snapshot = root.__unkAiAgentSnapshots?.get(snapshotId);
    if (!snapshot) return { error: "ERR_SNAPSHOT_EXPIRED", message: "页面快照已过期，请重新观察。" };
    const record = snapshot.get(elementId);
    if (!record || !record.element) return { error: "ERR_ELEMENT_NOT_FOUND", message: "目标元素不在当前快照中。" };
    return { record };
  }

  function sameOwner(owner: AgentScannerOwner | null | undefined, taskId?: string, epoch?: number) {
    return owner && (!taskId || owner.taskId === taskId) && (epoch === undefined || owner.epoch === epoch);
  }

  function removeTakeoverGuard(taskId?: string, epoch?: number) {
    if (!sameOwner(takeoverGuard, taskId, epoch)) return;
    for (const name of TAKEOVER_EVENTS) root.removeEventListener?.(name, takeoverGuard!.handler, true);
    takeoverGuard = null;
  }

  function blockTakeoverEvent(event: Event): void {
    if (event.cancelable !== false) event.preventDefault?.();
    event.stopImmediatePropagation?.();
  }

  // A pointerdown cancellation alone does not suppress its later browser click.
  function suppressTakeoverClick(pointerdown: Event & { pointerId?: number }) {
    releaseTakeoverClick?.();
    let timer: number | undefined;
    const matchesPointer = (event: Event & { pointerId?: number }) => !Number.isFinite(pointerdown.pointerId)
      || !Number.isFinite(event.pointerId) || event.pointerId === pointerdown.pointerId;
    const release = () => {
      root.clearTimeout?.(timer);
      root.removeEventListener?.("pointerup", swallow, true);
      root.removeEventListener?.("click", swallow, true);
      root.removeEventListener?.("pointercancel", interrupted, true);
      root.removeEventListener?.("blur", interrupted, true);
      if (releaseTakeoverClick === release) releaseTakeoverClick = null;
    };
    const interrupted = (event: Event) => {
      if (event.isTrusted && (event.type === "blur" ? event.target === root : matchesPointer(event))) release();
    };
    const swallow = (event: Event) => {
      if (!event.isTrusted || !matchesPointer(event)) return;
      blockTakeoverEvent(event);
      if (event.type === "click") release();
      else {
        // Long presses remain protected until release; only the missing-click
        // tail needs a deadline after pointerup has actually arrived.
        root.clearTimeout?.(timer);
        timer = root.setTimeout?.(release, 1200);
      }
    };
    root.addEventListener?.("pointerup", swallow, { capture: true, passive: false });
    root.addEventListener?.("click", swallow, { capture: true, passive: false });
    root.addEventListener?.("pointercancel", interrupted, true);
    root.addEventListener?.("blur", interrupted, true);
    releaseTakeoverClick = release;
  }

  function enableTakeoverGuard(taskId = "", epoch = 0) {
    taskId = String(taskId || "");
    if (!taskId) return true;
    if (cancelledTasks.has(taskId) && epoch <= cancelledTasks.get(taskId)!) return false;
    if (sameOwner(takeoverGuard, taskId, epoch)) return true;
    if (takeoverGuard?.taskId === taskId && takeoverGuard.epoch > epoch) return false;
    removeTakeoverGuard();
    const handler = (event: Event) => {
      if (!event.isTrusted || performing) return;
      if (cdpClickGuard && Date.now() < cdpClickGuard.expiresAt
        && cdpClickGuard.taskId === taskId && cdpClickGuard.epoch === epoch
        && (event.type === "pointerdown" || event.type === "click")) {
        const ptr = event as MouseEvent;
        if (!Number.isFinite(ptr.clientX) || !Number.isFinite(ptr.clientY)
          || Math.hypot(ptr.clientX - cdpClickGuard.x, ptr.clientY - cdpClickGuard.y) <= 16) return;
      }
      const reason = event.type === "wheel" ? "user-scrolled-page"
        : event.type === "keydown" ? "user-typed-page"
          : ["beforeinput", "input"].includes(event.type) ? "user-edited-page" : "user-clicked-page";
      blockTakeoverEvent(event);
      if (event.type === "pointerdown") suppressTakeoverClick(event);
      cancelTask(taskId, epoch); // Revoke local action targets before asynchronous messaging.
      try {
        if (root.CustomEvent) root.dispatchEvent?.(new root.CustomEvent(OVERLAY_EVENT, { detail: { taskId, reason } }));
      } catch { /* Browser messaging below is the authoritative notification. */ }
      try {
        root.chrome?.runtime?.sendMessage?.({ type: "AGENT_TAKEOVER", taskId, reason }).catch?.(() => {});
      } catch { /* A disconnected extension must not restore revoked snapshots. */ }
    };
    takeoverGuard = { taskId, epoch, handler };
    for (const name of TAKEOVER_EVENTS) root.addEventListener?.(name, handler, { capture: true, passive: false });
    return true;
  }

  function cancelTask(taskId: string, epoch?: number): { ok: true } {
    let cancelledEpoch = epoch;
    if (sameOwner(takeoverGuard, taskId, epoch)) cancelledEpoch ??= takeoverGuard!.epoch;
    for (const [id, snapshot] of root.__unkAiAgentSnapshots || []) {
      if (sameOwner(snapshot, taskId, epoch)) {
        cancelledEpoch = Math.max(Number(cancelledEpoch) || 0, Number(snapshot.epoch) || 0);
        root.__unkAiAgentSnapshots!.delete(id);
      }
    }
    if (Number.isFinite(cancelledEpoch)) cancelledTasks.set(taskId, Math.max(cancelledTasks.get(taskId) ?? -1, cancelledEpoch!));
    for (const pending of pendingSettlements) if (sameOwner(pending, taskId, epoch)) pending.finish();
    for (const [id, probe] of uploadReceiptProbes) if (sameOwner(probe, taskId, epoch)) uploadReceiptProbes.delete(id);
    for (const read of uploadReceiptReads) if (sameOwner(read, taskId, epoch)) read.controller.abort();
    removeOverlay(taskId, epoch);
    return { ok: true };
  }

  function inspect(snapshotId: string, elementId: string, { checkOverlayMeaning = true } = {}): AgentScannerInspect {
    const failure = (result: AgentScannerLookup) => {
      const trace: AgentScannerTrace = { stage: 'inspect', stages: [] };
      traceStage(trace, 'inspect', root.__unkAiAgentSnapshots?.get(snapshotId)?.get(elementId)?.element);
      return diagnosticResult(result, trace);
    };
    if (!root.__unkAiAgentSnapshots?.has(snapshotId)) return failure({ error: "ERR_SNAPSHOT_EXPIRED", message: "页面快照已过期。" });
    let element = root.document.activeElement;
    if (elementId) {
      const found = verify(snapshotId, elementId, { ignoreMoved: true, checkOverlayMeaning, allowPreScrollPortal: true });
      if (found.error) return failure(found);
      element = found.record!.element;
    }
    const meta = element?.tagName ? metaOf(element, { checkOverlayMeaning }) : {};
    return { meta, signature: semanticSignature(meta), url: root.location.href };
  }

  function inViewport(rect: AgentScannerRect): boolean {
    return rect.bottom > 0 && rect.top < root.innerHeight && rect.right > 0 && rect.left < root.innerWidth;
  }

  function verify(snapshotId: string, elementId: string, { editable = false, ignoreMoved = false, checkOverlayMeaning = true, allowPreScrollPortal = false } = {}): AgentScannerLookup {
    const found = recordFor(snapshotId, elementId);
    if (found.error) return found;
    const { record } = found as { record: AgentScannerRecord };
    const element = record!.element;
    if (!element.isConnected) return { error: "ERR_ELEMENT_DETACHED", message: "目标元素已从页面移除，请重新观察。" };
    const visualTarget = record.uploadAnchor || record.choiceAnchor || element;
    if (record.uploadAnchor && (visibleUploadLabel(element) !== record.uploadAnchor
      || semanticSignature(metaOf(record.uploadAnchor)) !== record.uploadAnchorSignature)) {
      return { error: 'ERR_ELEMENT_CHANGED', message: '上传标签的关联、可见性或含义已变化，请重新观察并确认。' };
    }
    if (record.choiceAnchor && (visibleChoiceLabel(element) !== record.choiceAnchor
      || semanticSignature(metaOf(record.choiceAnchor)) !== record.choiceAnchorSignature)) {
      return { error: 'ERR_ELEMENT_CHANGED', message: '选项标签的关联、可见性或含义已变化，请重新观察并确认。' };
    }
    if (record.fileOverlayParent && (transparentUploadArea(element, { requireUploadMeaning: checkOverlayMeaning }) !== record.fileOverlayParent
      || (checkOverlayMeaning && semanticSignature(metaOf(record.fileOverlayParent)) !== record.fileOverlayAnchorSignature))) {
      return { error: 'ERR_ELEMENT_CHANGED', message: '透明上传区域的归属、可见性或命中目标已变化，请重新观察并确认。' };
    }
    const portalOk = Boolean(record.portal && isPortalControlVisible(visualTarget, record.portal, {
      requireInViewport: !allowPreScrollPortal,
      allowHiddenOpacity: isHiddenDocument(),
    }));
    if (!isVisible(visualTarget) && !portalOk && !record.fileOverlayParent) return { error: "ERR_ELEMENT_NOT_FOUND", message: "目标元素当前不可见，请重新观察。" };
    if (element.disabled || element.getAttribute?.("aria-disabled") === "true"
      || visualTarget.getAttribute?.('aria-disabled') === 'true' || record.fileOverlayParent?.getAttribute?.('aria-disabled') === 'true') {
      return { error: "ERR_ELEMENT_DISABLED", message: "目标元素当前不可用。" };
    }
    if (editable && element.tagName?.toLowerCase() === "input" && element.type === "password") {
      return { error: "ERR_CREDENTIAL_BLOCKED", message: "密码字段不允许自动输入。" };
    }
    let rect;
    try {
      rect = visualTarget.getBoundingClientRect();
    } catch {
      return { error: "ERR_ELEMENT_NOT_FOUND", message: "无法读取目标元素位置。" };
    }
    if (!rect || rect.width < 2 || rect.height < 2) {
      return { error: "ERR_ELEMENT_NOT_FOUND", message: "目标元素尺寸异常，请重新观察。" };
    }
    if (!ignoreMoved && record.bounds && inViewport(rect)) {
      const moved = Math.hypot(
        (rect.left + rect.width / 2) - record.bounds.x,
        (rect.top + rect.height / 2) - record.bounds.y,
      );
      if (moved > 8) {
        return { error: "ERR_ELEMENT_MOVED", message: "页面布局已变化，请重新观察后再操作。" };
      }
    }
    return { record, rect };
  }

  function describeBlocker(top: Element | null): string {
    if (!top) return '无命中元素';
    const tag = String(top.tagName || 'element').toLowerCase();
    const rawClass = typeof top.getAttribute === 'function' ? (top.getAttribute('class') || '') : '';
    const firstClass = rawClass.split(/\s+/).find(token => /^[a-z0-9_-]{1,40}$/i.test(token));
    const role = typeof top.getAttribute === 'function' ? (top.getAttribute('role') || '').trim() : '';
    const suffix = firstClass ? `.${firstClass}` : (/^[a-z0-9_-]{1,24}$/i.test(role) ? `[role=${role}]` : '');
    return `${tag}${suffix}`.slice(0, 60);
  }

  function centerHitResult(element: Element, x: number, y: number, choice: boolean): { hit: boolean; blocker?: string } {
    try {
      const top = deepElementFromPoint(x, y);
      if (top && (containsHit(element, top) || (!choice && top.contains(element)))) return { hit: true };
      return { hit: false, blocker: describeBlocker(top) };
    } catch {
      return { hit: false, blocker: '命中检测异常' };
    }
  }

  function centerHit(element: Element, x: number, y: number, choice: boolean): boolean {
    return centerHitResult(element, x, y, choice).hit;
  }

  function verifyAfterScroll(snapshotId: string, elementId: string, { editable = false } = {}): AgentScannerLookup {
    const found = verify(snapshotId, elementId, { editable, ignoreMoved: true, allowPreScrollPortal: true });
    if (found.error) return found;
    const element = found.record!.choiceAnchor || found.record!.element;
    try {
      element.scrollIntoView({ block: "center", inline: "center" });
    } catch {
      // Some elements reject scrollIntoView; the hit test below decides.
    }
    // Scrolling can synchronously replace or relink a styled native control.
    const current = verify(snapshotId, elementId, { editable, ignoreMoved: true });
    if (current.error) return current;
    const rect = element.getBoundingClientRect?.();
    if (!rect || !inViewport(rect)) {
      return { error: "ERR_ELEMENT_OCCLUDED", message: "目标元素不在可点击区域。" };
    }
    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.round(rect.top + rect.height / 2);
    if (!centerHit(element, x, y, Boolean(found.record!.choiceAnchor))) {
      return { error: "ERR_ELEMENT_OCCLUDED", message: "目标元素被其他元素遮挡。" };
    }
    return { record: found.record, rect };
  }

  function setNativeValue(element: AgentScannerNode, value: string): void {
    const tag = element.tagName.toLowerCase();
    const prototype = tag === 'select' ? root.HTMLSelectElement?.prototype
      : tag === "textarea" ? root.HTMLTextAreaElement?.prototype : root.HTMLInputElement?.prototype;
    const descriptor = prototype ? Object.getOwnPropertyDescriptor(prototype, "value") : null;
    if (descriptor?.set) descriptor.set.call(element, value);
    else element.value = value;
  }

  function dispatchInput(element: Element): void {
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function traceStage(trace: AgentScannerTrace, stage: string, element?: AgentScannerNode | null, fields: Record<string, unknown> = {}): void {
    try {
      trace.stage = stage;
      if (trace.stages.length >= 16) return;
      const tag = String(element?.tagName || '').toLowerCase();
      const inputType = String(element?.type || '').toLowerCase();
      trace.stages.push({ stage,
        ...(['input', 'textarea', 'select', 'button', 'div', 'span'].includes(tag) ? { tag } : {}),
        ...(['text', 'search', 'email', 'url', 'tel', 'number', 'password', 'hidden', 'file', 'button', 'submit'].includes(inputType) ? { inputType } : {}),
        ...(element ? { connected: element.isConnected === true,
          readOnly: element.readOnly === true || element.getAttribute?.('aria-readonly') === 'true',
          disabled: element.disabled === true || element.getAttribute?.('aria-disabled') === 'true',
          focused: root.document.activeElement === element } : {}),
        ...fields });
    } catch { /* Metadata collection cannot prevent or repeat the action. */ }
  }

  function diagnosticResult<T extends AgentScannerResult>(result: T, trace: AgentScannerTrace): T {
    try {
      return { ...result, diagnostics: { version: 1, stages: trace.stages,
        ...(trace.executionStatus ? { executionStatus: trace.executionStatus } : {}),
        ...(Number.isFinite(trace.snapshotAgeMs) ? { snapshotAgeMs: trace.snapshotAgeMs } : {}),
        ...(trace.changedFields?.length ? { changedFields: trace.changedFields } : {}),
        ...(result?.error || result?.ok === false ? { failureStage: trace.stage,
          ...(trace.errorName ? { errorName: trace.errorName } : {}) } : {}) } };
    } catch { return result; }
  }

  function traceFailure(trace: AgentScannerTrace, error: { name?: string } | undefined) {
    try {
      if (['Error', 'TypeError', 'InvalidStateError', 'NotAllowedError', 'SecurityError', 'NotFoundError'].includes(error?.name!)) trace.errorName = error!.name;
    } catch { /* Never retain an external exception message. */ }
  }

  function dispatchPointerSequence(element: AgentScannerNode, rect: DOMRect | undefined, types: readonly string[], { fallbackEvent = false } = {}): void {
    const clientX = rect ? Math.round(rect.left + rect.width / 2) : 0;
    const clientY = rect ? Math.round(rect.top + rect.height / 2) : 0;
    const hasPointer = typeof root.PointerEvent === 'function';
    const hasMouse = typeof root.MouseEvent === 'function';
    if (!hasPointer && !hasMouse && !fallbackEvent) return;
    for (const type of types) {
      const bubbles = !type.endsWith('enter') && !type.endsWith('leave');
      const isDown = type === 'pointerdown' || type === 'mousedown';
      const isUp = type === 'pointerup' || type === 'mouseup';
      const init = { bubbles, cancelable: bubbles, clientX, clientY, button: 0, buttons: isDown ? 1 : 0 };
      let event: Event | null = null;
      try {
        if (type.startsWith('pointer') && hasPointer) event = new root.PointerEvent(type, { ...init, pointerType: 'mouse', isPrimary: true });
        else if (type.startsWith('mouse') && hasMouse) event = new root.MouseEvent(type, init);
        else if (fallbackEvent && typeof root.Event === 'function') event = new root.Event(type, { bubbles, cancelable: bubbles });
      } catch {
        if (fallbackEvent && typeof root.Event === 'function') event = new root.Event(type, { bubbles, cancelable: bubbles });
      }
      if (event) {
        try { element.dispatchEvent?.(event); } catch { /* Best effort pointer dispatch. */ }
      }
    }
  }

  function performClick(snapshotId: string, elementId: string, trace: AgentScannerTrace): AgentScannerResult {
    const found = verify(snapshotId, elementId, { allowPreScrollPortal: true });
    if (found.error) return found;
    const element = found.record!.element;
    const visualTarget = found.record!.choiceAnchor || element;
    try {
      visualTarget.scrollIntoView({ block: "center", inline: "center" });
    } catch {
      // Best effort; click still works for programmatically focusable nodes.
    }
    const verified = verifyAfterScroll(snapshotId, elementId);
    if (verified.error) return verified;
    const target = verified.record!.choiceAnchor || verified.record!.element;
    try {
      if (!verified.record!.choiceAnchor) verified.record!.element.focus?.({ preventScroll: true });
    } catch {
      // Focus is best effort.
    }
    trace.executionStatus = 'started';
    dispatchPointerSequence(target, verified.rect, ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup']);
    target.click!();
    return {
      ok: true,
      message: `已点击「${verified.record!.meta.name || '目标元素'}」`,
      url: root.location.href,
      title: root.document.title || "",
    };
  }

  function dispatchWrapperEnter(element: AgentScannerNode, rect: DOMRect | undefined): void {
    const baseW = rect?.width || 0;
    const baseH = rect?.height || 0;
    let parent = parentOf(element);
    for (let depth = 0; parent && depth < 3; depth += 1, parent = parentOf(parent)) {
      const tag = String(parent.tagName || '').toUpperCase();
      if (!tag || /^(BODY|HTML|MAIN|HEADER|NAV|SECTION|ARTICLE|ASIDE|FOOTER)$/.test(tag)) break;
      try {
        const pRect = parent.getBoundingClientRect?.();
        if (pRect && (pRect.width > baseW + 48 || pRect.height > baseH + 48)) break;
      } catch { break; }
      dispatchPointerSequence(parent as AgentScannerNode, rect, ['pointerenter', 'mouseenter'], { fallbackEvent: true });
    }
  }

  function performHover(snapshotId: string, elementId: string, trace: AgentScannerTrace): AgentScannerResult {
    const found = verifyAfterScroll(snapshotId, elementId);
    if (found.error) return found;
    const target = found.record!.choiceAnchor || found.record!.element;
    trace.executionStatus = 'started';
    dispatchPointerSequence(target, found.rect, ['pointerover', 'mouseover', 'pointerenter', 'mouseenter', 'pointermove', 'mousemove'], { fallbackEvent: true });
    dispatchWrapperEnter(target, found.rect);
    return {
      ok: true,
      hovered: true,
      ...(found.rect ? { x: Math.round(found.rect.left + found.rect.width / 2), y: Math.round(found.rect.top + found.rect.height / 2) } : {}),
      message: `已悬停在「${found.record!.meta.name || '目标元素'}」上`,
      url: root.location.href,
      title: root.document.title || "",
    };
  }

  function prepareCdpClick(snapshotId: string, elementId: string, expected: AgentScannerExpected = {}): AgentScannerResult {
    const snapshot = root.__unkAiAgentSnapshots?.get(snapshotId);
    if (!snapshot || snapshot.taskId !== expected.taskId || snapshot.epoch !== expected.epoch) {
      return { error: "ERR_SNAPSHOT_EXPIRED", message: "任务或页面快照已失效。" };
    }
    if (snapshot.url !== root.location.href || originOfUrl(root.location.href) !== expected.frameOrigin) {
      return { error: "ERR_PAGE_CHANGED", message: "页面地址已变化，不能执行点击。" };
    }
    const current = inspect(snapshotId, elementId);
    if (current.error) return current;
    let expectedMeta;
    try { expectedMeta = JSON.parse(expected.signature!); } catch { /* Invalid signature never authorizes. */ }
    if (!expectedMeta || typeof expectedMeta !== 'object' || changedSemanticFields(expectedMeta, current.meta).length) {
      return { error: "ERR_ELEMENT_CHANGED", message: "目标元素已变化，不能执行点击。" };
    }
    const visualTarget = snapshot.get(elementId)?.choiceAnchor || snapshot.get(elementId)?.element;
    try { visualTarget?.scrollIntoView({ block: "center", inline: "center" }); } catch { /* Best effort. */ }
    const found = verifyAfterScroll(snapshotId, elementId);
    if (found.error) return found;
    const x = Math.round(found.rect!.left + found.rect!.width / 2);
    const y = Math.round(found.rect!.top + found.rect!.height / 2);
    cdpClickGuard = { taskId: String(expected.taskId || ""), epoch: Number(expected.epoch) || 0, x, y, expiresAt: Date.now() + 2500 };
    return { ok: true, x, y };
  }

  function finishCdpClick(taskId: string, epoch?: number): { ok: true } {
    if (cdpClickGuard && sameOwner(cdpClickGuard, taskId, epoch)) cdpClickGuard = null;
    return { ok: true };
  }

  function prepareCdpType(snapshotId: string, elementId: string, expected: AgentScannerExpected = {}): AgentScannerResult {
    const snapshot = root.__unkAiAgentSnapshots?.get(snapshotId);
    if (!snapshot || snapshot.taskId !== expected.taskId || snapshot.epoch !== expected.epoch) {
      return { error: "ERR_SNAPSHOT_EXPIRED", message: "任务或页面快照已失效。" };
    }
    if (snapshot.url !== root.location.href || originOfUrl(root.location.href) !== expected.frameOrigin) {
      return { error: "ERR_PAGE_CHANGED", message: "页面地址已变化，不能执行底层输入兜底。" };
    }
    const current = inspect(snapshotId, elementId);
    if (current.error) return current;
    let expectedMeta;
    try { expectedMeta = JSON.parse(expected.signature!); } catch { /* Invalid signature never authorizes. */ }
    if (!expectedMeta || typeof expectedMeta !== 'object' || changedSemanticFields(expectedMeta, current.meta).length) {
      return { error: "ERR_ELEMENT_CHANGED", message: "目标元素已变化，不能执行底层输入兜底。" };
    }
    const found = verifyAfterScroll(snapshotId, elementId, { editable: true });
    if (found.error) return found;
    const element = found.record!.element;
    if (!element.isContentEditable && !["input", "textarea"].includes(element.tagName.toLowerCase())) {
      return { error: "ERR_NOT_EDITABLE", message: "目标不是可编辑元素。" };
    }
    try {
      performing = true;
      element.focus?.({ preventScroll: true });
      if (element.isContentEditable) {
        const selection = root.getSelection?.();
        const range = root.document.createRange?.();
        if (selection && range) {
          range.selectNodeContents(element);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      } else {
        element.select?.();
      }
    } finally {
      performing = false;
    }
    const rect = found.rect!;
    const hadValue = element.isContentEditable ? Boolean(element.textContent) : Boolean(element.value);
    return {
      ok: true,
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      isContentEditable: Boolean(element.isContentEditable),
      hadValue,
    };
  }

  function verifyCdpType(snapshotId: string, elementId: string, expectedText: string, expected: AgentScannerExpected = {}): AgentScannerResult {
    const snapshot = root.__unkAiAgentSnapshots?.get(snapshotId);
    if (!snapshot || snapshot.taskId !== expected.taskId || snapshot.epoch !== expected.epoch) {
      return { error: "ERR_SNAPSHOT_EXPIRED", message: "任务或页面快照已失效。" };
    }
    if (snapshot.url !== root.location.href || originOfUrl(root.location.href) !== expected.frameOrigin) {
      return { error: "ERR_PAGE_CHANGED", message: "底层输入后页面地址已变化。" };
    }
    const current = inspect(snapshotId, elementId);
    if (current.error) return current;
    let expectedMeta;
    try { expectedMeta = JSON.parse(expected.signature!); } catch { /* Invalid signature never authorizes. */ }
    if (!expectedMeta || typeof expectedMeta !== 'object' || changedSemanticFields(expectedMeta, current.meta).length) {
      return { error: "ERR_ELEMENT_CHANGED", message: "底层输入后元素语义已变化。" };
    }
    const found = recordFor(snapshotId, elementId);
    if (found.error) return found;
    const element = found.record!.element;
    const value = String(expectedText ?? "");
    const actual = element.isContentEditable ? String(element.textContent || "") : String(element.value ?? "");
    const expectedTail = value.slice(-5);
    const matched = Boolean((!value && actual.length === 0) || (value && actual.includes(expectedTail)));
    return {
      ok: true,
      matched,
      actualChars: actual.length,
      message: matched ? `已通过底层输入在「${found.record!.meta.name || '输入框'}」写入 ${value.length} 个字符` : "底层输入后仍未核实写入结果。",
    };
  }

  function performType(snapshotId: string, elementId: string, args: AgentScannerArgs, trace: AgentScannerTrace): AgentScannerResult {
    traceStage(trace, 'target', root.__unkAiAgentSnapshots?.get(snapshotId)?.get(elementId)?.element);
    const found = verifyAfterScroll(snapshotId, elementId, { editable: true });
    if (found.error) return found;
    const element = found.record!.element;
    try {
      element.focus?.({ preventScroll: true });
    } catch {
      // Best effort.
    }
    traceStage(trace, 'focus', element, { visible: true });
    const value = String(args.text ?? "");
    if (element.isContentEditable) {
      try {
        traceStage(trace, 'select', element);
        const selection = root.getSelection?.();
        const range = root.document.createRange?.();
        if (selection && range) {
          range.selectNodeContents(element);
          selection.removeAllRanges();
          selection.addRange(range);
        }
        traceStage(trace, 'set', element, { expectedChars: value.length });
        trace.executionStatus = 'started';
        if (!root.document.execCommand?.("insertText", false, value)) {
          element.textContent = value;
        }
        traceStage(trace, 'events', element);
        element.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
      } catch {
        trace.executionStatus = 'started';
        element.textContent = value;
      }
    } else if (["input", "textarea"].includes(element.tagName.toLowerCase())) {
      try {
        traceStage(trace, 'focus', element);
        element.focus?.({ preventScroll: true });
        traceStage(trace, 'select', element);
        element.select?.();
        traceStage(trace, 'set', element, { expectedChars: value.length });
        trace.executionStatus = 'started';
        setNativeValue(element, value);
        traceStage(trace, 'events', element);
        dispatchInput(element);
      } catch (error) {
        traceFailure(trace, error as Parameters<typeof traceFailure>[1]);
        return { ok: false, error: "ERR_ACTION_FAILED", message: "无法写入这个输入框。" };
      }
    } else {
      traceStage(trace, 'target', element);
      return { ok: false, error: "ERR_NOT_EDITABLE", message: "目标不是可编辑元素。" };
    }
    const actual = element.isContentEditable
      ? String(element.textContent || "")
      : String(element.value ?? "");
    const expectedTail = value.slice(-5);
    const rejected = Boolean((value && !actual.includes(expectedTail)) || (!value && actual.length > 0));
    traceStage(trace, 'check', element, { expectedChars: value.length, actualChars: actual.length, valueMatched: actual === value });
    if (rejected) {
      return { ok: false, error: "ERR_ACTION_FAILED", message: "输入没有生效，页面可能拒绝了这次写入。" };
    }
    let submitted = false;
    if (args.submit === true) {
      traceStage(trace, 'submit', element);
      const form = element.form;
      if (form?.requestSubmit) {
        form.requestSubmit();
        submitted = true;
      } else {
        element.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", code: "Enter" }));
        element.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter", code: "Enter" }));
        submitted = true;
      }
    }
    return {
      ok: true,
      filled: true,
      chars: value.length,
      submitted,
      message: `已在「${found.record!.meta.name || '输入框'}」输入 ${value.length} 个字符${submitted ? '并提交' : ''}`,
    };
  }

  function focusNext() {
    const focusable = Array.from(root.document.querySelectorAll(
      "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])",
    )).filter((element) => isVisible(element) && !(element as AgentScannerNode).disabled);
    const active = root.document.activeElement;
    const index = focusable.indexOf(active!);
    (focusable[(index + 1) % Math.max(1, focusable.length)] as AgentScannerNode | undefined)?.focus?.();
  }

  function performPress(snapshotId: string, elementId: string, args: AgentScannerArgs, trace: AgentScannerTrace): AgentScannerResult {
    if (elementId) {
      const found = verify(snapshotId, elementId);
      if (found.error) return found;
      try {
        found.record!.element.focus?.({ preventScroll: true });
      } catch {
        // Focus is best effort.
      }
    }
    const key = String(args.key || "");
    const target = root.document.activeElement;
    trace.executionStatus = 'started';
    if (key === "Enter") {
      const form = (target as AgentScannerNode | null)?.form;
      if (form?.requestSubmit) {
        form.requestSubmit();
      } else {
        target?.dispatchEvent?.(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", code: "Enter" }));
        target?.dispatchEvent?.(new KeyboardEvent("keyup", { bubbles: true, key: "Enter", code: "Enter" }));
      }
    } else if (key === "Tab") {
      focusNext();
    } else {
      target?.dispatchEvent?.(new KeyboardEvent("keydown", { bubbles: true, key, code: key }));
      target?.dispatchEvent?.(new KeyboardEvent("keyup", { bubbles: true, key, code: key }));
    }
    return { ok: true, pressed: key, message: `已按 ${key}` };
  }

  function performScroll(snapshotId: string, elementId: string, args: AgentScannerArgs, trace: AgentScannerTrace): AgentScannerResult {
    const direction = String(args.direction || "down");
    const amount = Math.min(5, Math.max(1, Number(args.amount) || 1));
    let element: AgentScannerNode | null = null;
    if (elementId) {
      const found = recordFor(snapshotId, elementId);
      if (found.error) return found;
      element = found.record!.element;
    }
    const before = scrollState(element);
    const vertical = direction === 'up' || direction === 'down';
    if (!before || (element && !(vertical ? before.maxTop : before.maxLeft))) {
      return { ok: false, error: 'ERR_NOT_SCROLLABLE', message: '目标不能沿这个方向滚动，请选择观察中的滚动容器。' };
    }
    const distance = Math.max(1, Math.round((vertical ? before.clientHeight : before.clientWidth) * 0.82)) * amount;
    const delta = direction === 'down' || direction === 'right' ? distance : -distance;
    trace.executionStatus = 'started';
    if (element && (direction === "up" || direction === "down")) {
      element.scrollBy?.({ top: delta, behavior: "instant" });
    } else if (element && (direction === "left" || direction === "right")) {
      element.scrollBy?.({ left: delta, behavior: "instant" });
    } else if (direction === "up" || direction === "down") {
      root.scrollBy({ top: delta, behavior: "instant" });
    } else {
      root.scrollBy({ left: delta, behavior: "instant" });
    }
    const after = scrollState(element) || before;
    const moved = after.top !== before.top || after.left !== before.left;
    const status = moved ? 'moved' : !before.directions.includes(direction) ? 'at_boundary' : 'unchanged';
    const name = element ? metaOf(element).name || '滚动区域' : '页面';
    return { ok: true, scrollY: Math.round(root.scrollY || 0),
      effect: { type: 'scroll', status, targetId: elementId || '', targetKey: element ? stableKey(element) : 'page', direction,
        before: { top: before.top, left: before.left }, after: { top: after.top, left: after.left } },
      message: status === 'moved' ? `「${name}」已滚动（${before.left}, ${before.top} → ${after.left}, ${after.top}）`
        : status === 'at_boundary' ? `「${name}」已到滚动边界，没有移动。` : `「${name}」没有产生滚动位移。` };
  }

  async function performSelect(snapshotId: string, elementId: string, args: AgentScannerArgs, expected: AgentScannerExpected, trace: AgentScannerTrace): Promise<AgentScannerResult> {
    traceStage(trace, 'target', root.__unkAiAgentSnapshots?.get(snapshotId)?.get(elementId)?.element);
    const found = verify(snapshotId, elementId);
    if (found.error) return found;
    const element = found.record!.element;
    if (element.tagName.toLowerCase() !== "select") {
      return { ok: false, error: "ERR_NOT_EDITABLE", message: "目标不是原生 select。" };
    }
    const wanted = String(args.value ?? "");
    traceStage(trace, 'select', element);
    const option = Array.from(element.options || []).find((item) =>
      item.value === wanted || text(item.text, 300) === wanted);
    if (!option) return { ok: false, error: "ERR_ACTION_FAILED", message: "没有找到这个选项。" };
    if (option.disabled || (option.parentElement?.tagName === 'OPTGROUP' && (option.parentElement as HTMLOptGroupElement).disabled)) {
      return { ok: false, error: 'ERR_ELEMENT_DISABLED', message: '这个选项当前不可用。' };
    }
    const selectedValue = String(option.value);
    traceStage(trace, 'set', element);
    trace.executionStatus = 'started';
    setNativeValue(element, selectedValue);
    traceStage(trace, 'events', element);
    dispatchInput(element);
    traceStage(trace, 'settle', element);
    await new Promise<void>(resolve => {
      const pending = { taskId: expected.taskId, epoch: expected.epoch, finish() {
        root.clearTimeout(timer);
        pendingSettlements.delete(pending);
        resolve();
      } };
      const timer = root.setTimeout(pending.finish, SELECT_SETTLE_MS);
      pendingSettlements.add(pending);
    });
    traceStage(trace, 'check', element);
    const snapshot = root.__unkAiAgentSnapshots?.get(snapshotId);
    if (!snapshot || snapshot.taskId !== expected.taskId || snapshot.epoch !== expected.epoch
      || (expected.taskId && !sameOwner(takeoverGuard, expected.taskId, expected.epoch))) {
      trace.executionStatus = 'uncertain';
      return { error: 'ERR_TASK_PAUSED', message: '任务已暂停，选择已发出但结果未核实。' };
    }
    if (snapshot.url !== root.location.href || originOfUrl(root.location.href) !== expected.frameOrigin) {
      trace.executionStatus = 'uncertain';
      return { error: 'ERR_PAGE_CHANGED', message: '页面已变化，选择结果未核实。' };
    }
    const current = inspect(snapshotId, elementId);
    if (current.error) {
      trace.executionStatus = 'uncertain';
      return { ...current, message: '选择后目标已不可核对，结果未确认。' };
    }
    const changedFields = changedSemanticFields(found.record!.meta, current.meta);
    if (changedFields.length) {
      trace.changedFields = changedFields;
      trace.executionStatus = 'uncertain';
      return { error: 'ERR_ELEMENT_CHANGED', message: '选择后元素含义已变化，结果未核实。' };
    }
    const valueMatched = String(element.value) === selectedValue;
    traceStage(trace, 'check', element, { valueMatched });
    if (!valueMatched) return { ok: false, error: 'ERR_ACTION_NOT_APPLIED', message: '页面更新后未保留所选选项，选择没有生效。' };
    trace.executionStatus = 'verified';
    return { ok: true, selected: text(option.text, 300), message: `已核实选择「${text(option.text, 80)}」` };
  }

  async function performUpload(snapshotId: string, elementId: string, args: AgentScannerArgs, expected: AgentScannerExpected, trace: AgentScannerTrace): Promise<AgentScannerResult> {
    let selectionStarted = false;
    let nativeUploadName = '';
    let guardFailure = '';
    const unavailable = () => ({ ok: false, error: 'ERR_UPLOAD_UNSUPPORTED', message: '这个上传控件或浏览器不支持受控文件选择，请接管上传后继续任务。' });
    const uncertain = () => {
      trace.executionStatus = 'uncertain';
      return { ok: false, error: 'ERR_UPLOAD_UNCERTAIN', message: '文件已交给页面，但选择结果未核实；网站可能已开始处理，请核对后继续，不会自动重新上传。' };
    };
    const guard = () => {
      guardFailure = '';
      const snapshot = root.__unkAiAgentSnapshots?.get(snapshotId);
      if (!snapshot || snapshot.taskId !== expected.taskId || snapshot.epoch !== expected.epoch
        || (expected.taskId && !sameOwner(takeoverGuard, expected.taskId, expected.epoch))) return false;
      if (snapshot.url !== root.location.href || originOfUrl(root.location.href) !== expected.frameOrigin) return false;
      const current = inspect(snapshotId, elementId, { checkOverlayMeaning: !selectionStarted });
      if (current.error) { guardFailure = current.error; return false; }
      // A nameless overlay borrowed its name from the visible area at capture.
      // After selection, normal preview/count text may replace that area text.
      const record = snapshot.get(elementId)!;
      const signature = selectionStarted && record.fileOverlayParent && !nativeUploadName && !accessibleName(record.element)
        ? semanticSignature({ ...current.meta, name: record.meta.name }) : current.signature;
      if (signature !== expected.signature) { guardFailure = 'ERR_ELEMENT_CHANGED'; return false; }
      return true;
    };
    traceStage(trace, 'target');
    const found = verify(snapshotId, elementId);
    if (found.error) return found;
    const element = found.record!.element;
    nativeUploadName = accessibleName(element);
    const setter = Object.getOwnPropertyDescriptor(root.HTMLInputElement?.prototype || {}, 'files')?.set;
    if (element.tagName?.toLowerCase() !== 'input' || element.type !== 'file'
      || element.webkitdirectory === true || element.hasAttribute('webkitdirectory')
      || typeof root.File !== 'function' || typeof root.DataTransfer !== 'function'
      || typeof root.atob !== 'function' || typeof setter !== 'function') return unavailable();
    const payload = args.upload;
    const binding = payload?.target;
    if (!payload || payload.referenceId !== args.referenceId || !/^reference-[1-3]$/.test(payload.referenceId || '')
      || binding?.taskId !== expected.taskId || binding!.epoch !== expected.epoch || binding!.tabId !== expected.tabId
      || binding!.frameId !== expected.frameId || binding!.documentId !== expected.documentId
      || binding!.url !== expected.topUrl || binding!.frameUrl !== root.location.href || binding!.frameOrigin !== expected.frameOrigin
      || binding!.snapshotId !== snapshotId || binding!.elementId !== elementId
      || !Number.isInteger(payload.size) || payload.size! <= 0 || payload.size! > 8 * 1024 * 1024
      || typeof payload.base64 !== 'string' || payload.base64.length > 11184812
      || typeof payload.name !== 'string' || payload.name.length > 120 || /[\\/\u0000-\u001f]/.test(payload.name)) {
      return { ok: false, error: 'ERR_UPLOAD_INVALID', message: '参考图片缺少有效的任务或页面绑定。' };
    }
    const extensions: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
    if (!Object.hasOwn(extensions, payload.mime!)) return { ok: false, error: 'ERR_UPLOAD_INVALID', message: '参考图片格式不可上传。' };
    const accept = String(element.getAttribute('accept') || '').toLowerCase();
    if (accept.length > 200) return unavailable();
    const filters = accept.split(',').map(value => value.trim()).filter(Boolean);
    if (filters.length && !filters.some(value => value === 'image/*' || value === payload.mime || value === extensions[payload.mime!]
      || (payload.mime === 'image/jpeg' && value === '.jpeg'))) return unavailable();
    let file, transfer;
    try {
      const decoded = root.atob(payload.base64);
      if (decoded.length !== payload.size) return { ok: false, error: 'ERR_UPLOAD_INVALID', message: '参考图片大小不匹配。' };
      const bytes = Uint8Array.from(decoded, character => character.charCodeAt(0));
      file = new root.File([bytes], payload.name, { type: payload.mime, lastModified: Date.now() });
      transfer = new root.DataTransfer();
      transfer.items.add(file);
      if (transfer.files.length !== 1 || file.size !== payload.size) return unavailable();
    } catch (error) { traceFailure(trace, error as Parameters<typeof traceFailure>[1]); return unavailable(); }
    if (!guard()) return { ok: false, error: guardFailure || 'ERR_UPLOAD_SCOPE', message: '任务、文件输入框或可见上传区域已变化，尚未选择文件。' };
    let receiptScope = found.record!.fileOverlayParent || found.record!.uploadAnchor || element;
    for (let depth = 0; depth < 2; depth++) {
      const parent = parentOf(receiptScope);
      if (!parent || ['BODY', 'HTML'].includes(parent.tagName)) break;
      receiptScope = parent;
    }
    const baseline = uploadPreviewSnapshot(receiptScope);
    traceStage(trace, 'set', element);
    trace.executionStatus = 'started';
    selectionStarted = true;
    setter.call(element, transfer.files);
    // Event handlers may immediately submit, navigate or remove the input. Do
    // not send the next event after authority or target identity is lost.
    traceStage(trace, 'events', element);
    if (!guard()) return uncertain();
    element.dispatchEvent(new Event('input', { bubbles: true }));
    if (!guard()) return uncertain();
    element.dispatchEvent(new Event('change', { bubbles: true }));
    traceStage(trace, 'settle', element);
    await new Promise<void>(resolve => {
      const pending = { taskId: expected.taskId, epoch: expected.epoch, finish() {
        root.clearTimeout(timer); pendingSettlements.delete(pending); resolve();
      } };
      const timer = root.setTimeout(pending.finish, SELECT_SETTLE_MS);
      pendingSettlements.add(pending);
    });
    traceStage(trace, 'check', element);
    if (!guard()) return uncertain();
    const selected = element.files;
    const valueMatched = selected?.length === 1 && selected[0]!.name === file.name && selected[0]!.type === file.type
      && selected[0]!.size === file.size && selected[0]!.lastModified === file.lastModified;
    traceStage(trace, 'check', element, { valueMatched });
    if (!valueMatched) {
      const result = uncertain();
      if (!baseline || !expected.actionId) return result;
      if (uploadReceiptProbes.size >= 3) uploadReceiptProbes.delete(uploadReceiptProbes.keys().next().value!);
      uploadReceiptProbes.set(expected.actionId, { taskId: expected.taskId, epoch: expected.epoch,
        actionId: expected.actionId, referenceId: payload.referenceId, tabId: expected.tabId, frameId: expected.frameId,
        documentId: expected.documentId, frameUrl: root.location.href, pageUrl: expected.topUrl,
        element, scope: receiptScope, baseline, base64: payload.base64, mime: payload.mime, size: payload.size!,
        createdAt: Date.now() });
      return { ...result, upload: { referenceId: payload.referenceId, requiresAcceptanceVerification: true,
        epoch: expected.epoch, documentId: expected.documentId, frameId: expected.frameId } };
    }
    trace.executionStatus = 'verified';
    return { ok: true, upload: { referenceId: payload.referenceId, fileSelected: true, serverConfirmed: false },
      message: '已核实参考图片被选入页面文件框；网站是否上传成功仍需观察页面结果。' };
  }

  function uploadPreviewSnapshot(scope: AgentScannerNode): Map<HTMLImageElement, string> | null {
    if (!scope?.isConnected || !scope.querySelectorAll || ['BODY', 'HTML', 'INPUT'].includes(scope.tagName)) return null;
    try {
      const nodes = scope.querySelectorAll<HTMLImageElement>('img');
      if (nodes.length > 24) return null;
      return new Map(Array.from(nodes, node => [node, String(node.currentSrc || node.src || '')]));
    } catch { return null; }
  }

  /** Read only a new, locally scoped image preview; never fetch a network image. */
  async function verifyUploadReceipt(snapshotId: string, elementId: string, expected: AgentScannerExpected = {}) {
    const unconfirmed = () => ({ ok: false, error: 'ERR_UPLOAD_ACCEPTANCE_UNCONFIRMED',
      message: '尚未核对到本次参考图片的新预览，不会重新上传或继续提交。' });
    const probe = uploadReceiptProbes.get(expected.actionId!);
    if (!probe || probe.referenceId !== expected.referenceId || probe.taskId !== expected.taskId || probe.epoch !== expected.epoch
      || probe.tabId !== expected.tabId || probe.frameId !== expected.frameId || probe.documentId !== expected.documentId
      || probe.frameUrl !== expected.frameUrl || probe.pageUrl !== expected.pageUrl || Date.now() - probe.createdAt > 15000
      || !Number.isFinite(expected.expiresAt) || typeof root.AbortController !== 'function') return unconfirmed();
    const assertCurrent = (node?: HTMLImageElement, source?: string) => {
      const snapshot = root.__unkAiAgentSnapshots?.get(snapshotId);
      if (Date.now() >= expected.expiresAt! || uploadReceiptProbes.get(expected.actionId!) !== probe
        || !snapshot || snapshot.taskId !== probe.taskId || snapshot.epoch !== probe.epoch
        || snapshot.url !== probe.frameUrl || root.location.href !== probe.frameUrl
        || snapshot.get(elementId)?.element !== probe.element || !probe.scope.isConnected
        || !probe.scope.contains(probe.element) || !sameOwner(takeoverGuard, probe.taskId, probe.epoch)
        || verify(snapshotId, elementId, { ignoreMoved: true, checkOverlayMeaning: false }).error
        || (node && (!probe.scope.contains(node) || !isVisible(node) || String(node.currentSrc || node.src || '') !== source))) {
        throw new Error('upload receipt target changed');
      }
    };
    const controller = new root.AbortController();
    const read = { taskId: probe.taskId, epoch: probe.epoch, controller };
    uploadReceiptReads.add(read);
    const timer = root.setTimeout(() => controller.abort(), Math.max(1, Math.min(3000, expected.expiresAt! - Date.now())));
    const wait = <T>(promise: Promise<T>) => new Promise<T>((resolve, reject) => {
      const abort = () => reject(new Error('upload receipt cancelled'));
      if (controller.signal.aborted) return abort();
      controller.signal.addEventListener('abort', abort, { once: true });
      Promise.resolve(promise).then(resolve, reject).finally(() => controller.signal.removeEventListener('abort', abort));
    });
    try {
      assertCurrent();
      const current = uploadPreviewSnapshot(probe.scope);
      if (!current) return unconfirmed();
      const oldSources = new Set(probe.baseline.values());
      const candidates = [...current].filter(([node, source]) => isVisible(node) && source
        && probe.baseline.get(node) !== source && !oldSources.has(source)).slice(0, 3);
      let readBytes = 0;
      for (const [node, source] of candidates) {
        assertCurrent(node, source);
        let matched = source === `data:${probe.mime};base64,${probe.base64}`;
        if (!matched && source.startsWith('blob:') && typeof root.fetch === 'function') {
          let url;
          try { url = new URL(source); } catch { continue; }
          if (url.origin !== originOfUrl(probe.frameUrl) || !source.startsWith(`blob:${url.origin}/`)) continue;
          const response = await wait(root.fetch(source, { signal: controller.signal, credentials: 'omit', cache: 'no-store' }));
          assertCurrent(node, source);
          if (!response.ok || !response.body?.getReader) continue;
          const length = Number(response.headers?.get?.('content-length'));
          if (length > probe.size) continue;
          const reader = response.body.getReader();
          let offset = 0;
          matched = true;
          const bytes = root.atob(probe.base64);
          try {
            while (true) {
              const chunk = await wait(reader.read());
              assertCurrent(node, source);
              if (chunk.done) break;
              readBytes += chunk.value.length;
              if (readBytes > 8 * 1024 * 1024 || offset + chunk.value.length > probe.size) { matched = false; break; }
              for (let index = 0; index < chunk.value.length; index++) {
                if (chunk.value[index] !== bytes.charCodeAt(offset + index)) { matched = false; break; }
              }
              if (!matched) break;
              offset += chunk.value.length;
            }
            matched &&= offset === probe.size;
          } finally { void reader.cancel().catch(() => {}); }
        }
        assertCurrent(node, source);
        if (matched) return { ok: true, receipt: { version: 1, accepted: true, kind: 'new-matching-preview',
          actionId: probe.actionId, referenceId: probe.referenceId, taskId: probe.taskId, epoch: probe.epoch,
          tabId: probe.tabId, frameId: probe.frameId, documentId: probe.documentId,
          url: probe.pageUrl, snapshotId, serverConfirmed: false } };
      }
      return unconfirmed();
    } catch { return unconfirmed(); }
    finally { root.clearTimeout(timer); controller.abort(); uploadReceiptReads.delete(read); }
  }

  function perform(snapshotId: string, elementId: string, action: string, args: AgentScannerArgs = {}, expected: AgentScannerExpected = {}): AgentScannerResult | Promise<AgentScannerResult> {
    const trace: AgentScannerTrace = { stage: 'snapshot', stages: [], executionStatus: 'not-started' };
    const finish = (result: AgentScannerResult) => diagnosticResult(result, trace);
    if (elementId && root.__unkAiAgentSnapshots?.get(snapshotId)?.get(elementId)?.meta.uploadOnly && action !== 'upload_reference_image') {
      return finish({ error: 'ERR_UPLOAD_ONLY', message: '这个文件输入目标仅允许专用参考图片上传，不能用作普通点击或输入。' });
    }
    if (elementId && root.__unkAiAgentSnapshots?.get(snapshotId)?.get(elementId)?.choiceAnchor && action !== 'click_element') {
      return finish({ error: 'ERR_CHOICE_CLICK_ONLY', message: '这个原生选项须通过已关联的可见标签点击，不能输入或发送按键。' });
    }
    if (elementId && root.__unkAiAgentSnapshots?.get(snapshotId)?.get(elementId)?.meta.readOnly && action !== 'scroll_page') {
      return finish({ error: 'ERR_REGION_READ_ONLY', message: '这是只读内容区域，不能作为点击或输入目标。' });
    }
    try {
      const snapshot = root.__unkAiAgentSnapshots?.get(snapshotId);
      if (Number.isFinite(snapshot?.createdAt)) trace.snapshotAgeMs = Math.max(0, Date.now() - snapshot!.createdAt);
      traceStage(trace, 'snapshot');
      if (!snapshot || snapshot.taskId !== expected.taskId || snapshot.epoch !== expected.epoch) {
        return finish({ error: "ERR_SNAPSHOT_EXPIRED", message: "任务或页面快照已失效。" });
      }
      traceStage(trace, 'page-target');
      if (snapshot.url !== root.location.href) {
        return finish({ error: "ERR_PAGE_CHANGED", message: "页面地址已变化，请重新观察。" });
      }
      traceStage(trace, 'inspect', snapshot.get(elementId)?.element);
      const current = inspect(snapshotId, elementId);
      if (current.error) return finish(current);
      traceStage(trace, 'element-signature');
      let expectedMeta;
      try { expectedMeta = JSON.parse(expected.signature!); } catch { /* Invalid expected signatures never authorize a write. */ }
      const validSignature = expectedMeta && typeof expectedMeta === 'object' && !Array.isArray(expectedMeta);
      const changedFields = validSignature ? changedSemanticFields(expectedMeta, current.meta) : [];
      if (changedFields.length) trace.changedFields = changedFields;
      if (originOfUrl(current.url) !== expected.frameOrigin || !validSignature || changedFields.length) {
        return finish({ error: "ERR_ELEMENT_CHANGED", message: "目标元素或页面来源已变化，请重新观察并确认。" });
      }
      performing = true;
      traceStage(trace, 'execute');
      if (action === "click_element") return finish(performClick(snapshotId, elementId, trace));
      if (action === "hover_element") return finish(performHover(snapshotId, elementId, trace));
      if (action === "type_text") return finish(performType(snapshotId, elementId, args, trace));
      if (action === "press_key") return finish(performPress(snapshotId, elementId, args, trace));
      if (action === "scroll_page") return finish(performScroll(snapshotId, elementId, args, trace));
      if (action === "select_option") return performSelect(snapshotId, elementId, args, expected, trace).then(finish, error => {
        traceFailure(trace, error);
        if (trace.executionStatus === 'started') trace.executionStatus = 'uncertain';
        return finish({ ok: false, error: 'ERR_ACTION_FAILED', message: '无法核实这次选择的结果。' });
      });
      if (action === 'upload_reference_image') return performUpload(snapshotId, elementId, args, expected, trace).then(finish, error => {
        traceFailure(trace, error);
        const started = trace.executionStatus !== 'not-started';
        if (started) trace.executionStatus = 'uncertain';
        return finish({ ok: false, error: started ? 'ERR_UPLOAD_UNCERTAIN' : 'ERR_UPLOAD_UNSUPPORTED',
          message: started ? '文件选择已发起但结果未核实，请接管核对；不会自动重新上传。' : '浏览器无法执行受控文件选择，请接管上传后继续。' });
      });
      return finish({ ok: false, error: "ERR_ACTION_FAILED", message: "页面扫描器不支持这个动作。" });
    } catch (error) {
      traceFailure(trace, error as Parameters<typeof traceFailure>[1]);
      return finish({
        ok: false,
        error: "ERR_ACTION_FAILED",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      performing = false;
    }
  }

  function removeOverlay(taskId?: string, epoch?: number): { ok: true } {
    removeTakeoverGuard(taskId, epoch);
    if (overlayOwner && !sameOwner(overlayOwner, taskId, epoch)) return { ok: true };
    try {
      root.document.getElementById(OVERLAY_ID)?.remove();
      root.document.getElementById(OVERLAY_STYLE_ID)?.remove();
      overlayOwner = null;
    } catch {
      // The page may be navigating away.
    }
    return { ok: true };
  }

  function showOverlay({ taskId = "", goal = "", label = "浏览器正在操作页面", epoch = 0 } = {}) {
    if (!enableTakeoverGuard(taskId, epoch)) return { ok: false, error: "ERR_TASK_PAUSED" };
    try {
      const doc = root.document;
      if (!doc?.documentElement) return { ok: false, error: "ERR_OVERLAY_FAILED" };
      doc.getElementById(OVERLAY_ID)?.remove();
      doc.getElementById(OVERLAY_STYLE_ID)?.remove();
      overlayOwner = { taskId, epoch };
      const style = doc.createElement("style");
      style.id = OVERLAY_STYLE_ID;
      style.textContent = [
        "#" + OVERLAY_ID + " {",
        "  position: fixed;",
        "  inset: 0;",
        "  z-index: 2147483646;",
        "  display: flex;",
        "  align-items: flex-start;",
        "  justify-content: center;",
        "  padding-top: 13vh;",
        "  background: rgba(246, 249, 247, 0.34);",
        "  backdrop-filter: saturate(0.9);",
        "  cursor: pointer;",
        "  pointer-events: none;",
        "  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif;",
        "}",
        "#" + OVERLAY_ID + " .unk-agent-overlay-card {",
        "  display: flex;",
        "  flex-direction: column;",
        "  gap: 5px;",
        "  width: min(340px, calc(100vw - 48px));",
        "  padding: 13px 16px;",
        "  border: 1px solid rgba(38, 101, 90, 0.22);",
        "  border-radius: 12px;",
        "  background: rgba(255, 255, 255, 0.96);",
        "  box-shadow: 0 10px 36px rgba(28, 53, 46, 0.16);",
        "  color: #1e3430;",
        "  text-align: left;",
        "  pointer-events: none;",
        "}",
        "#" + OVERLAY_ID + " .unk-agent-overlay-title { font-size: 13px; font-weight: 650; }",
        "#" + OVERLAY_ID + " .unk-agent-overlay-detail {",
        "  font-size: 12px;",
        "  color: #587069;",
        "  line-height: 1.45;",
        "}",
        "#" + OVERLAY_ID + " .unk-agent-overlay-action {",
        "  margin-top: 2px;",
        "  color: #20685d;",
        "  font-size: 12px;",
        "  font-weight: 650;",
        "}",
      ].join("\n");
      doc.documentElement.appendChild(style);
      const overlay = doc.createElement("div");
      overlay.id = OVERLAY_ID;
      overlay.setAttribute("role", "status");
      const card = doc.createElement("div");
      card.className = "unk-agent-overlay-card";
      for (const [className, copy] of [
        ["unk-agent-overlay-title", ""],
        ["unk-agent-overlay-detail", ""],
        ["unk-agent-overlay-action", "点击、输入或滚动页面即可暂停并接管"],
      ]) {
        const line = doc.createElement("span");
        line.className = className!;
        line.textContent = copy!;
        card.appendChild(line);
      }
      overlay.appendChild(card);
      overlay.querySelector(".unk-agent-overlay-title")!.textContent = label;
      overlay.querySelector(".unk-agent-overlay-detail")!.textContent = text(goal, 240) || "UNK AI 正在执行你确认过的任务";
      doc.documentElement.appendChild(overlay);
      return { ok: true };
    } catch {
      return { ok: false, error: "ERR_OVERLAY_FAILED" };
    }
  }

  if (!root.__unkAiAgentSnapshots) root.__unkAiAgentSnapshots = new Map();
  root.__unkAiAgentScanner = { version: 23, lessonTarget, scan, readRegion, inspect, perform, verifyUploadReceipt, prepareCdpClick, finishCdpClick, prepareCdpType, verifyCdpType, cancelTask, showOverlay, removeOverlay } as AgentScannerContract;
})((typeof globalThis !== "undefined" ? globalThis : this) as AgentScannerWindow);
