type StructureLimit = 'nodes' | 'landmarks' | 'headings' | 'links' | 'tables'
  | 'rowsPerTable' | 'cellsPerRow' | 'forms' | 'fieldsPerForm' | 'figures';

interface ExtractPageOptions extends Partial<Record<StructureLimit, number>> {
  document?: Document | null;
  maxBudget?: number;
  budget?: number;
  includeStructure?: boolean;
  structure?: boolean;
  includeAnchors?: boolean;
  includeLinks?: boolean;
  limits?: Partial<Record<StructureLimit, number>>;
}

interface ExtractedHeading {
  level: number;
  text: string;
  section?: string[];
}

interface ExtractedLink {
  href: string;
  text: string;
  title: string;
  section: string[];
}

interface ExtractedFigure {
  type: string;
  section: string[];
  title: string;
  caption: string;
  src?: string;
  alt?: string;
  nearby?: string;
  index?: number;
  figureText?: string;
  figureId?: string;
  width?: number;
  height?: number;
  inViewport?: boolean;
}

interface PageFigureIndex {
  prefix: string;
  sequence: number;
  elements: WeakMap<Node, { id: string; source: string }>;
  ids: Map<string, WeakRef<Element>>;
}

interface ExtractedTableCell {
  text: string;
  column: number;
  row: number;
  header: boolean;
  colspan?: number;
  rowspan?: number;
  scope?: string;
}

interface ExtractedFormField {
  tag: string;
  role?: string;
  type: string;
  name: string;
  label: string;
  required: boolean;
  disabled: boolean;
  checked?: boolean | 'mixed';
  selected?: boolean;
  options?: string[];
  selectedOptions?: string[];
  selectionKnown?: boolean;
  selectionTruncated?: boolean;
  section?: string[];
}

interface ExtractedStructure {
  landmarks: Array<{ role: string; tag: string; label: string }>;
  headings: ExtractedHeading[];
  links: ExtractedLink[];
  tables: Array<{
    caption: string;
    headers: string[];
    rows: ExtractedTableCell[][];
    rowCount: number;
    truncated: boolean;
    section: string[];
  }>;
  forms: Array<{
    label: string;
    fields: ExtractedFormField[];
    section: string[];
    action?: string;
    method?: string;
    truncated?: boolean;
  }>;
  figures: ExtractedFigure[];
  truncated?: Record<'visited' | 'landmarks' | 'headings' | 'links' | 'tables' | 'forms' | 'figures', boolean>;
}

interface ExtractedOverlay {
  layer: number;
  totalLayers: number;
  title: string;
  kind: string;
  chars: number;
  scrollable?: boolean;
}

// Raw extractor result before reading-context normalizes it for the side panel.
interface ExtractedPage {
  title: string;
  url: string;
  text: string;
  truncated: boolean;
  sections: ExtractedHeading[];
  figures: ExtractedFigure[];
  activeOverlays?: ExtractedOverlay[];
  videoPlayer?: {
    currentTime: number;
    duration: number;
    paused: boolean;
    playbackRate: number;
    inViewport: boolean;
    chapter?: string;
    subtitles?: string;
    subtitlesTruncated?: boolean;
    descriptionLinks?: Array<{ text: string; href: string }>;
  };
  viewportSlice?: { text: string; truncated: boolean };
  pageComments?: { items: Array<{ text: string }>; count: number; truncated: boolean; loadedOnly: true };
  visualSignal?: { hasVisibleVideo: boolean; visualDominant: boolean };
  anchors?: Array<{ id: string; tag: string; text: string }>;
  structure?: ExtractedStructure;
  links?: ExtractedLink[];
}

interface ContentPageStructure {
  materializeLazyContent(options?: {
    window?: Window | null;
    document?: Document | null;
    signal?: AbortSignal | null;
    timeoutMs?: number;
    stepDelayMs?: number;
    maxSteps?: number;
  }): Promise<{ steps: number; positions: number[]; restored: boolean }>;
}

interface ContentExtractor extends ContentPageStructure {
  extractPageContent(maxBudgetOrOptions?: number | ExtractPageOptions, options?: ExtractPageOptions): ExtractedPage;
  collectSemanticStructure(container: Element | null, document: Document | null, limits?: Partial<Record<StructureLimit, number>>): ExtractedStructure;
  collectAriaAwareText(container: Node, document: Document | null): string;
  findPageFigure(document: Document, figureId: string): Element | null;
  normalizeExtractOptions(budgetOrOptions?: number | ExtractPageOptions): {
    budget: number;
    includeStructure: boolean;
    includeAnchors: boolean;
    includeLinks: boolean;
    limits: Record<StructureLimit, number>;
  };
}

type AriaTextExtractorHooks = {
  isNoise(node: Node): boolean;
  isHidden(node: Node, doc: Document | null | undefined): boolean;
  tagOf(node: Node | null | undefined): string;
  getAttribute(node: Node, name: string): string | null;
  normalizeInlineText(text: unknown): string;
  normalizeCodeText(text: unknown): string;
};

interface AriaTextFactory {
  createAriaText(hooks: AriaTextExtractorHooks): { extract(root: Node | null, doc: Document | null | undefined): string };
}

type SelectionVisual = { id: string; type: string; src: string; alt: string; title: string };
interface ContentSelection {
  text: string;
  url: string;
  title: string;
  context: string;
  selectedAt: string;
  visuals?: SelectionVisual[];
  visualCount?: number;
  visualsTruncated?: boolean;
  imageOnly?: boolean;
}
type SelectionCapture = SelectionVisual & {
  figureId: string; caption: string; pixelRatio: number;
  rect: { x: number; y: number; width: number; height: number };
  dataUrl?: string; width?: number; height?: number;
};
interface SelectionVisualsApi {
  read(): ContentSelection | null;
  capture(expected: Partial<ContentSelection> | null | undefined, pixels?: boolean): { selection: ContentSelection; images: SelectionCapture[] };
  suppressSelection(): string;
  restoreSelection(token: string): void;
}

interface ScannerError {
  error: string;
  message?: string;
  ok?: false;
}

interface ScannerElement extends Record<string, unknown> {
  tag: string;
  role: string;
  name: string;
  text: string;
  disabled: boolean;
}

interface ScannerObservation {
  snapshotId: string;
  isTop: boolean;
  url: string;
  title: string;
  elements: Array<ScannerElement & { id: string }>;
  summary: string;
  viewport: { width: number; height: number };
  scroll: Record<string, unknown> | null;
  scrollY: number;
  pageHeight: number;
  content?: { heading: string; text: string };
  ariaTree?: string;
  alerts?: string[];
  flags: { passwordField: boolean; captcha: boolean; login: boolean; uploadRequiresHandoff: boolean };
  metrics: { returnedCount: number; scanMs: number } & Record<string, unknown>;
}

interface ScannerTask {
  taskId: string;
  epoch: number;
}

interface ScannerFrame extends ScannerTask {
  tabId: number;
  frameId: number;
  documentId: string;
}

type ScannerResult = ScannerError | ({ ok: true; message?: string } & Record<string, unknown>);

interface ContentAgentScanner {
  version: number;
  lessonTarget(path: EventTarget[]): { element: HTMLElement; name: string } | null;
  scan(snapshotId: string, options?: Partial<ScannerTask> & { maxElements?: number; checkHit?: boolean }): ScannerError | ScannerObservation;
  readRegion(snapshotId: string, elementId: string, expected: ScannerTask & {
    frameUrl: string;
    pageUrl: string;
    regionId: string;
    expiresAt: number;
    query?: string;
  }): ScannerError | {
    ok: true;
    regionReading: {
      url: string;
      frameUrl: string;
      title: string;
      capturedAt: string;
      regionId: string;
      regionKey: string;
      query: string;
      text: string;
      rows: Array<{
        label: string;
        labelSource?: string;
        text: string;
        truncated: boolean;
        cells?: Array<{ label: string; text: string }>;
      }>;
      truncated: boolean;
      totalRows: number;
      queryMatched: boolean;
      notice?: string;
    };
    metrics: { readMs: number; visitedNodeCount: number; returnedRowCount: number };
  };
  inspect(snapshotId: string, elementId: string, options?: { checkOverlayMeaning?: boolean }):
    ScannerError | { meta: ScannerElement; signature: string; url: string };
  perform(snapshotId: string, elementId: string, action: string, args: Record<string, unknown>,
    expected: ScannerTask & { signature: string; frameOrigin: string } & Partial<ScannerFrame> & {
      actionId?: string;
      topUrl?: string;
    }): ScannerResult | Promise<ScannerResult>;
  verifyUploadReceipt(snapshotId: string, elementId: string, expected: ScannerFrame & {
    actionId: string;
    referenceId: string;
    frameUrl: string;
    pageUrl: string;
    expiresAt: number;
  }): Promise<ScannerError | {
    ok: true;
    receipt: ScannerFrame & {
      version: 1;
      accepted: true;
      kind: 'new-matching-preview';
      actionId: string;
      referenceId: string;
      url: string;
      snapshotId: string;
      serverConfirmed: false;
    };
  }>;
  cancelTask(taskId: string, epoch?: number): { ok: true };
  prepareCdpClick?(snapshotId: string, elementId: string, expected: ScannerTask & { signature: string; frameOrigin: string }):
    ScannerError | { ok: true; x: number; y: number };
  finishCdpClick?(taskId: string, epoch?: number): { ok: true };
  prepareCdpType?(snapshotId: string, elementId: string, expected: ScannerTask & { signature: string; frameOrigin: string }):
    ScannerError | { ok: true; x: number; y: number; isContentEditable: boolean; hadValue: boolean };
  verifyCdpType?(snapshotId: string, elementId: string, expectedText: string, expected: ScannerTask & { signature: string; frameOrigin: string }):
    ScannerError | { ok: true; matched: boolean; actualChars: number; message: string };
  showOverlay(options?: Partial<ScannerTask> & { goal?: string; label?: string }): ScannerError | { ok: true };
  removeOverlay(taskId?: string, epoch?: number): { ok: true };
}

declare global {
  type UnkExtractPageOptions = ExtractPageOptions;
  type UnkExtractedPage = ExtractedPage;
  type UnkExtractedStructure = ExtractedStructure;
  type UnkStructureLimit = StructureLimit;
  type UnkExtractedFormField = ExtractedFormField;
  type UnkExtractedTableCell = ExtractedTableCell;
  type UnkContentExtractor = ContentExtractor;
  type UnkPageFigureIndex = PageFigureIndex;
  type UnkContentPageStructure = ContentPageStructure;
  type UnkAriaTextFactory = AriaTextFactory;
  type UnkAriaTextExtractorHooks = AriaTextExtractorHooks;
  type UnkContentSelection = ContentSelection;
  type UnkSelectionVisual = SelectionVisual;
  type UnkSelectionCapture = SelectionCapture;

  // A page may receive these scripts independently or before the installer has run.
  var __unkAiExtractor: ContentExtractor | undefined;
  var __unkAiPageFigureIndex: PageFigureIndex | undefined;
  var __unkAiAriaText: AriaTextFactory | undefined;
  var __unkAiExtractPageListener: true | undefined;
  var __unkAiAgentScanner: ContentAgentScanner | undefined;
  var __unkAiAriaSnapshot: typeof import('aria-snapshot') | undefined;
  var __unkAiFigurePicker: true | undefined;
  var __unkAiSelectionBridge: true | undefined;
  var __unkAiSelectionVisuals: SelectionVisualsApi | undefined;
  var __unkAiPageStructure: ContentPageStructure | undefined;
  var unkAiFrameDecoderInstalled: true | undefined;
}

export {};
