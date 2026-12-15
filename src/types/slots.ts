import type {
  Attachment, BackgroundAssistantSnapshot, ImageAttachment, Message, PageCommandRequest, PluginSnapshot,
  PageContext, PageSource, PageTarget, ReplyPhase, RequestProfile, SelectionSource, TurnRef,
} from './domain.ts';
import type { TokenMessage } from '../utils/token-usage.ts';

type Awaitable<T> = T | Promise<T>;

interface InvocationOptions {
  signal?: AbortSignal;
  deadlineAt?: number;
}

export interface ReadingOptions extends InvocationOptions, PageTarget {
  maxBudget?: number;
  deep?: boolean;
  quiet?: boolean;
  source?: 'page' | 'repository';
  maxFiles?: number;
  timeoutMs?: number;
  readAttempts?: number;
  retryDelayMs?: number;
  throwOnError?: boolean;
  forceRefresh?: boolean;
  includeStructure?: boolean;
  includeLinks?: boolean;
  lazyLoad?: boolean;
  lazyOptions?: { maxSteps?: number; stepDelayMs?: number; timeoutMs?: number };
  limits?: Partial<Record<'nodes' | 'headings' | 'links' | 'tables' | 'forms' | 'figures', number>>;
}

export interface ReadingSlot {
  read(options?: ReadingOptions): Promise<PageContext | null>;
}

export type VisualDecision =
  | { screenshot: false; scope: 'none'; reason: string; direct?: never }
  | { screenshot: true; scope: 'page' | 'viewport' | 'figure' | 'both'; figures?: number[]; reason: string; direct?: boolean };

interface TextModelRun {
  readonly runId?: string;
  readonly signal: AbortSignal;
  readonly modelInfo: Readonly<{ model?: string; supportsVision?: boolean | null }>;
  request(options: {
    requestId: string;
    purpose: 'visual-decision' | 'video-frame-transcript' | 'video-summary';
    messages: readonly TokenMessage[];
    signal?: AbortSignal;
    timeoutMs?: number;
    maxTokens?: number;
    temperature?: number;
  }): Promise<string>;
}

interface VisualOptions extends InvocationOptions {
  modelRun?: TextModelRun;
  requestId?: string;
}

export interface VisualSlot {
  decide(question: string, page: PageContext | null | undefined, options?: VisualOptions): Promise<VisualDecision>;
  resolve(question: string, page: PageContext | null | undefined, options?: VisualOptions): Promise<ImageAttachment[]>;
}

export type AgentStartTarget = PageTarget & { id?: number }
  & ({ id: number } | { tabId: number })
  & ({ url: string } | { expectedUrl: string });

interface AgentStartOptions extends InvocationOptions {
  target?: AgentStartTarget | null;
  referenceImages?: ImageAttachment[];
  profile?: RequestProfile | null;
}

interface AgentTask {
  id: string;
  goal: string;
  tabId: number | null;
  currentUrl: string;
  status: 'preparing' | 'running' | 'paused' | 'finished' | 'failed' | 'cancelled';
  phase: string;
  startedAt: string;
  finishedAt?: string;
}

export interface AgentSlot {
  isMode(): boolean;
  isBusy(): boolean;
  toggleMode(): void;
  setMode(mode: boolean, options?: { silent?: boolean }): boolean;
  start(goal: string, options?: AgentStartOptions): Promise<boolean>;
  stop(reason?: string): Promise<void>;
  resume(options?: InvocationOptions): Promise<false | void>;
  restore(): Promise<null | void>;
  closePanel(): void;
  getTask(): AgentTask | null;
}

export interface ContextBlock {
  id: string;
  content: string;
  source: { kind: string; url?: string; title?: string; capturedAt?: string };
  truncated?: boolean;
}

interface ContextInput {
  plugin?: PluginSnapshot;
  question: string;
  selection: SelectionSource | null;
  attachments: readonly Attachment[];
  videoContext?: ContextBlock;
}

type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;
export type ContextProviderInput = DeepReadonly<ContextInput>;

interface ContextProviderRun {
  readonly conversationId: string;
  readonly turnId: string;
  readonly runId: string;
  readonly mode: 'chat' | 'agent';
  readonly signal: AbortSignal;
  readonly deadlineAt: number;
  readonly model: Readonly<{ id: string; model: string; supportsVision: boolean }>;
  readonly target?: Readonly<{ tabId?: number; url: string; documentId: string; title: string }>;
  readonly budget: Readonly<Record<string, number>>;
}

interface CapabilityLifetime {
  readonly signal: AbortSignal;
  readonly deadlineAt: number;
  readonly onCleanup: (cleanup: () => Awaitable<void>) => void;
}

type CollectContext = (input: ContextProviderInput, run: ContextProviderRun) => Awaitable<ContextBlock[]>;

interface ContextProviderPolicy {
  id: string;
  enabled?: boolean;
  required?: boolean;
  trust?: 'user' | 'configured-skill' | 'external-data';
  priority?: number;
  timeoutMs?: number;
  maxChars?: number;
  maxBlocks?: number;
}

/** The host controls source trust, priority and limits for both provider forms. */
export type ContextProviderDescriptor = ContextProviderPolicy & (
  | { collect: CollectContext; create?: never }
  | { collect?: never; create(lifetime: CapabilityLifetime): Awaitable<{ apiVersion?: 1; collect: CollectContext }> }
);

type PreparationAction = NonNullable<Message['preparationAction']>;

interface PageCommandSnapshot<R extends PageCommandRequest> {
  request: R;
  attachments: Attachment[];
  preparationAction?: PreparationAction;
}

interface PageCommandSubmission {
  attachments: Attachment[];
  profile: RequestProfile | null | undefined;
}

interface PageCommandPreparation extends PageCommandSubmission {
  run: {
    readonly ref: TurnRef | null;
    readonly signal: AbortSignal;
    readonly deadlineAt: number;
    assertCurrent(): void;
    phase(phase: ReplyPhase, detail?: string): boolean;
  };
  allowPageRead(): boolean;
  getModelRun(): TextModelRun;
  preparationAction?: PreparationAction;
}

interface ContextPreparationOptions {
  input: ContextInput;
  messages: readonly TokenMessage[];
  contextWindow: number;
  maxTokens: number;
  signal: AbortSignal;
  ref: TurnRef;
  profile: Pick<RequestProfile, 'endpointUrl' | 'model'> & { id?: string; reasoningEffort?: string };
  assertCurrent(): void;
  onProgress(progress: { completed: number; total: number; label?: string }): void;
  requestText(options: {
    requestId: string;
    messages: readonly TokenMessage[];
    maxTokens: number;
    signal?: AbortSignal;
    retried?: boolean;
  }): Promise<string>;
}

interface PageCommandReplyPolicy {
  isolated?: boolean;
  requiredContext?: string[];
  contextMaxChars?: number;
  sources?: PageSource[];
  assistantFields?: BackgroundAssistantSnapshot;
  prepareContext?(options: ContextPreparationOptions): Promise<{ videoContext: ContextBlock }>;
  outlineReasoningEffortFor?(profile: RequestProfile): string | undefined;
  formatContent?(content: string): string;
  completionFields?(timing: { answerMs: number }): BackgroundAssistantSnapshot;
}

/** A page command captures and prepares data for the existing turn owner. */
export interface PageCommandDescriptor<R extends PageCommandRequest = PageCommandRequest> {
  readonly label: string;
  readonly prompt?: string;
  readonly executionTimeoutMs?: number;
  readonly preparationTimeoutMs?: number;
  readonly assistantFields?: Readonly<BackgroundAssistantSnapshot>;
  capture(input: unknown): R;
  validateSubmission?(request: R, options: PageCommandSubmission & { restored: boolean }): void;
  needsRead(user: Pick<Message, 'attachments' | 'preparationAction' | 'pageCommand'>): boolean;
  captureRetry(user: Message, options: {
    conversationId: string;
    profile: RequestProfile | null | undefined;
    preparationAction?: PreparationAction;
    assistant?: Pick<Message, 'videoFrameOffer'>;
  }): PageCommandSnapshot<R>;
  prepare(request: R, options: PageCommandPreparation): Promise<PageCommandSnapshot<R> & {
    reply?: BackgroundAssistantSnapshot & { content: string };
  }>;
  promptFor?(text: string, request: R): string;
  preparationTimeoutFor?(request: R): number | undefined;
  preparationMessage?(request: R): string | undefined;
  recovery?(ref: Pick<TurnRef, 'conversationId' | 'turnId' | 'userId'>, offer: unknown): { partial: boolean; continue: true } | null;
  replyPolicy?(user: Message): PageCommandReplyPolicy;
  dispose?(): void;
}
