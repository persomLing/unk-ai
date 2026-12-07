import type { VisualDecision } from '../types/slots.ts';
import type { PageContext } from '../types/domain.ts';

type VisualPage = {
  title?: unknown;
  figures?: unknown[];
  visualSignal?: PageContext['visualSignal'];
};

const VISUAL_CUES = /(?:图|图表|图片|照片|截图|画面|视觉|布局|颜色|配色|连线|流程|箭头|坐标|曲线|趋势|界面|排版|设计稿|canvas|svg|chart|graph|image|layout|screenshot)/i;
const PAGE_VISUAL_MENTION_CUES = /(?:截图|看图|看下图|图表|图片|界面|样式|长相|长什么样|视觉|颜色|排版)/i;
const TEXT_ONLY_CUES = /(?:总结|概括|提炼|归纳|主要内容|核心观点|关键结论|讲了什么|翻译|润色|改写|引用|文字|正文|段落|代码|表格中的数据)/i;
const PURE_TEXT_TRANSFORM_CUES = /^(?:请)?(?:帮我)?(?:把.*)?(?:翻译|润色|改写|纠错)/i;
const OUTPUT_CHART_REQUEST_RE = /(?:用|以|配|附|画|绘|生成|输出|制作)[^，。！？；\n]{0,12}(?:核心)?(?:图表|折线图|柱状图|条形图|环形图|饼图|散点图|气泡图|雷达图|热力图|桑基图|树图|仪表盘|流程图|时序图|架构图|思维导图|图谱|echarts|mermaid|chart|graph)|(?:图表|折线图|柱状图|条形图|散点图|环形图|饼图|雷达图|热力图|桑基图|树图|流程图|时序图)[^，。！？；\n]{0,6}(?:呈现|展示|对比|可视化)/gi;

type VisualFigure = { caption?: unknown; alt?: unknown; title?: unknown; type?: unknown };

function text(value: unknown, limit = 500): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

/**
 * Remove phrases asking the assistant to render charts/diagrams in its reply
 * so they are not misread as requests to screenshot the webpage.
 */
export function stripOutputChartRequests(question: unknown): string {
  return text(question, 4000).replace(OUTPUT_CHART_REQUEST_RE, ' ').replace(/\s+/g, ' ').trim();
}

export function mentionsPageVisual(question: unknown): boolean {
  const cleaned = stripOutputChartRequests(question);
  return Boolean(cleaned && PAGE_VISUAL_MENTION_CUES.test(cleaned));
}

export function hasAutoViewportVisualSignal(page: VisualPage | null | undefined): boolean {
  return Boolean(page?.visualSignal?.hasVisibleVideo || page?.visualSignal?.visualDominant);
}

export function shouldAutoCaptureViewport(question: unknown, page: VisualPage | null | undefined): boolean {
  const prompt = text(question, 4000);
  return Boolean(prompt && hasAutoViewportVisualSignal(page) && !PURE_TEXT_TRANSFORM_CUES.test(prompt));
}

/**
 * Cheap local preflight. The model remains the decision maker, but we avoid an
 * extra request on pages/questions that clearly have no visual dimension.
 */
export function needsVisualPreflight(question: unknown, page: VisualPage | null | undefined): boolean {
  const prompt = stripOutputChartRequests(question);
  if (!prompt) return false;
  if (VISUAL_CUES.test(prompt)) return true;
  if (hasAutoViewportVisualSignal(page) && !PURE_TEXT_TRANSFORM_CUES.test(prompt)) return true;
  if (TEXT_ONLY_CUES.test(prompt)) return false;
  // Figure metadata alone is not enough. Summaries and general reading tasks
  // rely on extracted text; screenshots are for explicit visual questions.
  return false;
}

export function buildVisualDecisionPrompt(question: unknown, page: VisualPage | null | undefined): string {
  const figures = (Array.isArray(page?.figures) ? page.figures as (VisualFigure | null)[] : [])
    .slice(0, 8)
    .map((figure, index) => {
      const label = text(figure?.caption || figure?.alt || figure?.title, 180) || '未命名图表';
      return `${index + 1}. [${text(figure?.type || 'image', 20)}] ${label}`;
    });
  return [
    '你要判断回答下一页网页问题时，是否需要查看网页截图。',
    '只能返回一个 JSON 对象，不要解释，不要 Markdown。',
    '格式：{"screenshot":true|false,"scope":"page"|"viewport","reason":"不超过20字"}',
    '若问题涉及网页本身的图片、图表、布局、颜色、流程、界面或视觉细节，通常需要截图；纯文字归纳、翻译、改写、代码问题，以及仅要求你在回答中用图表/表格呈现结果的情况，不需要网页截图。',
    `网页标题：${text(page?.title, 300)}`,
    `图片/图表索引：${figures.length ? `\n${figures.join('\n')}` : '无'}`,
    `用户问题：${text(question, 4000)}`,
  ].join('\n');
}

export function parseVisualDecision<T extends VisualDecision | null = null>(value: unknown, fallback: T = null as T): VisualDecision | T {
  const source = String(value || '').trim();
  if (!source) return fallback;
  const candidate = source.match(/\{[\s\S]*\}/)?.[0];
  if (!candidate) return fallback;
  try {
    const parsed: { screenshot?: unknown; scope?: unknown; reason?: unknown } | null = JSON.parse(candidate);
    if (typeof parsed?.screenshot !== 'boolean') return fallback;
    if (!parsed.screenshot) return { screenshot: false, scope: 'none', reason: text(parsed.reason, 80) };
    return {
      screenshot: true,
      scope: parsed.scope === 'viewport' ? 'viewport' : 'page',
      reason: text(parsed.reason, 80),
    };
  } catch {
    return fallback;
  }
}

export function localVisualDecision(question: unknown, page: VisualPage | null | undefined): VisualDecision {
  const prompt = stripOutputChartRequests(question);
  if (VISUAL_CUES.test(prompt)) {
    if (/(?:当前|可见|这个画面|这一屏|屏幕|视口)/.test(prompt)) {
      return { screenshot: true, scope: 'viewport', reason: '问题涉及当前画面' };
    }
    return { screenshot: true, scope: 'page', reason: '问题涉及页面视觉内容' };
  }
  if (hasAutoViewportVisualSignal(page) && !PURE_TEXT_TRANSFORM_CUES.test(prompt)) {
    return {
      screenshot: true,
      scope: 'viewport',
      reason: page?.visualSignal?.hasVisibleVideo ? '当前页包含可见视频画面' : '当前页以视觉画面为主',
      direct: true,
    };
  }
  return { screenshot: false, scope: 'none', reason: '纯文字问题' };
}
