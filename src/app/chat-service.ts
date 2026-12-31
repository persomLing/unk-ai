import { modelQuestionText } from '../utils/video-source-text.ts';
import type { BackgroundAssistantSnapshot, Conversation, Message, PageSource, RequestProfile, TurnRef, VisualContextSummary } from '../types/domain.ts';
import type { PageCommandDescriptor } from '../types/slots.ts';
import type { PageReadToolPlan } from '../types/tools.ts';
import type { DiagnosticInput } from '../utils/diagnostic-schema.ts';
import type { createConversationRepository } from './conversation-repository.ts';
import type { createTurnRunner } from './turn-runner.ts';
import type { createModelGateway } from './model-gateway.ts';
import type { ContextCollection, createContextAssembler } from './context-assembler.ts';
import type { createContextService } from './context-service.ts';

type ModelGateway = ReturnType<typeof createModelGateway>;
type ModelRun = ReturnType<ModelGateway['createRun']>;
type Runner = ReturnType<typeof createTurnRunner>;
type Run = ReturnType<Runner['begin']>;
type Repository = ReturnType<typeof createConversationRepository>;
type PageCommandPolicy = ReturnType<NonNullable<PageCommandDescriptor['replyPolicy']>>;
type ChatPolicy = PageCommandPolicy & { fundMode?: boolean; research?: boolean; suggestions?: boolean };
type ChatProfile = RequestProfile & { id?: string };
type RequestMessages = ReturnType<typeof requestMessagesFor>;
type SuggestionPrompt = { question: string; answer: string; sources?: PageSource[]; page?: PageSource | null };
type RequestPage = (NonNullable<Parameters<typeof requestMessagesFor>[2]> & NonNullable<Conversation['pageContext']>) | null | undefined;
type SubmittedMessage = Message & { researchEnabled?: boolean };
type RequestConversation = Omit<Conversation, 'messages'> & { messages: SubmittedMessage[]; repository?: { url: string; owner: string; name: string } };
type ResearchToolSession = typeof import('../sidepanel/features/web-research/research-tools.ts').createResearchToolSession;
type FundToolSession = typeof import('../sidepanel/features/fund-mode/fund-answer-loop.ts').createFundToolSession;
type PrepareInput = Parameters<NonNullable<PageCommandPolicy['prepareContext']>>[0]['input'];
type GenerateOptions = {
  conversation: RequestConversation;
  assistant: Message;
  profile?: ChatProfile | null;
  contextWindow: number;
  run?: Run;
  modelRun?: ModelRun;
  favicon?: string;
  pageTools?: PageReadToolPlan | null;
  assertOwner?: () => void;
};
type ChatDependencies = {
  repository: Repository;
  runner: Runner;
  modelGateway: ModelGateway;
  contextAssembler?: ReturnType<typeof createContextAssembler> | null;
  researchTools?: ResearchToolSession | null;
  fundTools?: FundToolSession | null;
  recordDiagnostic?: (event: DiagnosticInput) => unknown;
  replyPolicyFor?: (user: Message) => ChatPolicy;
  suggestionsEnabled?: () => boolean;
  onSuggestionTask?: (task: Promise<void>) => void;
  compress?: ReturnType<typeof createContextService>['compress'] | ((...args: Parameters<ReturnType<typeof createContextService>['compress']>) => Promise<void>);
  validateMemory?(attachments: NonNullable<Message['attachments']>, conversationId: string, signal: AbortSignal): Promise<void>;
  now?: () => number;
  setInterval?: typeof globalThis.setInterval;
  clearInterval?: typeof globalThis.clearInterval;
};
type AnswerResult = {
  content: string;
  sources: (PageSource & { favicon?: string; domain?: string })[];
  visualContextSummary?: VisualContextSummary;
  fundSkillId?: string;
  fundSources?: unknown[];
  fundCharts?: unknown[];
};
type ToolAnswerArguments = {
  connection: ModelRun;
  run: Run;
  messages: RequestMessages;
  contextWindow: number;
  maxTokens?: number;
  now: () => number;
  requestIdPrefix: string;
  onDelta(delta: string, full: string): void;
  onReasoning(delta: string, full: string): void;
  onToolStart(): void;
};
type ResearchAnswerArguments = ToolAnswerArguments & { createTools: ResearchToolSession; fetchEnabled: boolean; userUrls: string[]; onSources(sources: PageSource[]): void };
type GeneratedReply = BackgroundAssistantSnapshot & { content: string };
type FriendlyError = { name?: string; message?: string; code?: string };

import { fitMessagesToBudget, requestMessagesFor } from '../utils/context.ts';
import { pageSourceFor, sourceMatchesPage } from '../utils/turn-source.ts';
import { pageForResearchScope, readSourcesForPage } from '../utils/research-context.ts';
import { suggestionMessages, parseSuggestionResponse } from '../sidepanel/features/messages/model-suggestions.ts';
import { samePrompt } from './turn-input.ts';
import { runResearchAnswer, researchContextReserve } from '../sidepanel/features/web-research/research-answer-loop.ts';
import { createWebResearchTools } from '../sidepanel/features/web-research/research-read-tools.ts';
import { createWebResearchBudget, extractUserPublicUrls } from '../sidepanel/features/web-research/research-tools.ts';
import { runFundResearchAnswer, fundContextReserve } from '../sidepanel/features/fund-mode/fund-answer-loop.ts';
import { hasSelectedSkill, selectedSkill, SKILL_PROVIDER_ID } from '../sidepanel/features/skills/skill-context.ts';
import { pluginForMessage, PLUGIN_PROVIDER_ID } from '../sidepanel/features/plugins/plugin-context.ts';
import { appendProviderContext, requiredContextReserve } from './context-request.ts';
import { awaitWithAbort, awaitWithTimeout } from '../utils/abortable.ts';
import { assertPageTarget } from '../utils/page-target.ts';
import { summarizeVisualContext } from '../utils/page-visual-context.ts';
import { ContextProviderError } from './context-assembler.ts';
import { mergeReadOnlySources, readOnlyContextReserve, runReadOnlyAnswerLoop } from './readonly-answer-loop.ts';
export { appendProviderContext } from './context-request.ts';

function friendlyError<T>(error: T): T | Error {
  if ((error as FriendlyError | null | undefined)?.name === 'AbortError') return error;
  if (error instanceof TypeError && /fetch/i.test(error.message)) return new Error('无法连接模型服务，请检查网络、Endpoint 与服务状态。');
  return error;
}

/** Executes a prepared chat turn. Presentation is a subscriber of TurnRunner;
 * this service never reads current UI state or owns an assistant DOM element. */
export function createChatService({ repository, runner, modelGateway, contextAssembler,
  researchTools = null,
  fundTools = null,
  recordDiagnostic,
  replyPolicyFor = () => ({}),
  suggestionsEnabled = () => true,
  onSuggestionTask = () => {},
  compress = async () => {}, validateMemory, now = Date.now, setInterval: every = globalThis.setInterval,
  clearInterval: clearEvery = globalThis.clearInterval }: ChatDependencies = {} as ChatDependencies) {
  const effects = new Set<ModelRun>();
  const generations = new WeakMap<Run, Promise<GeneratedReply | null>>();
  let disposed = false;

  async function suggest(ref: TurnRef, profile: ChatProfile, answer: string, release: () => void): Promise<void> {
    let effect: ModelRun | undefined;
    try {
      const target = repository.get(ref);
      if (!target || target.assistant.status !== 'complete' || disposed) return;
      if (!suggestionsEnabled()) return;
      effect = modelGateway.createRun({ runId: `${ref.runId}:suggestions`, profile,
        diagnosticContext: { conversationId: ref.conversationId, turnId: ref.turnId } });
      effects.add(effect);
      const question = modelQuestionText(target.user, target.user.displayContent || target.user.content || '');
      const raw = await effect.request({ requestId: 'suggestions', purpose: 'suggestions', timeoutMs: 12000,
        messages: (suggestionMessages as (options: SuggestionPrompt) => RequestMessages)({ question, answer, sources: target.assistant.sources,
          page: target.user.pageContextEnabled === false ? null : target.user.pageSource || null }) });
      if (disposed || !effects.has(effect) || !suggestionsEnabled()) return;
      const current = repository.get(ref);
      if (!current || current.assistant.status !== 'complete' || current.assistant.content !== answer) return;
      const suggestions = parseSuggestionResponse(raw, { question, answer, requireGrounding: true }).filter((value: string) => !samePrompt(value, question));
      if (suggestions.length && repository.decorate(ref, { suggestions })) repository.schedule(ref);
    } catch { /* Optional post-turn work does not change the answer's outcome. */ }
    finally {
      release();
      if (effect) { effects.delete(effect); effect.dispose(); }
    }
  }

  function generate(options: GenerateOptions): Promise<GeneratedReply | null> {
    const { assistant, run: suppliedRun } = options;
    const run = suppliedRun || runner.begin({ commandId: assistant.id });
    // Idempotency wraps preparation and post-turn effects as well as transport.
    // A second delivery must not clear partial output or repeat suggestions.
    if (generations.has(run)) return generations.get(run)!;
    const pending = Promise.resolve().then(() => executeGeneration({ ...options, run }));
    generations.set(run, pending);
    return pending;
  }

  async function executeGeneration({ conversation, assistant, profile, contextWindow, run, modelRun,
    favicon = '', pageTools, assertOwner = () => {} }: GenerateOptions & { run: Run }): Promise<GeneratedReply | null> {
    let connection: ModelRun | undefined, timer: ReturnType<typeof setInterval> | null = null;
    let webTools: ReturnType<typeof createWebResearchTools> | undefined;
    let releaseSuggestionHold: (() => void) | undefined;
    try {
      if (disposed) { run.cancel(); return null; }
      run.assertCurrent();
      const index = conversation.messages.findIndex(message => message.id === assistant.id);
      const user = conversation.messages.slice(0, index).findLast(message => message.role === 'user');
      if (!user) { run.fail(new Error('找不到本轮提问。')); return null; }
      if (!run.ref) run.bind({ conversation, user, assistant });
      selectedSkill(user.attachments);
      const submittedUser = structuredClone(user);
      const plugin = pluginForMessage(submittedUser);
      const policy = replyPolicyFor(submittedUser);
      const formatContent = policy.formatContent || ((content: string) => content);
      const requiredContext = [...new Set([...(hasSelectedSkill(user.attachments) ? [SKILL_PROVIDER_ID] : []), ...(policy.requiredContext || [])])];
      if (plugin?.context) requiredContext.push(PLUGIN_PROVIDER_ID);
      if (requiredContext.length && !contextAssembler) throw new Error('本轮 Skill 或必需上下文能力未装配，无法执行所选任务。');
      const ref = run.ref!;
      const assertCurrent = () => {
        run.assertCurrent();
        assertOwner();
        if (disposed || !repository.get(ref)) throw new DOMException('本轮消息已被替换或运行环境已关闭。', 'AbortError');
      };
      const validateSelectedMemory = async () => {
        const attachments = submittedUser.attachments || [];
        if (!attachments.some(item => item.type === 'document' && item.memoryRef)) return;
        if (!validateMemory) throw new Error('当前环境无法核对记忆，请移除引用。');
        await awaitWithTimeout(validateMemory(attachments, ref.conversationId, run.signal), {signal:run.signal, timeoutMs:5000});
        assertCurrent();
      };
      await validateSelectedMemory();
      if (!profile) { run.fail(new Error('请先在设置中添加至少一个模型。')); return null; }
      const fixedProfile = structuredClone(profile);
      const outlineEffort = policy.outlineReasoningEffortFor?.(fixedProfile);
      const messageOptions = { imageGenerationAvailable: Boolean(fixedProfile.imageProfile?.model) };
      const fundModeEnabled = Boolean(submittedUser.fundMode && typeof fundTools === 'function' && policy.fundMode !== false);
      const researchEnabled = policy.research !== false && typeof researchTools === 'function' && fixedProfile.webSearchEnabled !== false;
      const requestPage: RequestPage = policy.isolated || user.pageContextEnabled === false
        || (user.pageSource && !sourceMatchesPage(user.pageSource, conversation.pageContext))
        ? null : structuredClone(pageForResearchScope(conversation.pageContext, user.readingPolicy ?? user.researchEnabled)) as RequestPage;
      const question = modelQuestionText(user, user.displayContent || user.content || '');
      const userResearchUrls = researchEnabled && fixedProfile.webFetchEnabled !== false ? extractUserPublicUrls(question) : [];
      connection = modelRun || modelGateway.createRun({ runId: run.runId, profile: fixedProfile, signal: run.signal, deadlineAt: run.deadlineAt });
      const initialVisualContextSummary = submittedUser.includeVisual ? summarizeVisualContext(submittedUser.attachments) : undefined;
      const hasViewport = initialVisualContextSummary?.items.some(item => item.kind === 'viewport');
      const activePageTools = !submittedUser.pageCommand && submittedUser.pageContextEnabled === true && requestPage ? pageTools : null;
      if (activePageTools) assertPageTarget(activePageTools.target, requestPage!);
      const supportsVision = connection.modelInfo?.supportsVision === true;
      const pageReadTools = activePageTools?.tools.filter(tool => (!tool.requiresVision || supportsVision)
        && (!hasViewport || tool.name !== 'capture_page_viewport')) ?? [];
      if (activePageTools && researchEnabled) {
        webTools = createWebResearchTools({ connection, signal: run.signal, deadlineAt: run.deadlineAt,
          fetchEnabled: fixedProfile.webFetchEnabled !== false, userUrls: userResearchUrls, now, createTools: researchTools! });
      }
      const legacyResearch = researchEnabled && !fundModeEnabled && !activePageTools;
      const webBudget = legacyResearch ? createWebResearchBudget(now) : undefined;
      const readOnlyTools = [...(webTools?.tools ?? []), ...pageReadTools];
      const readOnlySetup = readOnlyTools.length ? { tools: readOnlyTools,
        instructions: [webTools?.instructions, activePageTools?.instructions].filter(Boolean).join('\n'),
        referenceData: activePageTools?.referenceData } : null;
      let reasoningStartedAt = 0, reasoningFinishedAt = 0, reasoning = '';
      let reasoningElapsedMs = 0, reasoningSegmentAt: number | null = null;
      const duration = () => reasoningStartedAt ? Math.max(1, Math.round((reasoningElapsedMs
        + (reasoningSegmentAt === null ? 0 : now() - reasoningSegmentAt)) / 1000)) : 0;
      const pauseReasoning = () => {
        if (reasoningSegmentAt === null) return;
        reasoningElapsedMs += Math.max(0, now() - reasoningSegmentAt);
        reasoningSegmentAt = null;
        reasoningFinishedAt = now();
      };
      run.update({ content: '', reasoning: '', reasoningSeconds: 0, reasoningStartedAt: undefined,
        reasoningFinishedAt: undefined, model: fixedProfile.model, modelId: fixedProfile.model, reasoningEffort: fixedProfile.reasoningEffort,
        ...policy.assistantFields });
      const result = await run.execute(async () => {
        assertCurrent();
        const requestReserve = Number(fixedProfile.maxTokens || 0)
          + (fundModeEnabled ? fundContextReserve({ now: now() }) : 0)
          + (legacyResearch ? researchContextReserve({ fetchEnabled: fixedProfile.webFetchEnabled !== false, now: now(), userUrls: userResearchUrls }) : 0)
          + (readOnlySetup ? readOnlyContextReserve(readOnlySetup) : 0);
        const requestConversation = policy.isolated ? { messages: [submittedUser, assistant] } : conversation;
        let contextInput: PrepareInput = { question, selection: submittedUser.selection || null, attachments: submittedUser.attachments || [] };
        if (plugin) contextInput.plugin = plugin;
        if (policy.prepareContext) {
          // Registration failures must precede any auxiliary model work.
          for (const id of requiredContext) {
            try {
              const status = contextAssembler!.status?.(id);
              if (status?.status === 'disabled' || status?.status === 'failed') throw new Error(status.error?.message || '能力已停用');
            } catch (error) { throw new ContextProviderError(id, new Error('未注册或无法使用该能力', { cause: error })); }
          }
          run.phase('collecting-context');
          const prepared = await awaitWithAbort(Promise.resolve().then(() => {
            assertCurrent();
            return policy.prepareContext!({ input: structuredClone(contextInput),
              // Reserve the real current question and wrappers; history can be
              // compressed after required data has been prepared.
              messages: requestMessagesFor({ messages: [submittedUser, assistant] }, assistant.id, requestPage, messageOptions),
              contextWindow, maxTokens: requestReserve, signal: run.signal, assertCurrent, ref,
              profile: { id: fixedProfile.id, endpointUrl: fixedProfile.endpointUrl, model: fixedProfile.model, reasoningEffort: outlineEffort },
              onProgress({ completed, total, label = '预读字幕' }) {
                assertCurrent();
                run.phase('collecting-context', `${label} ${completed}/${total}`);
              },
              requestText: async ({ requestId, messages, maxTokens, signal, retried }) => {
                assertCurrent();
                const raw = await connection!.request({ requestId, messages, maxTokens, signal, retried,
                  purpose: 'video-summary', timeoutMs: 60000,
                  ...(outlineEffort ? { reasoningEffort: outlineEffort, temperature: undefined } : { temperature: 0 }) });
                assertCurrent();
                return raw;
              } });
          }), run.signal);
          assertCurrent();
          contextInput = { ...contextInput, ...prepared };
        }
        let collected: ContextCollection = { blocks: [], issues: [] };
        if (contextAssembler) {
          if (!policy.prepareContext) run.phase('collecting-context');
          collected = await contextAssembler.collect(contextInput, {
            ...ref, signal: run.signal, deadlineAt: run.deadlineAt, mode: 'chat',
            model: connection!.modelInfo, target: pageSourceFor(requestPage),
            budget: { contextWindow, maxTokens: fixedProfile.maxTokens || 0 },
          }, { required: requiredContext, ...(plugin ? { maxChars: plugin.context && hasSelectedSkill(user.attachments) ? 100000 : 60000 }
            : policy.contextMaxChars === undefined ? {} : { maxChars: policy.contextMaxChars }) });
          assertCurrent();
          if (collected.issues.length) run.update({ contextIssues: collected.issues.map(issue => ({ providerId: issue.providerId || (issue as typeof issue & { id?: string }).id!, code: issue.code })) });
        }
        // Required provider data is known before compression. Reserve it along
        // with the real tool definitions/instructions and configured output.
        const baseReserve = requestReserve + requiredContextReserve(collected.blocks, requiredContext);
        if (!policy.isolated) {
          run.phase('compressing');
          await compress(conversation, assistant.id, { signal: run.signal, profile: fixedProfile, modelRun: connection,
            reserveTokens: baseReserve, contextWindow, page: requestPage });
        }
        assertCurrent();
        await validateSelectedMemory();
        const buildRequestMessages = () => appendProviderContext(
          fitMessagesToBudget(requestConversation, requestMessagesFor(requestConversation, assistant.id, requestPage, messageOptions), contextWindow, baseReserve),
          collected.blocks, contextWindow, requestReserve, { required: requiredContext },
        );
        let messages = buildRequestMessages();
        run.phase('waiting-model');
        timer = every(() => {
          if (reasoningSegmentAt !== null) run.update({ reasoningSeconds: duration() });
        }, 1000);
        let receivedOutput = false, pageToolStarted = false;
        const callbacks = {
          onDelta: (_delta: string, full: string) => {
            if (!full) return;
            receivedOutput = true;
            pauseReasoning();
            run.phase('answering');
            if (run.update({ content: formatContent(full), reasoningFinishedAt: reasoningFinishedAt || undefined, reasoningSeconds: duration() })) repository.schedule(ref);
          },
          onReasoning: (_delta: string, full: string) => {
            if (full) receivedOutput = true;
            reasoning = full;
            if (full && !reasoningStartedAt) reasoningStartedAt = now();
            if (full && reasoningSegmentAt === null) { reasoningSegmentAt = now(); reasoningFinishedAt = 0; }
            run.phase('reasoning');
            if (run.update({ reasoning: full, reasoningStartedAt: reasoningStartedAt || undefined,
              reasoningFinishedAt: reasoningFinishedAt || undefined, reasoningSeconds: duration() })) repository.schedule(ref);
          },
        };
        const pageSources = [...(policy.sources || []), ...readSourcesForPage(requestPage, favicon)];
        const sourcesFor = (values: PageSource[]) => readOnlySetup ? mergeReadOnlySources(pageSources, values) : [...pageSources, ...values];
        const onSources = (values: PageSource[]) => {
          assertCurrent();
          if (run.update({ sources: sourcesFor(values) })) repository.schedule(ref);
        };
        const onVisualEvidence = (summary: VisualContextSummary) => {
          assertCurrent();
          if (run.update({ visualContextSummary: summary })) repository.schedule(ref);
        };
        const onToolStart = () => {
          if (readOnlySetup) pageToolStarted = true;
          pauseReasoning();
          run.update({ reasoningFinishedAt: reasoningFinishedAt || undefined, reasoningSeconds: duration() });
        };
        const toolRun = { runId: run.runId, signal: run.signal, deadlineAt: run.deadlineAt, phase: run.phase, assertCurrent };
        assertCurrent();
        const answerStartedAt = now();
        const runAnswerAttempt = (currentMessages: RequestMessages, requestIdPrefix = ''): Promise<AnswerResult> => (fundModeEnabled
          ? runFundResearchAnswer({ connection: connection!, run: toolRun, messages: currentMessages, createSession: fundTools!,
            hasPageContext: Boolean(requestPage?.text),
            skillId: submittedUser.fundSkillId || '',
            question,
            contextWindow, maxTokens: fixedProfile.maxTokens, now, requestIdPrefix, ...callbacks, onToolStart,
            extraTools: readOnlySetup?.tools, extraInstructions: readOnlySetup?.instructions, extraReferenceData: readOnlySetup?.referenceData,
            pageTarget: activePageTools?.target, supportsVision, initialVisualContextSummary, onVisualEvidence, onSources, recordDiagnostic,
            onFundMeta: ({ fundSources, fundCharts, fundSkillId }: Pick<AnswerResult, 'fundSources' | 'fundCharts' | 'fundSkillId'>) => {
              assertCurrent();
              if (run.update({ fundMode: true, ...(fundSkillId ? { fundSkillId } : {}), fundSources, fundCharts })) repository.schedule(ref);
            } })
          : legacyResearch
            ? (runResearchAnswer as unknown as (options: ResearchAnswerArguments) => Promise<AnswerResult>)({ connection: connection!, run, messages: currentMessages,
              createTools: options => researchTools!({ ...options, webBudget }), contextWindow,
              maxTokens: fixedProfile.maxTokens, fetchEnabled: fixedProfile.webFetchEnabled !== false, userUrls: userResearchUrls, now, requestIdPrefix, ...callbacks,
              onToolStart, onSources })
            : readOnlySetup
              ? runReadOnlyAnswerLoop({ ...readOnlySetup, connection: connection!, run: toolRun,
                context: { pageTarget: activePageTools?.target, supportsVision },
                messages: currentMessages, contextWindow, maxTokens: fixedProfile.maxTokens, now, requestIdPrefix, recordDiagnostic,
                initialVisualContextSummary, ...callbacks, onToolStart, onVisualEvidence, onSources })
              : connection!.request({ requestId: `${requestIdPrefix}answer`, purpose: 'answer', messages: currentMessages, ...callbacks })
                .then((content): AnswerResult => ({ content, sources: [] })));
        let result: AnswerResult;
        try {
          result = await runAnswerAttempt(messages, '');
        } catch (error) {
          assertCurrent();
          if ((error as Error & { code: string } | null | undefined)?.code !== 'ERR_MODEL_CONTEXT_LENGTH'
            || receivedOutput || pageToolStarted || policy.isolated) throw error;
          run.phase('compressing', '上下文超出模型上限，正在整理较早记录…');
          const compacted = await compress(conversation, assistant.id, { manual: true, signal: run.signal,
            profile: fixedProfile, modelRun: connection, reserveTokens: baseReserve, contextWindow, page: requestPage });
          assertCurrent();
          if (!compacted) throw error;
          await validateSelectedMemory();
          assertCurrent();
          messages = buildRequestMessages();
          run.phase('waiting-model');
          result = await runAnswerAttempt(messages, 'compact-');
        }
        assertCurrent();
        const answerMs = Math.max(0, now() - answerStartedAt);
        pauseReasoning();
        const sources = sourcesFor(result.sources);
        if (requestPage && conversation.repository?.url === requestPage.url && !sources.some(source => source.url === requestPage.url)) {
          const repo = conversation.repository;
          sources.push({ title: `${repo.owner}/${repo.name}`, url: repo.url, domain: 'github.com', favicon: 'https://github.githubassets.com/favicons/favicon.svg' });
        }
        const latestUsage = connection!.latestUsage?.();
        const providerTokenUsage = latestUsage?.source === 'provider' && Number.isInteger(latestUsage.providerUsage?.inputTokens)
          ? {
            version: 1,
            source: 'provider',
            modelId: fixedProfile.model,
            contextWindow,
            inputTokens: latestUsage.providerUsage!.inputTokens,
            ...(latestUsage.providerUsage!.outputTokens !== undefined ? { outputTokens: latestUsage.providerUsage!.outputTokens } : {}),
            ...(latestUsage.providerUsage!.totalTokens !== undefined ? { totalTokens: latestUsage.providerUsage!.totalTokens } : {}),
            ...(latestUsage.providerUsage!.cachedInputTokens !== undefined ? { cachedInputTokens: latestUsage.providerUsage!.cachedInputTokens } : {}),
            ...(latestUsage.providerUsage!.reasoningTokens !== undefined ? { reasoningTokens: latestUsage.providerUsage!.reasoningTokens } : {}),
            estimatedInputTokens: latestUsage.estimatedUsed || 0,
            summaryThroughId: conversation.contextSummary?.throughMessageId || '',
          }
          : null;
        if (policy.suggestions !== false) releaseSuggestionHold = repository.hold(ref);
        return { content: formatContent(result.content), reasoning, reasoningSeconds: duration(), sources,
          pageSource: pageSourceFor(requestPage),
          ...(result.visualContextSummary ? { visualContextSummary: result.visualContextSummary } : {}),
          ...(providerTokenUsage ? { tokenUsage: providerTokenUsage } : {}),
          ...(fundModeEnabled ? {
            fundMode: true,
            ...(result.fundSkillId || submittedUser.fundSkillId ? { fundSkillId: result.fundSkillId || submittedUser.fundSkillId } : {}),
            fundSources: result.fundSources || [],
            fundCharts: result.fundCharts || [],
          } : {}),
          ...policy.assistantFields, ...policy.completionFields?.({ answerMs }) };
      }) as GeneratedReply | null;
      if (releaseSuggestionHold && run.status === 'completed' && result?.content) {
        const task = suggest(ref, fixedProfile, result.content, releaseSuggestionHold);
        releaseSuggestionHold = undefined;
        onSuggestionTask(task);
      }
      return result;
    } catch (error) { run.fail(friendlyError(error)); return null; }
    finally {
      releaseSuggestionHold?.();
      clearEvery(timer!); webTools?.dispose(); if (!modelRun) connection?.dispose();
    }
  }

  function cancelSuggestions() {
    for (const effect of effects) effect.dispose();
    effects.clear();
  }

  return Object.freeze({ generate, cancelSuggestions, dispose() { disposed = true; cancelSuggestions(); } });
}
