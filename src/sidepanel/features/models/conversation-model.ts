import type { Conversation, Message, ModelProfile } from '../../../types/domain.ts';

type ModelSelection = NonNullable<Conversation['modelSelection']>;
type LegacyQuestion = Pick<Message, 'pageCommand' | 'agentTask' | 'displayContent' | 'content' | 'attachments'>;

import { normalizeProviderConfig } from '../../../utils/profiles.ts';
import { directImageForMessage } from '../../../utils/image-generation-command.ts';

export function modelSelectionFor(model: ModelProfile | null | undefined, effort = model?.reasoningDefaultEffort): ModelSelection {
  const allowedEffort = model?.supportsReasoning && model.reasoningEfforts?.includes(effort!);
  return { version: 1, modelId: model?.id || '', effort: allowedEffort ? effort! : 'default' };
}

function isLegacyDirectImageQuestion(message: LegacyQuestion | null | undefined): boolean {
  if (!message || message.pageCommand || message.agentTask) return false;
  if (directImageForMessage(message)) return true;
  const text = String(message.displayContent ?? message.content ?? '').trim();
  return /^生图(?=$|\s|[:：])/.test(text);
}

function lastConversationModel(messages: Message[] | null | undefined): { modelId: string; effort?: string } | null {
  let model = null;
  let question: Message | null = null;
  for (const message of messages || []) {
    if (message?.role === 'user') question = message;
    if (message?.role !== 'assistant' || message.optimistic || isLegacyDirectImageQuestion(question)) continue;
    const modelId = message.modelId || message.model;
    if (typeof modelId === 'string' && modelId) model = { modelId, effort: message.reasoningEffort };
  }
  return model;
}

export function resolveConversationModel(config: Parameters<typeof normalizeProviderConfig>[0], conversation: Pick<Conversation, 'messages' | 'modelSelection'> | null | undefined, draftSelection?: ModelSelection | null): ModelSelection {
  const normalized = normalizeProviderConfig(config);
  const hasSelection = conversation ? Object.hasOwn(conversation, 'modelSelection') : Boolean(draftSelection);
  const saved = conversation?.modelSelection ?? draftSelection;
  const selection: { modelId: string; effort?: string } | null = hasSelection ? (saved?.version === 1 ? saved : { modelId: '' })
    : lastConversationModel(conversation?.messages);
  if (!selection && !conversation?.messages?.length) {
    return modelSelectionFor(normalized?.models.find(item => item.kind === 'chat'));
  }
  const modelId = selection ? selection.modelId : normalized?.selectedModelId;
  const model = normalized?.models.find(item => item.kind === 'chat' && item.id === modelId);
  const effort = selection?.effort ?? (selection ? model?.reasoningDefaultEffort : normalized?.selectedEffort);
  return modelSelectionFor(model, effort);
}
