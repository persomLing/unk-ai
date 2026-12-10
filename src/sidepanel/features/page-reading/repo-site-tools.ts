import type { PageContext, PageTarget } from '../../../types/domain.ts';
import type { ReadOnlyToolDefinition, ToolExecutionContext, ToolExecutionOutcome } from '../../../types/tools.ts';

import { isPublicRepositoryPath, isPublicRepositoryTextPath } from '../../../utils/github-repo.ts';
import { assertPageTarget, requireBoundPageTarget } from '../../../utils/page-target.ts';
import { createRepositoryExplorer, normalizeRepositoryLineRange, normalizeRepositoryPath, parseRepositoryUrl,
  REPOSITORY_FILE_LINES, REPOSITORY_PATH_LIMIT, RepositoryReaderError } from '../../../utils/repository-reader.ts';
import { readSiteDocument, siteDocumentCandidate } from '../../../utils/site-research.ts';

type SiteCandidate = NonNullable<ReturnType<typeof siteDocumentCandidate>>;
type Directory = { baseUrl?: string; directoryMatches?: readonly { url: string; title?: string; kind?: string; fetchUrl?: string }[] };
type ToolOptions = { page: PageContext & { siteResearch?: Directory }; target: PageTarget; fetchImpl?: typeof fetch };
type ToolSet = { tools: ReadOnlyToolDefinition[]; instructions: string; referenceData?: string };
const READ_ONLY = { access: 'read-only', cancellation: 'abort-signal', retrySafe: true } as const;
const MAX_LINKS = 12;

function argsFor(value: unknown, allowed: readonly string[]): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => allowed.includes(key))
    ? value as Record<string, unknown> : undefined;
}

function foundDocuments(page: ToolOptions['page']): SiteCandidate[] {
  const research = page.structure?.research as Directory | null | undefined;
  const directory = page.siteResearch;
  const matches = [research?.baseUrl === page.url ? research.directoryMatches : undefined,
    !directory?.baseUrl || directory.baseUrl === page.url ? directory?.directoryMatches : undefined];
  const candidates = new Map<string, SiteCandidate>();
  const add = (link: Parameters<typeof siteDocumentCandidate>[0]) => {
    if (candidates.size >= MAX_LINKS) return;
    const matched = siteDocumentCandidate(link, page.url);
    if (matched && !candidates.has(matched.fetchUrl)) candidates.set(matched.fetchUrl, matched);
  };
  for (const group of matches) {
    if (!Array.isArray(group)) continue;
    for (const entry of group.slice(0, MAX_LINKS)) if (entry?.kind !== 'section' && entry?.kind !== 'current' && entry?.url) add(entry);
  }
  if (Array.isArray(page.links)) for (const link of page.links.slice(0, 160)) if (link?.href) add(link);
  return [...candidates.values()];
}

function assertBound(target: PageTarget, context: ToolExecutionContext): void {
  context.signal.throwIfAborted();
  assertPageTarget(target, context.pageTarget);
}

function readFailure(error: unknown, context: ToolExecutionContext, scope: 'REPO' | 'SITE'): ToolExecutionOutcome {
  context.signal.throwIfAborted();
  const failure = error as { name?: string; status?: number; code?: string } | null;
  if (['AbortError', 'TimeoutError', 'NotAllowedError', 'SecurityError'].includes(failure?.name ?? '')) throw error;
  if (failure?.status === 401 || failure?.status === 403 || failure?.code === 'private-repository' || failure?.code === 'RESEARCH_LOGIN_REQUIRED') {
    throw Object.assign(new Error(scope === 'REPO' ? '代码托管服务未授权读取该仓库内容。' : '站点未授权读取该篇资料。'),
      { code: `${scope}_ACCESS_DENIED` });
  }
  const detail = failure?.status === 404 ? 'NOT_FOUND'
    : failure?.code === 'too-large' || failure?.code === 'RESEARCH_TOO_LARGE' ? 'TOO_LARGE'
      : failure?.code === 'binary' ? 'BINARY' : failure?.code === 'line-out-of-range' ? 'LINE_OUT_OF_RANGE' : 'READ_FAILED';
  return { ok: false, payload: {}, errorCode: `${scope}_${detail}` };
}

export function buildRepoAndSiteTools({ page, target: inputTarget, fetchImpl }: ToolOptions): ToolSet {
  const empty: ToolSet = { tools: [], instructions: '' };
  if (page.structure?.pdf || page.readingPolicy?.scope === 'none' || page.readingPolicy?.reason === 'explicit-local') return empty;
  const target = Object.freeze(requireBoundPageTarget(inputTarget));
  if (target.tabId < 0) return empty;
  assertPageTarget(target, page);
  const repository = parseRepositoryUrl(target.url);
  if (repository) {
    let explorer;
    try { explorer = createRepositoryExplorer(target.url, fetchImpl); }
    catch (error) {
      if (error instanceof RepositoryReaderError && error.code === 'invalid-branch') return empty;
      throw error;
    }
    const repoPolicy = { ...READ_ONLY, scope: 'repository', timeoutMs: 12000 } as const;
    const pathSchema = { type: 'string', maxLength: REPOSITORY_PATH_LIMIT, description: '仓库根目录下的相对路径。' };
    const lineSchema = { type: 'integer', minimum: 1 };
    const tree: ReadOnlyToolDefinition<{ path: string; depth: number }> = { ...repoPolicy, name: 'list_repo_tree',
      description: '查看当前仓库的目录和文件名。path 省略时从根目录开始，depth 默认为 2。先查浅层目录定位，再进入相关子目录，不要一次展开整个仓库。', maxResultBytes: 12288,
      parameters: { type: 'object', properties: { path: pathSchema, depth: { type: 'integer', minimum: 1, maximum: 3, default: 2 } },
        required: [], additionalProperties: false },
      validateArgs(input) {
        const args = argsFor(input, ['path', 'depth']);
        if (!args) return;
        const path = normalizeRepositoryPath(args.path, true);
        const depth = args.depth === undefined ? 2 : args.depth;
        return path !== null && isPublicRepositoryPath(path) && typeof depth === 'number' && Number.isInteger(depth) && depth >= 1 && depth <= 3
          ? { path, depth } : undefined;
      },
      canonicalKey: ({ path, depth }) => JSON.stringify([path, depth]),
      async execute(args, context) {
        assertBound(target, context);
        try {
          const { branch, entries, truncated } = await explorer.listTree({ ...args, signal: context.signal });
          context.signal.throwIfAborted();
          return { ok: true, payload: { branch, ...args, entries }, truncated };
        } catch (error) { return readFailure(error, context, 'REPO'); }
      },
    };
    const file: ReadOnlyToolDefinition<{ path: string; startLine: number; endLine: number }> = { ...repoPolicy, name: 'read_repo_file',
      description: `读取当前仓库中的单个 UTF-8 源码文件。行号从 1 开始，每次最多 ${REPOSITORY_FILE_LINES} 行。`
        + '先借助目录、README 或调用关系定位，再按行号读取关键片段，不要逐段通读大文件。', maxResultBytes: 16384,
      parameters: { type: 'object', properties: { path: { ...pathSchema, minLength: 1 }, startLine: lineSchema, endLine: lineSchema },
        required: ['path'], additionalProperties: false },
      validateArgs(input) {
        const args = argsFor(input, ['path', 'startLine', 'endLine']);
        if (!args) return;
        const path = normalizeRepositoryPath(args.path);
        const range = normalizeRepositoryLineRange(args.startLine, args.endLine);
        return path && range && isPublicRepositoryTextPath(path) ? { path, ...range } : undefined;
      },
      canonicalKey: ({ path, startLine, endLine }) => JSON.stringify([path, startLine, endLine]),
      async execute(args, context) {
        assertBound(target, context);
        try {
          const { truncated, ...payload } = await explorer.readFile({ ...args, signal: context.signal });
          context.signal.throwIfAborted();
          return { ok: true, payload, truncated, sources: [{ title: `${repository.owner}/${repository.repo}:${payload.path}`, url: payload.url }] };
        } catch (error) { return readFailure(error, context, 'REPO'); }
      },
    };
    return { tools: [tree, file], instructions: `本轮仓库 ${repository.owner}/${repository.repo}，分支 ${repository.branch ? JSON.stringify(repository.branch) : '由托管服务确认的默认分支'}。`
      + '目录条目只表示路径可见，需核对实现时读取相应源码。以工具实际返回的范围为依据，注意截断标记。' };
  }

  const documents = foundDocuments(page);
  if (!documents.length) return empty;
  const site: ReadOnlyToolDefinition<number> = { ...READ_ONLY, name: 'read_same_site_link', scope: 'site',
    description: '按照本轮关联页目录的编号读取一篇同站文档正文。仅在当前页正文不足且目录标题与问题相关时调用。', timeoutMs: 8000, maxResultBytes: 12288,
    parameters: { type: 'object', properties: { index: { type: 'integer', minimum: 1, maximum: documents.length } }, required: ['index'], additionalProperties: false },
    validateArgs(input) {
      const index = argsFor(input, ['index'])?.index;
      return typeof index === 'number' && Number.isInteger(index) && index >= 1 && index <= documents.length ? index : undefined;
    },
    canonicalKey: String,
    async execute(index, context) {
      assertBound(target, context);
      try {
        const { truncated, ...payload } = await readSiteDocument(documents[index - 1]!, { baseUrl: target.url, signal: context.signal, maxBudget: 12000, fetchImpl });
        context.signal.throwIfAborted();
        return { ok: true, payload, truncated, sources: [{ url: payload.url, title: payload.title, capturedAt: payload.capturedAt }] };
      } catch (error) { return readFailure(error, context, 'SITE'); }
    },
  };
  return { tools: [site], instructions: '依据本轮关联页目录按需读取正文，index 从 1 开始。仅列入目录的页面正文尚未核实。',
    referenceData: JSON.stringify(documents.map(({ url, title }, index) => ({ index: index + 1, title: title.slice(0, 120), url: url.slice(0, 300) }))) };
}
