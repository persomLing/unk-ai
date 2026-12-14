import type { Message, ReplyContextContract } from '../types/domain.ts';
import type { ContextProviderDescriptor } from '../types/slots.ts';
import { createSkillContextProvider, hasSelectedSkill, SKILL_PROVIDER_ID } from '../sidepanel/features/skills/skill-context.ts';
import { createVideoContextProvider } from '../sidepanel/features/video-notes/transcript-context.ts';
import { hasVideoTranscript, VIDEO_PROVIDER_ID } from '../sidepanel/features/video-notes/video-request.ts';

/** Both runtimes install these factories. Side-panel extensions are local to
 * the panel that owns their implementation, even if their data is optional. */
export function createReplyContext(additional: readonly ContextProviderDescriptor[] = []) {
  const builtins: ContextProviderDescriptor[] = [createSkillContextProvider(), createVideoContextProvider()];
  const canDelegate = !additional.some(provider => provider.enabled !== false || provider.required);

  function contract(user: Message | undefined): ReplyContextContract[] {
    return builtins.map(provider => ({
      id: provider.id, version: 1,
      required: provider.required === true
        || (provider.id === SKILL_PROVIDER_ID && hasSelectedSkill(user?.attachments))
        || (provider.id === VIDEO_PROVIDER_ID && hasVideoTranscript(user?.attachments)),
      maxChars: provider.maxChars!, maxBlocks: provider.maxBlocks!, timeoutMs: provider.timeoutMs!,
    }));
  }

  function matches(input: unknown, user: Message): boolean {
    if (!Array.isArray(input) || input.length !== builtins.length) return false;
    return contract(user).every((expected, index) => {
      const actual: unknown = input[index];
      return Boolean(actual && typeof actual === 'object'
        && Object.entries(expected).every(([key, value]) => (actual as Record<string, unknown>)[key] === value));
    });
  }

  return { providers: [...builtins, ...additional], canDelegate, contract, matches };
}
