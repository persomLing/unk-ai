import { createTurnRunner } from '../../app/turn-runner.js';
import { createConversationRepository } from '../../app/conversation-repository.js';
import { createConversationService } from '../../app/conversation-service.js';
import { createChatService } from '../../app/chat-service.js';
import { createContextService } from '../../app/context-service.js';
import { createContextAssembler } from '../../app/context-assembler.js';
import { createModelGateway } from '../../app/model-gateway.js';
import { createApplicationDiagnostics } from '../../utils/diagnostic-observer.js';
import { readSourcesForPage } from '../../utils/research-context.js';
import { createResearchToolSession } from '../features/web-research/research-tools.js';
import { createFundToolSession } from '../features/fund-mode/fund-answer-loop.js';
import { createPublicResearchTransport } from '../features/web-research/public-research-transport.js';
import { createSkillContextProvider } from '../features/skills/skill-context.js';
import { createVideoContextProvider } from '../features/video-notes/transcript-context.js';
import { createVideoNotesCommand } from '../features/video-notes/video-notes-command.js';
import { readVideoTranscript as readTranscriptFromPort } from '../features/video-notes/video-reading-client.js';
import { captureVideoStill, scanVideoPage } from '../features/video-notes/video-scan-client.js';
import { createVideoIllustration } from '../features/video-notes/video-illustration.js';
import { settleInterruptedIllustrations } from '../features/illustration/illustration-lifecycle.js';
import { createImageReply } from '../features/illustration/image-reply.js';
import { createConversationAutoTitle } from '../features/history/conversation-auto-title.js';
import { directImageForMessage } from '../../utils/image-generation-command.js';
import { ASSISTANT_SYNC_FIELDS } from '../../utils/background-reply-protocol.js';

export function readingDiagnosticEvidence(page) {
  return { hasPageContext: Boolean(page?.text?.trim()), textChars: page?.text?.length || 0,
    sourceCount: readSourcesForPage(page).length,
    truncated: Boolean(page?.truncated || page?.networkReading?.truncated || page?.structure?.research?.truncated),
    cached: page?.networkReading?.status === 'reused' };
}
/** Core application wiring. New context providers are registered here through
 * descriptors; they never need to change submit/retry or the model stream. */
export function createSidepanelApplication({ state, conversationSaver, browser, agentSlot,
  modelGateway = createModelGateway(), contextProviders = [],
  backgroundReply = null,
  textOnly = false, suggestionsEnabled = () => true,
  autoTitleEnabled = () => false, loadConversation = null, writeConversation = null,
  isManuallyRenamed = () => false, onAutoTitleUpdated = () => {},
  readVideoTranscript = (target, options) => readTranscriptFromPort(browser?.connect, target, options),
  scanVideo = (offer, options) => scanVideoPage(browser?.connect, offer, options),
  researchTools = createResearchToolSession, fundTools = createFundToolSession, researchOptions = {}, recordDiagnostic = () => {}, nowMs = Date.now, ...ports }) {
  // Config loads after this composition and may change later. ChatService
  // checks the search setting from each turn's frozen model profile.
  const publicResearch = createPublicResearchTransport(researchOptions);
  const listeners = new Set();
  const emit = event => { for (const listener of listeners) { try { listener(event); } catch {} } };
  const delegatedSaver = backgroundReply && conversationSaver ? {
    ...conversationSaver,
    schedule(conversation, options) {
      if (backgroundReply.isDelegated?.(options?.message?.runId)) return null;
      return conversationSaver.schedule(conversation, options);
    },
  } : conversationSaver;
  const repository = createConversationRepository({ getConversation: () => state.conversation,
    saver: delegatedSaver, createId: ports.makeId, now: ports.now,
    onChange: event => {
      if (event.kind === 'decorate' && state.conversation?.id === event.ref.conversationId) emit({ type: 'conversation' });
    } });
  const runner = createTurnRunner({ repository, createId: ports.makeId, now: nowMs });
  const diagnostics = createApplicationDiagnostics({ record: recordDiagnostic, runner, repository });
  const observedPorts = { ...ports,
    readCurrentPageForRequest: diagnostics.wrap(ports.readCurrentPageForRequest, {
      identify: (_question, options) => ({ tabId: options?.target?.id ?? options?.target?.tabId, documentId: options?.target?.documentId }),
      describe: (_question, options) => ({ stage: options?.deep ? 'inspect' : 'read' }), summarize: readingDiagnosticEvidence }),
    enhancePageReading: diagnostics.wrap(ports.enhancePageReading, { stage: 'inspect', summarize: readingDiagnosticEvidence,
      identify: (_question, options) => ({ tabId: options?.target?.id ?? options?.target?.tabId, documentId: options?.target?.documentId }) }),
  };
  for (const name of ['ensureConversation', 'ensureConfigured', 'getDirectoryInfo', 'promoteTemporaryConversation']) {
    observedPorts[name] = diagnostics.wrap(ports[name], { event: 'storage', source: 'storage', stage: name === 'ensureConfigured' ? 'settings' : 'preparing',
      summarize: result => name === 'ensureConfigured' ? { ok: result === true }
        : name === 'getDirectoryInfo' ? { permissionGranted: result?.granted === true } : { ok: Boolean(result?.id) } });
  }
  const videoNotes = createVideoNotesCommand({ readTranscript: readVideoTranscript, scanVideo, now: nowMs });
  const pageCommands = Object.freeze(textOnly ? {} : { 'video-notes': videoNotes });
  const contextAssembler = createContextAssembler({ providers: [createSkillContextProvider(), createVideoContextProvider(), ...contextProviders] });
  const contextService = createContextService({ state, modelGateway, profileFor: ports.profileFor,
    createId: ports.makeId, now: ports.now,
    save: conversation => conversationSaver.schedule(conversation),
    onEvent: event => emit(event.type === 'settled' ? { ...event, type: 'compression-settled' } : event) });
  const chatService = createChatService({ repository, runner, modelGateway, contextAssembler, now: nowMs,
    replyPolicyFor: textOnly ? () => ({ suggestions: false }) : videoNotes.replyPolicy,
    suggestionsEnabled,
    compress: textOnly ? undefined : contextService.compress,
    fundTools: !textOnly && fundTools ? fundTools : null,
    researchTools: !textOnly && researchTools ? options => {
      const session = researchTools({ ...options, fallbackSearch: publicResearch.search, fallbackFetch: publicResearch.fetch });
      return { ...session, execute: diagnostics.wrap(session.execute, { event: 'research', source: 'web-research', stage: 'research',
        summarize: result => ({ resultCount: result?.sources?.length || (result?.source ? 1 : 0) }) }) };
    } : null });
  const generateImage = createImageReply({ repository, getProfile: () => ports.profileFor(undefined, undefined, { allowDefaultModel: true }), makeId: ports.makeId });
  const replyService = { generate: options => {
    const isImage = !textOnly && directImageForMessage(repository.get(options.run.ref)?.user);
    if (backgroundReply && !textOnly) {
      const conversationId = options.run.ref?.conversationId;
      return backgroundReply.execute({
        ...options,
        kind: isImage ? 'image' : 'chat',
        suggestionsEnabled: Boolean(suggestionsEnabled()),
        autoTitleEnabled: !textOnly && Boolean(autoTitleEnabled()),
        isManuallyRenamed: Boolean(isManuallyRenamed(conversationId)),
      });
    }
    return isImage ? generateImage(options) : chatService.generate(options);
  } };
  const conversationService = createConversationService({ state, browser, agentSlot, runner, repository,
    modelGateway, replyService, ...observedPorts, pageCommands });
  conversationService.subscribe(emit);
  const getIllustrationConfig = () => ({ ...state.config,
    selectedModelId: state.selectedModelId || state.config?.selectedModelId,
    selectedEffort: state.selectedEffort || state.config?.selectedEffort });
  const videoIllustration = createVideoIllustration({ repository, modelGateway, getConfig: getIllustrationConfig,
    captureFrame: diagnostics.wrap((input, options) => captureVideoStill(browser?.connect, input, options), {
      event: 'diagnostic', source: 'diagnostics', stage: 'capture',
      identify: input => ({ conversationId: input?.conversationId, turnId: input?.turnId, runId: input?.runId,
        tabId: input?.target?.tabId, documentId: input?.target?.documentId }),
      summarize: result => ({ status: result?.outcome === 'captured' ? 'success' : 'unavailable',
        blackFrame: result?.outcome === 'black-frame',
        frameCount: result?.outcome === 'captured' ? 1 : 0 }),
    }),
    makeId: ports.makeId, now: nowMs, recordDiagnostic, isCurrent: ref => state.conversation?.id === ref.conversationId });
  const cancelIllustrations = assistantId => videoIllustration.cancel(assistantId);
  const conversationAutoTitle = createConversationAutoTitle({
    modelGateway,
    getProfile: () => ports.profileFor?.(undefined, undefined, { allowDefaultModel: true }),
    getConversation: () => state.conversation,
    loadConversation,
    writeConversation,
    enqueueSave: conversationSaver?.enqueue ? operation => conversationSaver.enqueue(operation) : null,
    isManuallyRenamed,
    onTitleUpdated: onAutoTitleUpdated,
    enabled: () => !textOnly && Boolean(autoTitleEnabled()),
    makeId: ports.makeId,
    now: ports.now,
  });
  const conversations = Object.freeze({ ...conversationService,
    stopActiveReply() { const cancelled = cancelIllustrations(); return conversationService.stopActiveReply() || cancelled; },
  });
  runner.subscribe(event => { try { diagnostics.observe(event); } catch { /* UI remains independent of diagnostics. */ }
    const typed = { ...event, type: `run:${event.type}` };
    if (!textOnly) {
      try { videoIllustration.handle(typed); } catch { /* Optional decoration cannot affect the run. */ }
      if (!backgroundReply?.wasDelegated?.(event.runId)) {
        try { conversationAutoTitle.handleRunEvent(typed); } catch { /* Optional auto-title cannot affect the run. */ }
      }
    }
    emit(typed); });
  function syncAssistantSnapshot(target, snapshot) {
    if (!target || !snapshot) return;
    for (const field of ASSISTANT_SYNC_FIELDS) {
      if (!Object.hasOwn(snapshot, field)) continue;
      if (snapshot[field] === undefined) delete target[field];
      else target[field] = structuredClone(snapshot[field]);
    }
  }
  function reconcileBackgroundRun(conversation) {
    if (!backgroundReply || !conversation?.id || !Array.isArray(conversation.messages)) return null;
    const activeRun = backgroundReply.getActiveRun?.(conversation.id);
    if (activeRun && runner.active()?.ref?.runId !== activeRun.ref?.runId) {
      const assistant = conversation.messages.find(item => item.id === activeRun.ref.assistantId && item.role === 'assistant');
      const user = conversation.messages.find(item => item.id === activeRun.ref.userId && item.role === 'user')
        || (assistant ? conversation.messages.slice(0, conversation.messages.indexOf(assistant)).findLast(item => item.role === 'user') : null);
      if (assistant && user) {
        syncAssistantSnapshot(assistant, activeRun.assistant);
        assistant.status = 'streaming';
        if (activeRun.contextSummary) conversation.contextSummary = structuredClone(activeRun.contextSummary);
        void conversations.attachBackgroundRun({
          conversation,
          user,
          assistant,
          activeRun,
          observe: options => backgroundReply.observe({ ...options, activeRun }),
        });
        return { status: 'active', ref: activeRun.ref };
      }
    }
    const recentRun = backgroundReply.getRecentRun?.(conversation.id);
    if (recentRun?.ref?.assistantId && recentRun.assistant) {
      const assistant = conversation.messages.find(item => item.id === recentRun.ref.assistantId && item.role === 'assistant');
      if (assistant && (
        assistant.status === 'streaming'
        || assistant.status === 'stopped'
        || (assistant.runRevision || 0) < (recentRun.assistant.runRevision || 0)
        || assistant.terminalRunId !== recentRun.assistant.terminalRunId
      )) {
        syncAssistantSnapshot(assistant, recentRun.assistant);
        if (recentRun.contextSummary) conversation.contextSummary = structuredClone(recentRun.contextSummary);
        if (recentRun.title && !isManuallyRenamed(conversation.id) && conversation.titleSource !== 'manual') {
          conversation.title = recentRun.title;
        }
        if (recentRun.autoTitle) conversation.autoTitle = structuredClone(recentRun.autoTitle);
        return { status: 'settled', ref: recentRun.ref };
      }
    }
    return null;
  }
  return Object.freeze({ conversations, runner, repository, contextService, contextAssembler, modelGateway,
    cancelIllustrations, cancelSuggestions: chatService.cancelSuggestions, videoFrameRecovery: videoNotes.recovery,
    syncBackgroundRuns: () => (backgroundReply?.sync ? backgroundReply.sync() : Promise.resolve(null)),
    hasActiveBackgroundRun: conversationId => Boolean(backgroundReply?.hasActiveRun?.(conversationId)),
    reconcileBackgroundRun,
    onConversationLeave: conversation => conversationAutoTitle.onConversationLeave(conversation),
    cancelAutoTitle: id => conversationAutoTitle.cancel(id),
    reconcileIllustrations(conversation) {
      const changed = settleInterruptedIllustrations(conversation, assistantId => videoIllustration.active(conversation.id, assistantId));
      if (changed) conversationSaver.schedule(conversation);
      return changed;
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose({ preserveBackground = false } = {}) {
      const keepBackground = Boolean(preserveBackground && backgroundReply?.hasActiveRun?.());
      if (keepBackground) {
        runner.dispose({ detach: true });
        conversations.dispose({ preserveBackground: true });
        backgroundReply.detach?.();
      } else {
        backgroundReply?.dispose?.({ preserveBackground: false });
        conversations.dispose();
        runner.dispose();
      }
      videoNotes.dispose(); videoIllustration.dispose(); conversationAutoTitle.dispose(); diagnostics.dispose(); chatService.dispose(); contextService.dispose(); void contextAssembler.dispose(); listeners.clear();
    },
  });
}
