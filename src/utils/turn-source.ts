import type { Conversation, Message, PageContext, PageSource } from '../types/domain.ts';

/** Small, persistent provenance records; page bodies are never copied per turn. */
export function pageSourceFor(page: Partial<Pick<PageContext, 'url' | 'title' | 'capturedAt' | 'tabId' | 'documentId' | 'readingAssessment' | 'networkReading'>> | null | undefined): PageSource | null {
  if (!page?.url) return null;
  return {
    url: String(page.url),
    title: String(page.title || '').slice(0, 300),
    capturedAt: String(page.capturedAt || ''),
    ...(Number.isInteger(page.tabId) ? { tabId: page.tabId } : {}),
    ...(page.documentId ? { documentId: page.documentId } : {}),
    ...(page.readingAssessment ? { reading: {
      mode: page.readingAssessment.mode, status: page.readingAssessment.status,
      supplemented: page.readingAssessment.addedEvidence === true,
      rechecked: page.readingAssessment.rechecked === true,
      note: String(page.readingAssessment.note || '').slice(0, 900),
      ...(page.networkReading ? { networkStatus: page.networkReading.status,
        networkCount: Math.min(6, page.networkReading.records?.length || 0),
        networkNote: String(page.networkReading.note || '').slice(0, 300) } : {}),
    } } : {}),
  };
}

export function messageSource(message: Pick<Message, 'pageSource' | 'sources'> | null | undefined): PageSource | null {
  return message?.pageSource || message?.sources?.find((source) => source?.url) || null;
}

const LEAKED_SOURCE_NOTE_RE = /(?:\r?\n)*\[(?:此消息引用的页面|这条历史回答的来源|本条引用的页面来源|本条回答引用的页面来源|页面来源)[：:]\s*\{"title":[^\r\n]*"url":"https?:\/\/[^\r\n]*\}\]\s*$/;

function escapeXmlAttr(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function sourceNote(source: PageSource | null | undefined, _label = '此消息引用的页面'): string {
  if (!source?.url) return '';
  const title = escapeXmlAttr(String(source.title || '').slice(0, 300));
  const url = escapeXmlAttr(String(source.url).slice(0, 2000));
  const capturedAt = source.capturedAt ? escapeXmlAttr(String(source.capturedAt).slice(0, 64)) : '';
  const attrs = [
    ...(title ? [`title="${title}"`] : []),
    `url="${url}"`,
    ...(capturedAt ? [`captured_at="${capturedAt}"`] : []),
  ];
  return `\n\n<page_source_meta ${attrs.join(' ')} />`;
}

export function stripLeakedSourceNote(text: unknown): string {
  let result = String(text ?? '');
  while (LEAKED_SOURCE_NOTE_RE.test(result)) {
    result = result.replace(LEAKED_SOURCE_NOTE_RE, '');
  }
  return result;
}

/** Match messages by stable IDs after storage cloning, never by object identity. */
export function finalizePendingTurn(conversation: Pick<Conversation, 'messages'> | null | undefined, userId: string, assistantId: string, userFields: Partial<Message> = {}): { user: Message; assistant: Message } | null {
  const user = conversation?.messages?.find((message) => message.id === userId && message.role === 'user');
  const assistant = conversation?.messages?.find((message) => message.id === assistantId && message.role === 'assistant');
  if (!user || !assistant) return null;
  Object.assign(user, userFields);
  delete user.optimistic;
  delete assistant.optimistic;
  assistant.status = 'streaming';
  return { user, assistant };
}

export function sourceMatchesPage(source: PageSource | null | undefined, page: Pick<PageContext, 'url' | 'capturedAt' | 'documentId'> | null | undefined): boolean {
  return Boolean(page && !source?.unavailable && (!source?.url || (source.url === page.url
    && (!source.capturedAt || source.capturedAt === page.capturedAt)
    && (!source.documentId || source.documentId === page.documentId))));
}
