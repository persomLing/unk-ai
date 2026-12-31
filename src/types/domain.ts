export interface TurnRef {
  readonly conversationId: string;
  readonly turnId: string;
  readonly runId: string;
  readonly userId: string;
  readonly assistantId: string;
}

export type ActiveRunStatus = 'preparing' | 'running';
export type TerminalRunStatus = 'completed' | 'failed' | 'cancelled';
export type RunStatus = ActiveRunStatus | TerminalRunStatus;
export type MessageStatus = 'streaming' | 'complete' | 'error' | 'stopped';

export type ReplyPhase = 'preparing' | 'reading' | 'reading-index' | 'reading-related'
  | 'checking-evidence' | 'reading-deep' | 'reading-network' | 'researching'
  | 'checking-research' | 'web-research' | 'saving' | 'compressing' | 'collecting-context'
  | 'waiting-model' | 'reasoning' | 'answering' | 'scanning-video' | 'recognizing-video'
  | 'generating-image' | 'idle';

export type ReplyTiming =
  | { version: 1; startedAt: number; durationMs?: never }
  | { version: 1; durationMs: number; startedAt?: never };

/** Checks can be partial when a caller cannot obtain a document identity. */
export interface PageTarget {
  tabId?: number;
  documentId?: string;
  expectedUrl?: string;
  url?: string;
}

type ReadingMode = 'auto' | 'basic' | 'deep';
type ReadingStatus = 'basic' | 'sufficient' | 'checked' | 'supplemented' | 'limited';

export interface PageSource extends PageTarget {
  url: string;
  title?: string;
  domain?: string;
  favicon?: string;
  requestedUrl?: string;
  readStatus?: 'body' | 'search-summary';
  readError?: 'upstream-unavailable';
  truncated?: boolean;
  kind?: string;
  bodyStatus?: 'read' | 'unavailable';
  capturedAt?: string;
  unavailable?: boolean;
  reading?: {
    mode: ReadingMode;
    status: ReadingStatus;
    supplemented: boolean;
    rechecked: boolean;
    note: string;
    networkStatus?: string;
    networkCount?: number;
    networkNote?: string;
  };
}

export interface PageContext extends PageTarget {
  version?: 1;
  url: string;
  title: string;
  text: string;
  capturedAt?: string;
  visualCapturedAt?: string;
  bodyStatus?: 'read' | 'unavailable';
  chars?: number;
  truncated?: boolean;
  outline?: { id: string; level: number; text: string }[];
  semanticTree?: { type: string; level: number; text: string }[];
  semanticTreeSource?: string;
  links?: { id: string; text: string; href: string; section: string[] }[];
  anchors?: { id: string; tag: string; text: string }[];
  tables?: unknown[];
  figures?: unknown[];
  structure?: Record<string, unknown> | null;
  deepRoleCounts?: Record<string, unknown> | null;
  deepReading?: Record<string, unknown> | null;
  readingAssessment?: { version: 1; mode: ReadingMode; status: ReadingStatus; reason: string;
    rechecked: boolean; addedEvidence: boolean; attempted: 'deep'[]; gaps: string[];
    visualRecommended: boolean; networkRecommended: boolean; note: string } | null;
  readingPolicy?: ReadingPolicy | null;
  networkReading?: { status: string; note: string; records: { sourceUrl: string; text?: string; statusCode?: number; mimeType?: string; capturedAt?: string; truncated?: boolean; redactions?: number }[] } | null;
  videoPlayer?: Record<string, unknown>;
  viewportSlice?: Record<string, unknown>;
  pageComments?: Record<string, unknown>;
  visualSignal?: { hasVisibleVideo: boolean; visualDominant: boolean };
}

export type PageFigureType = 'img' | 'canvas' | 'svg';
export type PageVisualKind = 'figure' | 'viewport' | 'page' | 'pdf-page';
export type FigureCaptureMethod = 'original' | 'element' | 'crop';

export interface VisualContextItem {
  kind: PageVisualKind;
  label: string;
  figureId?: string;
  figureType?: PageFigureType;
  method?: FigureCaptureMethod;
  section?: string[];
  nearby?: string;
  src?: string;
  truncated?: true;
  thumbnailDataUrl?: string;
}

export interface VisualContextSummary {
  version: 1;
  items: VisualContextItem[];
}

interface ReadingPolicy {
  version: 1;
  scope: 'none' | 'page' | 'auto' | 'site';
  intent: 'locate' | 'read';
  reason: string;
  requireCurrentPage?: true;
  baseUrl?: string;
  planned?: true;
  selectedUrls?: string[];
}

interface AttachmentBase {
  id: string;
  name: string;
  size: number;
}

export type IllustrationAspect = 'auto' | '1:1' | '16:9' | '9:16' | '4:3' | '3:4' | '3:2' | '2:3' | '21:9';
export interface IllustrationLayout { version: 1; aspectRatio: IllustrationAspect }
export interface IllustrationPlacement { version: 1; anchor?: string; time?: number; ratio?: number }

export interface ImageAttachment extends Omit<AttachmentBase, 'size'> {
  type: 'image';
  size?: number;
  mime?: string;
  label?: string;
  ephemeralScope?: 'turn-tab-reference';
  generated?: boolean;
  videoGenerated?: boolean;
  videoFrame?: { time: number; cueId?: string; verified?: boolean };
  placement?: IllustrationPlacement | null;
  illustrationLayout?: IllustrationLayout | null;
  // Images stored in a data folder may carry only a path until hydrated.
  dataUrl?: string;
  imagePath?: string;
  imageStorageVersion?: 1;
  loadError?: string;
  width?: number;
  height?: number;
  source?: string;
  pageTitle?: string;
  pageUrl?: string;
  caption?: string;
  figureId?: string;
  section?: string[];
  nearby?: string;
  visualEvidence?: VisualContextItem;
  truncated?: boolean;
  scope?: string;
  fullPage?: boolean;
  capture?: PageImageCapture | SelectionImageCapture;
}

interface PageImageCapture extends PageTarget {
  version: 1;
  tabId: number;
  url: string;
  capturedAt: string;
  image: { width: number; height: number };
  viewport?: { width: number; height: number };
  scroll?: { x: number; y: number };
  crop?: { x: number; y: number; width: number; height: number; coordinateSpace: 'image' };
}

interface SelectionImageCapture extends PageTarget {
  version: 1;
  tabId: number;
  url: string;
  visual: { id: string; type: string; src: string };
}

export interface SourceRange { version: 1; start: number; end: number; lines: number }

interface DocumentAttachment extends AttachmentBase {
  templateSource?: PageTarget;
  memoryRef?: {version:1;id:string;group:string;source?:string;message?:string};
  type: 'document';
  sourceRange?: SourceRange;
  mime?: string;
  text: string;
  truncated?: boolean;
  chars?: number;
  pages?: number;
  pagesRead?: number;
}

interface SkillSnapshot {
  version: 1;
  id: string;
  name?: string;
  description?: string;
  builtin?: boolean;
  raw: string;
  sourceFileName: string;
  importedAt: string;
}

export type Attachment = ImageAttachment | DocumentAttachment
  | (AttachmentBase & { type: 'skill'; skill: SkillSnapshot })
  | (AttachmentBase & { type: 'video-transcript'; videoTranscript: unknown });

export type ArticleCardAnchor = { version: 1; kind: 'quiz' | 'example' | 'steps' | 'svg'; index: number };
export type ArticleAnchor = { start: number; end: number; card?: ArticleCardAnchor };

export interface SelectionSource extends PageTarget {
  text: string;
  title?: string;
  context?: string;
  selectedAt?: string;
  source?: 'page' | 'conversation';
  sourceVersion?: 1 | 2;
  messageId?: string;
  conversationId?: string;
  anchor?: ArticleAnchor;
  webpageSelection?: SelectionSource;
  visuals?: { id: string; type: string; src: string; alt: string; title: string }[];
}

export interface PageCommandRequest {
  kind: string;
  version: number;
  target?: PageTarget;
  explicitTarget?: boolean;
  rejectionReason?: string;
}

interface AgentTurn {
  taskId?: string;
  goal: string;
  status: 'preparing' | 'running' | 'paused' | 'finished' | 'failed' | 'cancelled';
  startedAt: string;
  finishedAt?: string;
  steps: { kind: string; title: string; detail: string; at: string; status: string }[];
  result: string;
}

/** Feature-specific payloads are narrowed by their owner before use. */
interface AssistantSyncFields {
  content: string;
  reasoning?: string;
  reasoningStartedAt?: number;
  reasoningFinishedAt?: number;
  reasoningSeconds?: number;
  requestPhase?: ReplyPhase;
  requestPhaseDetail?: string;
  phaseStartedAt?: number;
  replyTiming?: ReplyTiming;
  model?: string;
  modelId?: string;
  reasoningEffort?: string;
  sources?: PageSource[];
  pageSource?: PageSource | null;
  suggestions?: string[];
  selectionUsed?: SelectionSource | null;
  includeVisual?: boolean;
  visualContextSummary?: VisualContextSummary;
  errorMessage?: string;
  errorDetail?: string;
  errorCode?: string;
  contextIssues?: { providerId: string; code: string | number }[];
  tokenUsage?: unknown;
  videoNotesVersion?: 1;
  videoNotesOutcome?: 'notes' | 'scan-interrupted' | 'unavailable';
  videoNotesContext?: { version: 1; structured: boolean; evidenceLimited: boolean;
    preparationMs: number; answerMs: number; fullCues?: boolean; reusedOutline?: boolean };
  videoFrameOffer?: unknown;
  attachments?: Attachment[];
  illustration?: unknown;
  videoIllustration?: unknown;
  fundMode?: boolean;
  fundSkillId?: string;
  fundSources?: unknown[];
  fundCharts?: unknown[];
  status?: MessageStatus;
  turnId?: string;
  runId?: string;
  runRevision?: number;
  terminalRunId?: string;
}

export interface PluginSnapshot {
  version: 1;
  id: string;
  name: string;
  context: string;
  compatibility?: PluginCompatibility;
  truncated?: true;
}

export interface PluginCompatibility {
  multiTabCompare?: boolean;
  promptOptimize?: boolean;
  skills?: boolean;
}

export interface Message extends AssistantSyncFields {
  pluginId?: string;
  pluginData?: Record<string, unknown>;
  id: string;
  role: 'user' | 'assistant';
  createdAt?: string;
  displayContent?: string;
  selection?: SelectionSource | null;
  optimistic?: boolean;
  pageContextEnabled?: boolean;
  researchEnabled?: boolean;
  readingPolicy?: ReadingPolicy;
  readingOptions?: { version: 1 | 2; mode: ReadingMode; allowNetwork: boolean; networkPolicy?: string };
  requestSource?: { version?: number; scope: string; topicId: string; label: string };
  pageCommand?: PageCommandRequest;
  preparationAction?: 'scan' | 'partial' | 'continue';
  agentTask?: boolean;
  agent?: AgentTurn;
}

interface ContextSummary {
  text: string;
  throughMessageId?: string;
  compressedAt?: string;
  originalMessageCount?: number;
  tokensBefore?: number;
  contextWindow?: number;
}

interface AutoTitle {
  version: 1;
  turns: number;
  updatedAt: string;
}

type SyncStatus = 'pending' | 'synced' | 'error' | 'deleted';

/** Optional metadata reflects records created before the current storage version. */
export interface Conversation {
  activePluginId?: string;
  id: string;
  messages: Message[];
  version?: number;
  title?: string;
  createdAt?: string;
  updatedAt?: string;
  storage?: 'temporary' | 'local' | 'legacy';
  storageGeneration?: string;
  syncStatus?: SyncStatus;
  syncError?: string;
  syncDirectoryName?: string;
  writeRevision?: number;
  writeTimelineRevision?: number;
  pageContext?: PageContext | null;
  contextSummary?: ContextSummary | null;
  modelSelection?: { version: 1; modelId: string; effort: string } | null;
  activeSkill?: (SkillSnapshot & { name: string; description: string; builtin?: true }) | null;
  fundMode?: boolean;
  autoTitle?: AutoTitle;
  titleSource?: string;
}

/** Canonical library and provider records returned by the profile normalizers. */
export interface ModelProfile {
  id: string;
  kind: 'chat' | 'image';
  endpointUrl: string;
  name: string;
  description: string;
  contextLength: number | null;
  maxOutputTokens: number | null;
  temperature: number | null;
  supportsReasoning: boolean | null;
  supportsVision: boolean | null;
  /** Optional catalog metadata only. It never authorizes tool execution. */
  supportsTools?: true;
  reasoningEfforts: string[];
  reasoningDefaultEffort: string;
}

interface ProviderEndpoints {
  endpointUrl: string;
  apiKey: string;
  webSearchEndpoint: string;
  webFetchEndpoint: string;
  webSearchEnabled: boolean;
  webFetchEnabled: boolean;
}

export interface ModelRoute {
  purposes?: string[];
  version: 1;
  id: string;
  remote: string;
  endpointUrl: string;
  apiKey: string;
}
export interface ProviderConfig extends ProviderEndpoints {
  routes?: ModelRoute[];
  version: 4;
  temperature?: string | number | null;
  contextLength: number | null;
  maxTokens: number | null;
  selectedModelId: string;
  selectedModelName: string;
  selectedEffort: string;
  selectedImageModelId: string;
  models: ModelProfile[];
}

/** A per-run profile records the effective selection, including private transport fields. */
export interface RequestProfile extends ProviderEndpoints {
  providerScope?: 'local' | 'account';
  remoteModel?: string;
  auxiliary?: ModelRoute[];
  model: string;
  temperature: number | null;
  contextLength: number;
  maxTokens?: number;
  reasoningEnabled: boolean | null;
  reasoningEffort: string;
  reasoningEfforts: string[];
  supportsVision: boolean | null;
  imageProfile?: { model: string; remoteModel?: string; endpointUrl?: string; apiKey?: string };
}

export type BackgroundAssistantSnapshot = Partial<AssistantSyncFields & Pick<Message, 'id' | 'role' | 'createdAt'>>;

/** Plain data only. Provider implementations stay in their owning runtime. */
export interface ReplyContextContract {
  id: string;
  version: number;
  required: boolean;
  maxChars: number;
  maxBlocks: number;
  timeoutMs: number;
}

interface BackgroundReplyStart {
  contextProviders?: ReplyContextContract[];
  ref: TurnRef;
  conversation: Conversation;
  profile: RequestProfile;
  commandId?: string;
  kind?: 'chat' | 'image';
  startedAt?: number;
  timeoutMs?: number;
  contextWindow?: number;
  favicon?: string;
  suggestionsEnabled?: boolean;
  autoTitleEnabled?: boolean;
  isManuallyRenamed?: boolean;
}

export interface BackgroundActiveReply {
  ref: TurnRef;
  commandId: string;
  kind: 'chat' | 'image';
  status: ActiveRunStatus;
  phase: ReplyPhase;
  phaseDetail?: string;
  phaseStartedAt?: number;
  startedAt: number;
  deadlineAt: number;
  remainingTimeoutMs: number;
  assistant: BackgroundAssistantSnapshot | null;
  contextSummary?: ContextSummary;
}

interface BackgroundTerminalReply {
  ref: TurnRef;
  status: TerminalRunStatus;
  assistant: BackgroundAssistantSnapshot | null;
  /** Absent on older workers. Completion alone does not confirm a write. */
  persisted?: boolean;
  error?: { name: string; message: string; code?: string };
}

interface BackgroundRecentReply extends BackgroundTerminalReply {
  contextSummary?: ContextSummary;
  title?: string;
  autoTitle?: AutoTitle;
  settledAt: number;
}

export type BackgroundReplyRequest =
  | { type: 'START'; requestId: string; payload: BackgroundReplyStart }
  | { type: 'CANCEL'; conversationId: string; runId: string }
  | { type: 'LIST'; requestId: string };

export type BackgroundReplyEvent =
  | { type: 'started'; requestId: string; ref: TurnRef }
  | { type: 'start-rejected'; requestId: string; code: string; message: string }
  | { type: 'snapshot'; requestId: string; activeRuns: BackgroundActiveReply[]; recentRuns: BackgroundRecentReply[] }
  | { type: 'phase'; ref: TurnRef; phase: ReplyPhase; phaseDetail?: string; phaseStartedAt?: number }
  | { type: 'message'; ref: TurnRef; patch: BackgroundAssistantSnapshot }
  | { type: 'context-summary'; conversationId: string; contextSummary: ContextSummary }
  | { type: 'model-event'; event: { type: string; runId: string; requestId: string; purpose: string;
      at: number; durationMs: number; conversationId?: string; turnId?: string } }
  | ({ type: 'terminal' } & (BackgroundTerminalReply | BackgroundRecentReply))
  | { type: 'decorated'; ref: TurnRef; assistant: BackgroundAssistantSnapshot }
  | { type: 'auto-title'; ref: TurnRef; conversationId: string; title: string; autoTitle: AutoTitle }
  | { type: 'saved'; conversationId: string; syncStatus: SyncStatus; syncError: string;
      syncDirectoryName?: string; writeRevision?: number; writeTimelineRevision?: number };

export type BackgroundReplyProtocol = BackgroundReplyRequest | BackgroundReplyEvent;

export interface AutomationControl {
  tag: string;
  name: string;
  domId: string;
  href: string;
  type: string;
}
export type AutomationStep = { page: number; url: string; intent?: string; optional?: boolean } & (
  | { kind: 'open' | 'arrive' }
  | { kind: 'handoff'; reason: '登录授权' | '退出登录'; provider?: 'github' | 'other' }
  | { kind: 'read'; keyword: string }
  | { kind: 'click' | 'search' | 'select'; control: AutomationControl; value: string }
);
export type AutomationSchedule =
  | { kind: 'manual' }
  | { kind: 'interval'; minutes: number }
  | { kind: 'daily' | 'weekdays'; time: string }
  | { kind: 'once'; at: number };

export interface AutomationSignIn {
  version: 1;
  provider: 'github';
  account: string;
  loginUrl: string;
  returnUrl: string;
}
export interface AutomationHealRecord {
  step: number;
  kind: 'remap' | 'dismiss_blocker' | 'skip_optional' | 'already_done';
  reason: string;
  fromName?: string;
  toName?: string;
  applied?: boolean;
}
export interface AutomationAiUpdate {
  at: number;
  summary: string;
  previousSteps: AutomationStep[];
}
export interface AutomationFlow {
  id: string;
  revision: number;
  name: string;
  steps: AutomationStep[];
  signIn?: AutomationSignIn;
  aiHeal?: boolean;
  lastAiUpdate?: AutomationAiUpdate;
  schedule: AutomationSchedule;
  verified: boolean;
  next: number;
}
export interface AutomationRun {
  id: string;
  flowId: string;
  name: string;
  start: number;
  scheduled: boolean;
  status: 'running' | 'done' | 'failed' | 'stopped' | 'uncertain';
  step: number;
  message: string;
  excerpts: { page: number; url: string; text: string; truncated: boolean }[];
  heals?: AutomationHealRecord[];
}
export interface AutomationBook {
  version: 1;
  flows: AutomationFlow[];
  runs: AutomationRun[];
}
