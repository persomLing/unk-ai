import type { AgentActionArguments, AgentElement } from '../utils/agent-schema.ts';

export type ElementMetadata = AgentElement & {
  autocomplete?: string;
  domId?: string;
  fieldName?: string;
  contentEditable?: boolean;
  inputMode?: string;
  targetOrigin?: string;
  targetBlank?: boolean;
  download?: boolean;
  formAction?: string;
  formOrigin?: string;
};

type Flags = { passwordField?: boolean; captcha?: boolean; login?: boolean; uploadRequiresHandoff?: boolean };
type PageMetrics = {
  scanMs?: number; candidateCount?: number; layoutNodeCount?: number; omittedCount?: number;
  candidateTruncated?: boolean; scanTruncated?: boolean;
};

export interface PageGeometry {
  url: string;
  viewport: { width: number; height: number };
  scrollY: number;
}

export interface ScanObservation extends Partial<PageGeometry> {
  isTop?: boolean;
  title?: string;
  summary?: string;
  pageHeight?: number;
  scroll?: AgentElement['scroll'];
  content?: { heading?: string; text?: string };
  ariaTree?: string;
  alerts?: string[];
  elements?: (ElementMetadata & { id: string })[];
  flags?: Flags;
  readyState?: string;
  loading?: boolean;
  hidden?: boolean;
  metrics?: PageMetrics;
}

interface PageGuard { taskId: string; epoch: number; expiresAt: number }
export interface ScanOptions extends PageGuard { origins: string[]; checkHit?: boolean }
export interface PageReadGuard extends PageGuard { url: string; snapshotId: string; query?: string; maxLength?: number }
export interface RegionReadGuard extends PageGuard {
  snapshotId: string; localId: string; regionId: string; frameUrl?: string; pageUrl: string; query?: string;
}
export interface UploadGuard extends PageGuard {
  actionId: string; referenceId?: string; tabId: number; frameId: number; documentId: string; frameUrl?: string; pageUrl: string;
}
export interface ActionGuard {
  taskId: string; epoch: number; actionId?: string; tabId: number; topUrl?: string; frameId: number;
  frameOrigin: string; documentId?: string; signature: string;
}
export type ActionArguments = AgentActionArguments & { upload?: unknown };

interface RegionReading {
  regionKey: string;
  text: string;
  rows: { label: string; text: string; truncated?: boolean; cells?: { label: string; text: string }[] }[];
}

interface UploadReceipt {
  version: number; accepted: boolean; kind: string; serverConfirmed: boolean; actionId: string; referenceId: string;
  taskId: string; epoch: number; tabId: number; frameId: number; documentId: string; url: string; snapshotId: string;
}

export interface InjectedResult {
  ok?: boolean; error?: string; message?: string; url?: string; title?: string; text?: string; truncated?: boolean;
  capturedAt?: string; meta?: ElementMetadata; regionReading?: RegionReading; metrics?: Record<string, unknown>; receipt?: UploadReceipt;
}

export interface ActionDiagnostics {
  version?: number; failureStage?: string; errorName?: string; stages?: (Record<string, unknown> & { stage?: string })[];
  changedFields?: string[]; executionStatus?: string; snapshotAgeMs?: number;
}

export interface AgentActionResult extends InjectedResult {
  hovered?: boolean;
  x?: number;
  y?: number;
  diagnostics?: ActionDiagnostics;
  effect?: Record<string, unknown> & { type?: string; targetId?: string; targetKey?: string };
  upload?: { requiresAcceptanceVerification?: boolean; referenceId?: string; epoch?: number; documentId?: string; frameId?: number };
  observedUrl?: string;
}

interface InspectedPageElement {
  isConnected?: boolean; type?: string; innerText?: string; textContent?: string | null;
  getBoundingClientRect(): { top: number };
}

interface InjectedDocument {
  title?: string;
  querySelectorAll(selector: string): ArrayLike<InspectedPageElement>;
}

interface PageSnapshot extends Map<string, { meta: ElementMetadata; element: InspectedPageElement }> {
  taskId: string; epoch: number; url: string;
}

type ExtractedPage = { url?: string; title?: string; text: string; truncated?: boolean; sections?: { text?: string }[] };

interface PageScanner {
  scan(snapshot: string, options: { maxElements: number; taskId: string; epoch: number; checkHit?: boolean }): ScanObservation & { error?: string; blockedOrigin?: string };
  inspect(snapshot: string, elementId: string): InjectedResult;
  readRegion(snapshot: string, elementId: string, expected: RegionReadGuard): InjectedResult;
  verifyUploadReceipt?(snapshot: string, elementId: string, expected: UploadGuard): InjectedResult | Promise<InjectedResult>;
  perform(snapshot: string, elementId: string, action: string, args: ActionArguments, expected: ActionGuard): AgentActionResult | Promise<AgentActionResult>;
  showOverlay(input: { taskId: string; goal: string; label: string; epoch?: number }): InjectedResult;
  removeOverlay(taskId: string, epoch?: number): InjectedResult;
  cancelTask?(taskId: string, epoch: number): void;
  prepareCdpClick?(snapshot: string, elementId: string, expected: Pick<ActionGuard, 'taskId' | 'epoch' | 'frameOrigin' | 'signature'>):
    InjectedResult & { x?: number; y?: number };
  finishCdpClick?(taskId: string, epoch?: number): { ok: true };
  prepareCdpType?(snapshot: string, elementId: string, expected: Pick<ActionGuard, 'taskId' | 'epoch' | 'frameOrigin' | 'signature'>):
    InjectedResult & { x?: number; y?: number; isContentEditable?: boolean; hadValue?: boolean };
  verifyCdpType?(snapshot: string, elementId: string, expectedText: string, expected: Pick<ActionGuard, 'taskId' | 'epoch' | 'frameOrigin' | 'signature'>):
    InjectedResult & { matched?: boolean; actualChars?: number };
}

export type AgentPageGlobal = typeof globalThis & {
  document: InjectedDocument;
  innerWidth: number;
  innerHeight: number;
  scrollY: number;
  top?: unknown;
  __unkAiAgentScanner?: PageScanner;
  __unkAiAgentSnapshots?: Map<string, PageSnapshot>;
  __unkAiExtractor?: { extractPageContent(options: { maxBudget: number; includeStructure: boolean }): ExtractedPage };
  HTMLInputElement?: new () => InspectedPageElement;
};
