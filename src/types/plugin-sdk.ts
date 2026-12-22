import type { PluginCompatibility } from './domain.ts';

/** Trusted bundled plugins only. No access to the submission owner or provider credentials. */
export const PLUGIN_PERMISSIONS = {
  'page-read': '读取当前网页',
  'tab-read': '读取所选标签页的主体图',
  'vision': '向视觉模型发送选定的图片',
  model: '使用辅助对话模型',
  'image-generation': '调用生图模型',
  research: '联网检索公开资料',
  storage: '保存本机偏好和会话草稿',
  records: '保存较大的本机工作台数据',
  'document-read': '解析用户选择的本机文档',
  'page-control': '在当前已绑定标签页内观察和执行页面交互',
  download: '下载文件',
  'save-image': '将图片附到本工作台的回答',
} as const;

export type PluginPermission = keyof typeof PLUGIN_PERMISSIONS;
export interface PluginManifest {
  apiVersion: 1;
  id: string;
  version: string;
  name: string;
  description: string;
  exclusiveMode: true;
  icon: string;
  slashCommand?: string;
  /** Relative local Markdown path inside `src/plugins/<id>/`, e.g. `'MANUAL.md'` or `'docs/manual.md'`. */
  manual?: string;
  /** Host features that are safe to combine with this workbench. */
  compatibility?: PluginCompatibility;
  permissions: readonly PluginPermission[];
}
export type Dispose = () => void;
export interface PluginEffectScope {
  readonly signal: AbortSignal;
  onDispose(cleanup: () => void | Promise<void>): Dispose;
  fork(label?: string): PluginEffectScope;
  dispose(): Promise<void>;
}

export type PluginRegionId = 'mode.header' | 'mode.welcome' | 'workbench.pane' | 'composer.above';
export type PluginLayout = 'default' | 'studio' | 'report' | 'split';
export interface PluginInstalledContext {
  readonly manifest: Readonly<PluginManifest>;
  readonly scope: PluginEffectScope;
}
export interface PluginImage {
  assetId: string;
  previewUrl: string;
  width: number;
  height: number;
}
type ImageInput = { prompt: string; size?: 'auto' | '1024x1024' | '1536x1024' | '1024x1536'; signal?: AbortSignal };
export type PluginTextInput = {
  messages: readonly { role: 'user' | 'assistant'; content: string }[];
  imageAssetIds?: readonly string[];
  maxTokens?: number;
  temperature?: number;
  expectedDestination?: { model: string; origin: string };
  signal?: AbortSignal;
};
export type PluginPageFigure = { key: string; label: string };
export type PluginReadableTab = { key: string; title: string; origin: string };
export interface PluginDomItem {
  ref: string;
  tag: string;
  role: string;
  text: string;
  classes: string;
  href?: string;
  placeholder?: string;
  disabled?: boolean;
  visible: boolean;
  rect: { x: number; y: number; w: number; h: number };
  attrs: Record<string, string>;
}
export interface PluginDomContainerSample {
  selector: string;
  count: number;
  sampleClass: string;
  sampleText: string;
}
export interface PluginPageSnapshot {
  snapshotId: string;
  tabKey: string;
  url: string;
  title: string;
  text: string;
  flags: { captcha: boolean; login: boolean; payment: boolean };
  items: PluginDomItem[];
  containers: PluginDomContainerSample[];
  capturedAt: number;
}
export interface PluginBrowserTarget {
  ref?: string;
  selector?: string;
  textContains?: string;
  contextRef?: string;
  input?: { ref: string; value: string };
}
export interface PluginBrowserSession {
  bindCurrentTab(signal?: AbortSignal, expectedOrigin?: string): Promise<{ tabKey: string; url: string; title: string; origin: string }>;
  releaseTab(tabKey: string): Promise<void>;
  captureRegion(tabKey: string, snapshotId: string, ref: string, signal?: AbortSignal): Promise<PluginImage>;
  focusTab(tabKey: string, signal?: AbortSignal): Promise<void>;
  observe(tabKey: string, options?: { selector?: string; includeStructure?: boolean; signal?: AbortSignal }): Promise<PluginPageSnapshot>;
  click(tabKey: string, target: PluginBrowserTarget, signal?: AbortSignal): Promise<{ ok: boolean; url: string; message?: string }>;
  type(tabKey: string, target: PluginBrowserTarget, text: string, options?: { clear?: boolean; pressEnter?: boolean; signal?: AbortSignal }): Promise<{ ok: boolean; message?: string }>;
  scroll(tabKey: string, options: { ref?: string; selector?: string; deltaY: number; signal?: AbortSignal }): Promise<{ ok: boolean; scrollTop: number; maxScrollTop: number }>;
  checkTakeover(tabKey: string, signal?: AbortSignal): Promise<{ tookOver: boolean }>;
  resetTakeover(tabKey: string, signal?: AbortSignal): Promise<void>;
}
export type PluginSource = { sourceId: string; title: string; url: string; text: string; readStatus: string; truncated: boolean; capturedAt: string };
export type PluginThemeSnapshot = {
  readonly mode: 'light' | 'dark';
  readonly palette: string;
  readonly font: string;
  readonly density: string;
  readonly texture: string;
  readonly reducedMotion: boolean;
};
export type PluginChatState = { readonly hasConversation: boolean; readonly messageCount: number; readonly canAttachToReply: boolean; readonly isBusy: boolean };
export type PluginStorageUsage = {
  readonly usedBytes: number;
  readonly maxBytes: number;
  readonly draftCount: number;
  readonly preferenceCount: number;
  readonly recordBytes?: number;
  readonly recordMaxBytes?: number;
  readonly corrupted?: boolean;
};
export interface PluginActiveContext extends PluginInstalledContext {
  readonly ui: {
    mountStyle(cssText: string): Dispose;
    mountRegion(region: PluginRegionId, render: (container: HTMLElement, scope: PluginEffectScope) => void): Dispose;
    setShellLayout(layout: PluginLayout): Dispose;
    setWorkbenchVisible(visible: boolean): void;
    isWorkbenchVisible(): boolean;
    toast(message: string): void;
    openLightbox(assetIds: readonly string[], options?: { index?: number; names?: readonly string[] }): Promise<void>;
    openSettings(): void;
    getTheme(): PluginThemeSnapshot;
    onThemeChange(listener: (theme: PluginThemeSnapshot) => void): Dispose;
    exit(): void;
  };
  readonly chat: {
    registerContextProvider(provider: () => string): Dispose;
    registerMessageBlock(name: string, render: (root: HTMLElement, payload: string, scope: PluginEffectScope) => void): Dispose;
    setComposerPlaceholder(text: string): Dispose;
    prefillComposer(text: string): void;
    submitTurn(text: string, event: MouseEvent): Promise<void>;
    getState(): PluginChatState;
    onStateChange(listener: (state: PluginChatState) => void): Dispose;
  };
  readonly model: {
    getCapabilities(): { chat: boolean; vision: boolean; image: boolean; contextLength: number };
    describe(): { model: string; origin: string } | null;
    completeText(input: PluginTextInput): Promise<string>;
    streamText(input: PluginTextInput, onDelta: (chunk: string) => void): Promise<string>;
  };
  readonly page: {
    listReadableTabs(signal?: AbortSignal): Promise<PluginReadableTab[]>;
    listFigures(options?: { tabKey?: string; signal?: AbortSignal }): Promise<PluginPageFigure[]>;
    captureFigure(key: string, signal?: AbortSignal): Promise<PluginImage>;
    captureViewport(signal?: AbortSignal): Promise<PluginImage>;
    readCurrentPage(options?: { deep?: boolean; signal?: AbortSignal }): Promise<{
      title: string; url: string; text: string; truncated: boolean;
    }>;
  };
  readonly tabControl: PluginBrowserSession;
  readonly image: {
    generate(input: ImageInput): Promise<PluginImage>;
    edit(input: ImageInput & { referenceAssetId: string }): Promise<PluginImage>;
    saveCanvas(canvas: HTMLCanvasElement, options?: { mime?: 'image/png' | 'image/jpeg' | 'image/webp'; quality?: number }): Promise<PluginImage>;
    attachToReply(source: string | HTMLCanvasElement, name: string): Promise<'saved' | 'pending'>;
  };
  readonly assets: {
    put(blob: Blob): Promise<PluginImage>;
    getBlob(assetId: string): Blob;
    release(assetId: string): void;
  };
  readonly research: {
    search(query: string, signal?: AbortSignal): Promise<PluginSource[]>;
    fetchSource(sourceId: string, signal?: AbortSignal): Promise<PluginSource>;
  };
  readonly storage: {
    getDraft(): Promise<unknown>;
    saveDraft(value: unknown, condition?: { expected: unknown }): Promise<void>;
    removeDraft(condition?: { expected: unknown }): Promise<void>;
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
    remove(key: string): Promise<void>;
    clear(): Promise<void>;
    usage(): Promise<PluginStorageUsage>;
    listKeys(): Promise<string[]>;
  };
  readonly records: {
    load(signal?: AbortSignal): Promise<{ revision: string; value: unknown } | null>;
    save(expectedRevision: string | null, value: unknown, signal?: AbortSignal): Promise<string>;
  };
  readonly documents: {
    read(file: File, signal?: AbortSignal): Promise<{ text: string; truncated: boolean; pages?: number; pagesRead?: number }>;
  };
  readonly archive: {
    createZip(entries: readonly { path: string; blob: Blob }[], signal?: AbortSignal): Promise<Blob>;
  };
  readonly export: {
    downloadFile(options: { filename: string; blob: Blob; signal?: AbortSignal }): Promise<void>;
  };
}
export interface UnkPluginDefinition {
  manifest: PluginManifest;
  onEnable?(context: PluginInstalledContext): void | Promise<void>;
  onActivate(context: PluginActiveContext): void | Promise<void>;
}
export function defineUnkPlugin(definition: UnkPluginDefinition): UnkPluginDefinition {
  return Object.freeze(definition);
}
export type PluginModule = { default: UnkPluginDefinition };
