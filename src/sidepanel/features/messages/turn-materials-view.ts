import type { Conversation, Message, PageContext } from '../../../types/domain.ts';
import type { Material } from './turn-materials.ts';
import type { CitationNavigation } from './reading-position.ts';

import { icon } from '../../icons.ts';
import { articleTextSnapshot, isArticleDecoration } from './article-text.ts';
import { normalizeArticleSelection } from './article-selection.ts';
import { extraTurnMaterials, replyPage, turnMaterials, uniquePassage } from './turn-materials.ts';

type Citation = { button: HTMLButtonElement; row: Material; excerpt: string; label: string; exact?: string };
type Review = {
  body: HTMLElement;
  sourceBar: HTMLElement | null;
  question?: Message;
  reply: Message;
  content: string;
  page: PageContext | null;
  rows: Material[];
  citations: Citation[];
  opener: HTMLButtonElement | null;
  injected: HTMLElement[];
  countNode: HTMLElement | null;
  baseCountText: string;
};

const reviews = new WeakMap<HTMLElement, Review>();

function action(doc: Document, label: string, onClick: () => void) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

function decorate(body: HTMLElement, rows: Material[], page: PageContext | null) {
  const doc = body.ownerDocument;
  const found = new Map<HTMLButtonElement, Citation>();
  const source = rows[0];
  if (page && source) {
    for (const button of body.querySelectorAll<HTMLButtonElement>('button[data-page-citation]')) {
      const { anchorId, anchorSnippet, pdfPage } = button.dataset;
      if (anchorId && anchorSnippet) {
        found.set(button, { button, row: source, excerpt: anchorSnippet, label: '原文 §' + anchorId.slice(1) + ' · 段落节选' });
      } else if (pdfPage) {
        found.set(button, { button, row: source, excerpt: '', label: 'PDF 第 ' + pdfPage + ' 页' });
      }
    }
  }
  if (rows.some(row => row.text)) {
    const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const candidates: { node: Text; end: number; exact: string }[] = [];
    let node: Node | null;
    let visited = 0;
    while (candidates.length < 32 && ++visited <= 12000 && (node = walker.nextNode())) {
      const text = node.nodeValue || '';
      if (!/[“「"]/.test(text) || isArticleDecoration(node) || node.parentElement?.closest('pre,code,a,button,svg,math,.katex')) continue;
      const block = node.parentElement?.closest('p,li,blockquote,td');
      if (!block || block.querySelector('[data-page-citation]')) continue;
      for (const match of text.matchAll(/“([^”\n]{12,240})”|「([^」\n]{12,240})」|"([^"\n]{12,240})"/g)) {
        candidates.push({ node: node as Text, end: match.index + match[0].length, exact: match[0].slice(1,-1) });
        if (candidates.length === 32) break;
      }
    }
    for (const { node, end, exact } of candidates.reverse()) {
      const hit = uniquePassage(rows, exact);
      if (!hit) continue;
      const button = doc.createElement('button');
      button.type = 'button';
      button.dataset.exactQuotation = 'true';
      button.dataset.pageCitationDecoration = 'true';
      node.splitText(end).before(button);
      found.set(button, { button, ...hit, exact, label: '逐字匹配' });
    }
  }
  const citations: Citation[] = [];
  for (const button of body.querySelectorAll<HTMLButtonElement>('button[data-page-citation-decoration]')) {
    const citation = found.get(button);
    if (!citation) continue;
    citations.push(citation);
    button.dataset.action = 'review-citation';
    button.classList.add('citation-number');
    button.textContent = String(citations.length);
    button.title = '核对引用 ' + citations.length + ' · ' + citation.label;
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-haspopup', 'dialog');
  }
  return citations;
}

function materialIcon(label: string): string {
  if (label === '本轮页面' || label === '网页') return icon('globe');
  if (label === '图片' || label === '视觉资料') return icon('image');
  return icon('file');
}

function popoverMaterialItem(doc: Document, row: Material, index: number): HTMLButtonElement {
  const item = doc.createElement('button');
  item.type = 'button';
  item.className = 'source-popover-item sources-popover-material';
  item.dataset.action = 'turn-materials';
  item.dataset.materialIndex = String(index);
  item.setAttribute('aria-haspopup', 'dialog');

  const glyph = doc.createElement('span');
  glyph.className = 'source-popover-icon';
  glyph.setAttribute('aria-hidden', 'true');
  glyph.innerHTML = materialIcon(row.label);

  const meta = doc.createElement('div');
  meta.className = 'source-popover-meta';
  const title = doc.createElement('strong');
  title.className = 'source-popover-title';
  title.textContent = row.title;
  const detail = doc.createElement('small');
  detail.className = 'source-popover-domain';
  detail.textContent = row.label + ' · ' + row.detail;
  meta.append(title, detail);

  item.append(glyph, meta);
  return item;
}

function closeSourcePopover(trigger: HTMLElement) {
  const wrap = trigger.closest('.message-sources');
  if (!wrap) return;
  const popover = wrap.querySelector<HTMLElement>('.sources-popover');
  const toggle = wrap.querySelector('[data-action="toggle-sources"]');
  if (popover) popover.hidden = true;
  toggle?.setAttribute('aria-expanded', 'false');
  wrap.classList.remove('is-open');
}

/** Post-paint decoration for a finished answer only. Never touches the raw Markdown, export, or model history. */
export function syncTurnMaterials(article: HTMLElement, question: Message | undefined, reply: Message, context?: PageContext | null) {
  const body = article.querySelector<HTMLElement>(':scope > [data-message-content]');
  const sourceBar = article.querySelector<HTMLElement>(':scope > .message-sources');
  const previous = reviews.get(article);
  const page = replyPage(question, reply, context);
  if (previous && previous.body === body && previous.sourceBar === sourceBar
    && previous.question === question && previous.reply === reply
    && previous.page === page && previous.content === reply.content
    && previous.injected.every(node => node.isConnected)
    && (!previous.opener || previous.opener.isConnected)
    && previous.citations.every(item => body?.contains(item.button) && item.button.dataset.action === 'review-citation')) return;
  if (previous) {
    if (previous.countNode && previous.countNode.isConnected) {
      previous.countNode.textContent = previous.baseCountText;
    }
    for (const node of previous.injected) node.remove();
    for (const item of previous.citations) if (item.button.dataset.exactQuotation) item.button.remove();
    reviews.delete(article);
  }
  if (!body) return;
  const rows = turnMaterials(question, reply, page);
  if (!rows.length) return;
  const citations = decorate(body, rows, page);
  const doc = article.ownerDocument;
  const injected: HTMLElement[] = [];
  let opener: HTMLButtonElement | null = null;
  let countNode: HTMLElement | null = null;
  let baseCountText = '';

  if (sourceBar) {
    const extras = extraTurnMaterials(question, reply, page, rows);
    const popover = sourceBar.querySelector<HTMLElement>('.sources-popover');
    const list = sourceBar.querySelector<HTMLElement>('.sources-popover-list');
    countNode = sourceBar.querySelector<HTMLElement>('.sources-pill .sources-count');
    baseCountText = countNode?.textContent || '';
    if (countNode && extras.length) {
      countNode.textContent = baseCountText ? `${baseCountText} · ${extras.length} 项材料` : `本次材料 ${rows.length}`;
    }
    if (list && extras.length) {
      const divider = doc.createElement('div');
      divider.className = 'sources-popover-divider';
      divider.setAttribute('role', 'separator');
      list.append(divider);
      injected.push(divider);
      for (const row of extras) {
        const entry = popoverMaterialItem(doc, row, rows.indexOf(row));
        list.append(entry);
        injected.push(entry);
      }
    }
    const hasReadableText = rows.some(row => Boolean(row.text));
    if ((popover || list) && (extras.length || citations.length || hasReadableText)) {
      const reviewButton = doc.createElement('button');
      reviewButton.type = 'button';
      reviewButton.className = 'sources-popover-review';
      reviewButton.dataset.action = 'turn-materials';
      reviewButton.setAttribute('aria-haspopup', 'dialog');
      reviewButton.innerHTML = icon('file') + '<span>'
        + (citations.length ? `核对全部材料与 ${citations.length} 处引用` : `查看全部 ${rows.length} 项材料`)
        + '</span>';
      (popover || list)!.append(reviewButton);
      injected.push(reviewButton);
      opener = reviewButton;
    }
  } else {
    opener = doc.createElement('button');
    opener.type = 'button';
    opener.className = 'turn-materials-open';
    opener.dataset.action = 'turn-materials';
    opener.innerHTML = icon('file') + '<span>本次材料</span><b>' + rows.length + '</b>';
    opener.setAttribute('aria-haspopup', 'dialog');
    const actions = article.querySelector(':scope > .message-actions');
    if (actions) {
      actions.append(opener);
      injected.push(opener);
    }
  }
  reviews.set(article, {
    body, sourceBar, page, reply, question, content: reply.content, rows, citations,
    opener, injected, countNode, baseCountText,
  });
}

function materialCard(doc: Document, row: Material, excerpt?: string, exact?: string) {
  const card = doc.createElement('section');
  card.className = 'material-card';
  const caption = doc.createElement('small');
  caption.textContent = row.label + ' · ' + row.detail;
  const heading = doc.createElement(row.url ? 'a' : 'strong');
  if (row.url) {
    heading.setAttribute('href', row.url);
    heading.setAttribute('target', '_blank');
    heading.setAttribute('rel', 'noopener noreferrer');
    heading.title = row.url;
  }
  heading.textContent = row.title;
  card.append(caption, heading);
  const time = row.capturedAt && Date.parse(row.capturedAt);
  const info = [row.url && new URL(row.url).host, time && Number.isFinite(time) && new Date(time).toLocaleString('zh-CN')].filter(Boolean);
  if (info.length) {
    const meta = doc.createElement('small');
    meta.textContent = info.join(' · ');
    card.append(meta);
  }
  if (excerpt) {
    const quote = doc.createElement('blockquote');
    const index = exact ? excerpt.indexOf(exact) : -1;
    if (exact && index >= 0) {
      const mark = doc.createElement('mark');
      mark.textContent = exact;
      quote.append(excerpt.slice(0, index), mark, excerpt.slice(index + exact.length));
    } else quote.textContent = excerpt.length > 480 ? excerpt.slice(0, 480) + '…' : excerpt;
    card.append(quote);
  }
  return card;
}

function quotedReply(review: Review, citation: Citation, owner: Conversation) {
  const { button, row, excerpt, exact, label } = citation;
  // Match the clicked occurrence even when the answer repeats the passage.
  // Use the same decoration-free offsets as manually selected annotations.
  const snapshot = articleTextSnapshot(review.body);
  if (!snapshot) return null;
  let start: number, end: number;
  if (exact) {
    // decorate() inserts the button immediately after the closing quote.
    const preceding = snapshot.nodes.find(entry => entry.node === button.previousSibling);
    if (!preceding) return null;
    end = preceding.end - 1;
    start = end - exact.length;
    if (start < preceding.start || snapshot.text.slice(start, end) !== exact) return null;
  } else {
    const paragraph = button.closest('p,li,td,blockquote,h1,h2,h3,h4,h5,h6');
    if (!paragraph) return null;
    const first = snapshot.nodes.find(entry => paragraph.contains(entry.node));
    const last = snapshot.nodes.findLast(entry => paragraph.contains(entry.node));
    if (!first || !last) return null;
    const raw = snapshot.text.slice(first.start, last.end);
    start = first.start + raw.length - raw.trimStart().length;
    end = first.start + raw.trimEnd().length;
  }
  const text = snapshot.text.slice(start, end);
  if (!text) return null;
  const question = review.question;
  return normalizeArticleSelection({
    source: 'conversation', conversationId: owner.id, messageId: review.reply.id, role: 'assistant',
    text, anchor: { start, end }, title: owner.title, heading: row.title, selectedAt: new Date().toISOString(),
    question: question?.displayContent ?? question?.content,
    context: [label, row.url, excerpt].filter(Boolean).join('\n'),
  });
}

export function openTurnMaterials(article: HTMLElement, trigger: HTMLButtonElement, ports: {
  owner(): Conversation | null | undefined;
  quote(value: NonNullable<ReturnType<typeof normalizeArticleSelection>>): boolean;
  locate(button: HTMLButtonElement): void;
  open(title: string, content: HTMLElement, pager?: CitationNavigation): void;
  close(): void;
  focusInput(): void;
  notice(message: string): void;
}) {
  const review = reviews.get(article);
  if (!review) return;
  const owner = ports.owner();
  const doc = article.ownerDocument;
  const { rows, citations } = review;
  const valid = () => {
    const index = owner?.messages.indexOf(review.reply) ?? -1;
    if (owner && owner === ports.owner() && index >= 0 && reviews.get(article) === review && article.isConnected
      && owner.messages[index - 1] === review.question && review.content === review.reply.content
      && review.page === replyPage(review.question, review.reply, owner.pageContext)) return true;
    ports.close();
    ports.notice('本轮资料已变化，请重新打开核对。');
    return false;
  };
  function showCitation(item: Citation) {
    if (!valid() || !owner || !review || !review.body.contains(item.button)) return;
    const card = materialCard(doc, item.row, item.excerpt, item.exact);
    const label = doc.createElement('div');
    label.className = 'citation-kind';
    label.textContent = item.label;
    card.prepend(label);
    const footer = doc.createElement('div');
    footer.className = 'material-actions';
    const selection = quotedReply(review, item, owner);
    if (selection) {
      const feedback = doc.createElement('small');
      feedback.setAttribute('role', 'alert');
      const quote = action(doc, '引用到下一问', () => {
        if (!valid()) return;
        try {
          if (ports.quote(selection)) {
            ports.close();
            ports.focusInput();
          }
          else feedback.textContent = '请先停止页面操作，再添加引用。';
        } catch (error) { feedback.textContent = (error as Error).message; }
      });
      quote.className = 'material-quote';
      footer.append(quote);
      card.append(feedback);
    }
    if (item.button.dataset.pageCitation) footer.append(action(doc, '定位原文', () => {
      if (!valid()) return;
      ports.close();
      ports.locate(item.button);
    }));
    footer.append(action(doc, '本次材料', () => showMaterials(item)));
    card.append(footer);
    const index = citations.indexOf(item);
    ports.open('核对引用 ' + (index + 1), card, citations.length > 1 ? {
      index, total: citations.length,
      select(position) {
        const target = citations[position];
        if (target) showCitation(target);
      },
    } : undefined);
  }
  function showMaterials(current?: Citation, focusIndex?: number) {
    if (!valid()) return;
    const list = doc.createElement('div');
    list.className = 'material-list';
    let focusedCard: HTMLElement | null = null;
    rows.forEach((row, rowIndex) => {
      const card = materialCard(doc, row, row.excerpt);
      if (rowIndex === focusIndex) {
        card.classList.add('is-focused');
        card.setAttribute('tabindex', '-1');
        focusedCard = card;
      }
      const links = doc.createElement('div');
      links.className = 'material-actions';
      citations.forEach((item, index) => {
        if (item.row !== row) return;
        const link = action(doc, '引用 ' + (index + 1), () => showCitation(item));
        if (item === current) link.setAttribute('aria-current', 'true');
        links.append(link);
      });
      if (links.childElementCount) card.append(links);
      list.append(card);
    });
    ports.open('本次材料 · ' + rows.length, list);
    const activeLink = list.querySelector<HTMLButtonElement>('[aria-current]');
    if (activeLink) {
      activeLink.focus();
    } else if (focusedCard) {
      (focusedCard as HTMLElement).scrollIntoView?.({ block: 'nearest' });
      (focusedCard as HTMLElement).focus?.({ preventScroll: true });
    }
  }
  const item = citations.find(entry => entry.button === trigger);
  if (item) showCitation(item);
  else if (trigger === review.opener || (trigger.dataset.action === 'turn-materials' && review.injected.includes(trigger))) {
    closeSourcePopover(trigger);
    const rawIndex = trigger.dataset.materialIndex;
    const focusIndex = rawIndex !== undefined && /^\d+$/.test(rawIndex) ? Number(rawIndex) : undefined;
    showMaterials(undefined, focusIndex);
  }
}
