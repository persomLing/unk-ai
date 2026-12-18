import type { ModelRun } from '../../../app/model-gateway.ts';
import type { ReadOnlyToolDefinition, ToolJsonObject } from '../../../types/tools.ts';
import type { ResearchToolCall, ResearchToolResult, ValidatedToolArguments } from './research-tools.ts';

import { MAX_READ_ONLY_SEARCHES } from '../../../app/tool-executor.ts';
import { publicResearchInstructions } from './research-answer-loop.ts';
import { createResearchToolSession, readEvidenceFor, RESEARCH_TOOL_CONTRACTS } from './research-tools.ts';

type Options = {
  connection: Pick<ModelRun, 'request'>;
  signal: AbortSignal;
  deadlineAt: number;
  fetchEnabled?: boolean;
  userUrls?: readonly string[];
  now?: () => number;
  createTools?: typeof createResearchToolSession;
};

function researchPayload(result: ResearchToolResult): ToolJsonObject {
  const common = { kind: result.kind, untrusted: result.untrusted, notice: result.notice };
  if (result.kind === 'search') {
    return { ...common, query: result.query, capturedAt: result.capturedAt, sources: result.sources, truncated: result.truncated,
      ...(result.empty ? { empty: true } : {}), ...(result.ok === false ? { ok: false, code: result.code } : {}),
      ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}) };
  }
  return { ...common, source: result.source, reused: result.reused, ...(result.ok === false ? { ok: false } : {}),
    ...(result.code ? { code: result.code } : {}), ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}) };
}

/** Adapter over the original public-web session, including its per-turn source allowlist. */
export function createWebResearchTools({ connection, signal, deadlineAt, fetchEnabled = true,
  userUrls = [], now = Date.now, createTools = createResearchToolSession }: Options) {
  signal.throwIfAborted();
  const session = createTools({ connection, signal, deadlineAt, fetchEnabled, seedUrls: fetchEnabled ? userUrls : [], now,
    maxCalls: 8, maxSearches: MAX_READ_ONLY_SEARCHES });
  let sequence = 0;
  const call = (name: string, args: unknown): ResearchToolCall => ({ id: `readonly-web-${++sequence}`, type: 'function',
    function: { name, arguments: JSON.stringify(args) } });

  const tools: ReadOnlyToolDefinition<ValidatedToolArguments>[] = session.tools.filter(({ function: { name } }) =>
    name === 'web_search' || name === 'read_webpage' && fetchEnabled).map(({ function: { name, description, parameters, strict } }) => ({
      name, description, parameters, strict, scope: 'web', access: 'read-only', retrySafe: true, cancellation: 'abort-signal',
      countsAgainstSearchBudget: name === 'web_search', concurrentSafe: true,
      timeoutMs: RESEARCH_TOOL_CONTRACTS[name].timeoutMs,
      // The session caps serialized characters. Allow their full UTF-8 encoding and the outer envelope.
      maxResultBytes: RESEARCH_TOOL_CONTRACTS[name].maxResultChars * 3 + 256,
      validateArgs: input => session.validate(call(name, input)),
      canonicalKey: args => args.fingerprint,
      async execute(args, context) {
        const input = args.name === 'web_search' ? { query: args.value } : { sourceId: args.value };
        const result = await session.execute(call(name, input), { signal: context.signal, deadlineAt: context.deadlineAt });
        context.signal.throwIfAborted();
        const sources = (result.kind === 'search' ? result.sources : [result.source]).flatMap(source => {
          const evidence = readEvidenceFor(source);
          return evidence ? [{ ...evidence, ...(evidence.url !== source.url ? { requestedUrl: source.url } : {}) }] : [];
        });
        return { ok: result.ok !== false, payload: researchPayload(result), sources,
          truncated: result.kind === 'search' ? result.truncated : result.source.truncated,
          ...(result.code ? { errorCode: result.code } : {}) };
      },
    }));
  const seededSources = session.seededSources();
  return { tools, seededSources, instructions: publicResearchInstructions({ fetchEnabled, seededSources, now: now() }),
    dispose: () => session.dispose() };
}
