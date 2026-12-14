import type { Message, PageSource } from '../../../types/domain.ts';

type Prompt = { displayContent?: unknown; content?: unknown };
type RetrySource = Partial<PageSource> & { docId?: string };
type RetryContext = {
  pageContextEnabled?: boolean; pageSource?: RetrySource | null; page?: RetrySource | null;
  selection?: unknown; attachments?: readonly unknown[]; agentTask?: boolean; researchEnabled?: boolean;
  readingPolicy?: unknown; readingOptions?: unknown;
};
type RetryMessage = Pick<Message, 'id' | 'role' | 'status' | 'agent' | 'turnId' | 'runId' | 'displayContent' | 'content'> & RetryContext;

function promptFor(message: Prompt | null | undefined): string {
  return String(message?.displayContent ?? message?.content ?? '').replace(/\s+/g, ' ').trim();
}

export function samePrompt(left: unknown, right: unknown): boolean {
  const normalizedLeft = promptFor({ content: left });
  return Boolean(normalizedLeft && normalizedLeft === promptFor({ content: right }));
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) return left.length === (right as unknown[]).length && left.every((value, index) => sameValue(value, (right as unknown[])[index]));
  const leftKeys = Object.keys(left).filter((key) => (left as Record<string, unknown>)[key] !== undefined).sort();
  const rightKeys = Object.keys(right).filter((key) => (right as Record<string, unknown>)[key] !== undefined).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index] && sameValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

function sourceContext(value: RetryContext | null | undefined) {
  const source = value?.pageSource ?? value?.page;
  if (!source) return null;
  return {
    url: String(source.url || '').trim(),
    capturedAt: String(source.capturedAt || ''),
    documentId: String(source.documentId || source.docId || ''),
    tabId: Number.isInteger(source.tabId) ? source.tabId : null,
    unavailable: source.unavailable === true,
  };
}

/** Equal wording is a retry only when its page snapshot and user inputs agree. */
export function sameTurnContext(left: RetryContext | null | undefined, right: RetryContext | null | undefined): boolean {
  const enabled = (value: RetryContext | null | undefined) => typeof value?.pageContextEnabled === 'boolean' ? value.pageContextEnabled : null;
  return enabled(left) === enabled(right)
    && sameValue(sourceContext(left), sourceContext(right))
    && sameValue(left?.selection || null, right?.selection || null)
    && sameValue(left?.attachments || [], right?.attachments || [])
    && Boolean(left?.agentTask) === Boolean(right?.agentTask)
    && Boolean(left?.researchEnabled) === Boolean(right?.researchEnabled)
    && sameValue(left?.readingPolicy || null, right?.readingPolicy || null)
    && (!enabled(left) || sameValue(left?.readingOptions || null, right?.readingOptions || null));
}

function mismatchedPair(question: RetryMessage, answer: RetryMessage): boolean {
  return Boolean(question.turnId && answer.turnId && question.turnId !== answer.turnId);
}

// Only the old, unnumbered retry format duplicated a question. A partial
// record or a modern turn is never evidence of such a duplicate.
function legacyRetryPair(question: RetryMessage | undefined, answer: RetryMessage | undefined): boolean {
  return question?.role === 'user' && answer?.role === 'assistant'
    && !question.agentTask && !answer.agent
    && !question.turnId && !answer.turnId && !question.runId && !answer.runId;
}

/** Without current context, only legacy context-free turns may auto-retry. */
export function stoppedReplyForPrompt<T extends RetryMessage>(messages: T[] | null | undefined, prompt: unknown, currentContext: RetryContext = {}): T | null {
  if (!Array.isArray(messages) || messages.length < 2) return null;
  const question = messages.at(-2);
  const answer = messages.at(-1);
  if (question?.role !== 'user' || answer?.role !== 'assistant' || !['stopped', 'error'].includes(answer.status!)) return null;
  return !question.agentTask && !answer.agent && !mismatchedPair(question, answer)
    && samePrompt(prompt, question.displayContent || question.content || '')
    && sameTurnContext(question, currentContext) ? answer : null;
}

export function normalizeDuplicateRetryTurns<T extends RetryMessage>(messages: T[] | null | undefined): T[] {
  if (!Array.isArray(messages)) return [];
  const output = [...messages];
  for (let index = 1; index < output.length - 1; index += 1) {
    const stoppedAnswer = output[index];
    const repeatedQuestion = output[index + 1];
    if (
      stoppedAnswer?.role === 'assistant'
      && ['stopped', 'error'].includes(stoppedAnswer.status!)
      && legacyRetryPair(output[index - 1], stoppedAnswer)
      && legacyRetryPair(repeatedQuestion, output[index + 2])
      && samePrompt(promptFor(output[index - 1]), promptFor(repeatedQuestion))
      && sameTurnContext(output[index - 1], repeatedQuestion)
    ) {
      output.splice(index, 2);
      index -= 1;
    }
  }
  return output;
}

export function messagesForRetry<T extends RetryMessage>(messages: T[] | null | undefined, assistantId: string | undefined, replacement: T | null | undefined): T[] | null {
  if (!Array.isArray(messages) || !replacement) return null;
  const assistantIndex = messages.findIndex((message) => message?.id === assistantId && message.role === 'assistant');
  if (assistantIndex < 0) return null;
  if (messages[assistantIndex]?.agent) return null;
  let userIndex = -1;
  for (let index = assistantIndex - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'user') { userIndex = index; break; }
  }
  if (userIndex < 0) return null;
  const currentQuestion = messages[userIndex]!;
  const currentAnswer = messages[assistantIndex]!;
  if (currentQuestion.agentTask || mismatchedPair(currentQuestion, currentAnswer)) return null;
  const currentPrompt = promptFor(currentQuestion);
  while (userIndex >= 2 && legacyRetryPair(currentQuestion, currentAnswer)) {
    const previousUser = messages[userIndex - 2];
    const previousAnswer = messages[userIndex - 1];
    if (previousUser?.role !== 'user' || previousAnswer?.role !== 'assistant'
      || !['stopped', 'error'].includes(previousAnswer.status!)
      || !samePrompt(promptFor(previousUser), currentPrompt)
      || !legacyRetryPair(previousUser, previousAnswer)
      || !sameTurnContext(previousUser, currentQuestion)) break;
    userIndex -= 2;
  }
  return [...messages.slice(0, userIndex + 1), replacement];
}
