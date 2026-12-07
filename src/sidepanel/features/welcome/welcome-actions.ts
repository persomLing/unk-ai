import type { PageTarget } from '../../../types/domain.ts';
import type { WelcomeTopic } from './topic-preferences.ts';
import { normalizeDraftSource } from './draft-source.ts';
import { welcomePromptsFor } from './welcome-prompts.ts';

interface WelcomeActionOptions {
  state: {
    activePageSignal?: (PageTarget & { title?: string }) | null;
    draft?: string;
    draftSource?: ReturnType<typeof normalizeDraftSource>;
    rewoundCommand?: unknown;
    directModelRequest?: string;
  };
  input: Pick<HTMLElement, 'focus' | 'scrollIntoView'>;
  pastedText: { setValue(text: string): void };
  summarizePage(): unknown;
  getComposer(): HTMLElement | null;
  getWelcomeTopics(): readonly WelcomeTopic[];
  getAgentSlot(): { setMode(active: boolean): unknown } | undefined;
  clearPageSelection(): void;
  resizeInput(): void;
  updateComposer(): void;
}

/** Delegate welcome actions while resolving time-sensitive topic prompts when selected. */
export function createWelcomeAction({
  state, input, pastedText, summarizePage, getComposer, getWelcomeTopics, getAgentSlot,
  clearPageSelection, resizeInput, updateComposer,
}: WelcomeActionOptions) {
  return async function onWelcomeClick(event: MouseEvent) {
    const chip = (event.target as Element).closest<HTMLElement>('.welcome-chip');
    if (!chip) return;
    event.preventDefault();
    event.stopPropagation();
    if (chip.dataset.action === 'summarize-page') {
      await summarizePage();
      return;
    }
    if (chip.dataset.action === 'focus-input') {
      input.focus();
      input.scrollIntoView({ block: 'nearest' });
      getComposer()!.classList.add('is-attention');
      setTimeout(() => getComposer()!.classList.remove('is-attention'), 900);
      return;
    }
    const topic = chip.dataset.topicId
      ? welcomePromptsFor(state.activePageSignal || {}, { topics: getWelcomeTopics() }).topics.find(item => item.id === chip.dataset.topicId)
      : null;
    const prompt = topic?.prompt || chip.dataset.prompt;
    if (prompt) {
      pastedText.setValue(prompt);
      state.draft = prompt;
      state.draftSource = normalizeDraftSource(topic?.draftSource);
      state.rewoundCommand = null;
      if (state.draftSource) {
        getAgentSlot()?.setMode(false);
        clearPageSelection();
      }
      state.directModelRequest = '';
      resizeInput();
      updateComposer();
      input.focus();
    }
  };
}
