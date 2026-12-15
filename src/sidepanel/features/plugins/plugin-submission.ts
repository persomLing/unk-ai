import type { SubmissionOptions } from '../../../app/conversation-service.ts';
import type { PluginSnapshot } from '../../../types/domain.ts';

/** A confirmed page question still belongs to the composer. The standalone
 * summary command opts out of the active workbench explicitly. */
export function withPluginSnapshot(options: SubmissionOptions, capture: () => PluginSnapshot | undefined): SubmissionOptions {
  if (options.fromQueue || options.pageSummary || options.pageCommand || options.agentTask || options.plugin) return options;
  const plugin = capture();
  return plugin ? { ...options, plugin } : options;
}
