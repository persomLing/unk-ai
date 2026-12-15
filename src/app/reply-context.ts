import type { Message, ReplyContextContract } from '../types/domain.ts';
import type { ContextProviderDescriptor } from '../types/slots.ts';
import { createSkillContextProvider, hasSelectedSkill, SKILL_PROVIDER_ID } from '../sidepanel/features/skills/skill-context.ts';
import { createVideoContextProvider } from '../sidepanel/features/video-notes/transcript-context.ts';
import { hasVideoTranscript, VIDEO_PROVIDER_ID } from '../sidepanel/features/video-notes/video-request.ts';
import { createPluginContextProvider } from '../sidepanel/features/plugins/plugin-context.ts';

/** Both runtimes install these factories. Side-panel extensions are local to
 * the panel that owns their implementation, even if their data is optional. */
export function createReplyContext(additional: readonly ContextProviderDescriptor[] = []) {
  const builtins: ContextProviderDescriptor[] = [createSkillContextProvider(), createVideoContextProvider()];
  const plugins = createPluginContextProvider();
  const canDelegate = !additional.some(provider => provider.enabled !== false || provider.required);

  function contract(user: Message | undefined): ReplyContextContract[] {
    // Preserve the established contract on ordinary turns, including older panels.
    const selected = user?.pluginId ? [...builtins, plugins] : builtins;
    return selected.map(provider => ({
      id: provider.id, version: 1,
      required: provider.required === true
        || (provider.id === plugins.id && Boolean((user?.pluginData?.[user.pluginId!] as { context?: unknown })?.context))
        || (provider.id === SKILL_PROVIDER_ID && hasSelectedSkill(user?.attachments))
        || (provider.id === VIDEO_PROVIDER_ID && hasVideoTranscript(user?.attachments)),
      maxChars: provider.maxChars!, maxBlocks: provider.maxBlocks!, timeoutMs: provider.timeoutMs!,
    }));
  }

  function matches(input: unknown, user: Message): boolean {
    const expectedProviders = contract(user);
    if (!Array.isArray(input) || input.length !== expectedProviders.length) return false;
    return expectedProviders.every((expected, index) => {
      const actual: unknown = input[index];
      return Boolean(actual && typeof actual === 'object'
        && Object.entries(expected).every(([key, value]) => (actual as Record<string, unknown>)[key] === value));
    });
  }

  return { providers: [...builtins, plugins, ...additional], canDelegate, contract, matches };
}
