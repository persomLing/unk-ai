import type { ImageAttachment, PageContext, PageSource, PageTarget, RequestProfile, VisualContextItem } from './domain.ts';

export type ToolJson = null | string | number | boolean | ToolJsonObject | readonly ToolJson[];
export interface ToolJsonObject { readonly [key: string]: ToolJson }

export interface ToolParameterSchema {
  readonly type: 'object';
  readonly properties: ToolJsonObject;
  readonly required: readonly string[];
  readonly additionalProperties: false;
}

export interface ToolExecutionContext {
  readonly signal: AbortSignal;
  readonly deadlineAt: number;
  readonly runId: string;
  readonly pageTarget?: PageTarget;
  readonly supportsVision: boolean;
}

export interface ToolExecutionOutcome {
  readonly ok: boolean;
  readonly payload: ToolJsonObject;
  readonly ephemeralImages?: readonly { dataUrl: string; evidence: VisualContextItem }[];
  readonly sources?: readonly PageSource[];
  readonly truncated?: boolean;
  readonly errorCode?: string;
}

export interface ReadOnlyToolDefinition<TArgs = unknown> {
  readonly name: string;
  readonly description: string;
  readonly parameters: ToolParameterSchema;
  readonly access: 'read-only';
  readonly scope: 'page' | 'repository' | 'site' | 'web' | 'run';
  readonly requiresVision?: boolean;
  readonly countsAgainstSearchBudget?: boolean;
  /** Shared by public search and source reads. Listing tools must not start the clock. */
  readonly webBudget?: { start(at: number): number; exhausted(): boolean };
  readonly concurrentSafe?: boolean;
  readonly strict?: true;
  readonly timeoutMs: number;
  readonly maxResultBytes: number;
  readonly cancellation: 'abort-signal';
  readonly retrySafe: true;
  validateArgs(input: unknown): TArgs | undefined;
  canonicalKey?(args: TArgs): string;
  execute(args: TArgs, context: ToolExecutionContext): ToolExecutionOutcome | Promise<ToolExecutionOutcome>;
}

export interface LoopBudgetPolicy {
  readonly maxToolRounds: number;
  readonly maxToolCalls: number;
  /** Web requests use their own timeout and the turn deadline, independent of page budgets. */
  readonly independentWeb?: boolean;
  readonly maxSearches?: number;
  readonly maxImages: number;
  readonly toolTimeMs: number;
}

/** A plan exists only for a turn with a freshly prepared browser target. */
export interface PageReadToolPlan {
  readonly target: Readonly<PageTarget>;
  readonly tools: readonly ReadOnlyToolDefinition[];
  readonly instructions: string;
  readonly referenceData?: string;
  captureViewport?(signal: AbortSignal): Promise<ImageAttachment[]>;
}

export interface PageReadTools {
  (options: { page: PageContext; profile: Pick<RequestProfile, 'supportsVision' | 'webSearchEnabled'>;
    allowDeepReading: boolean }): PageReadToolPlan | null;
  supportsRepository?(url: string | undefined, profile: Pick<RequestProfile, 'webSearchEnabled'>): boolean;
}
