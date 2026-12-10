import type { PastedTextAnchor, PastedTextWriteOptions } from '../messages/pasted-text-draft.ts';

interface DraftEditor {
  getValue(): string;
  setValue(value: string, options?: PastedTextWriteOptions): unknown;
}

import { directImageForMessage, IMAGE_DRAFT_PREFIX } from '../../../utils/image-generation-command.ts';

export function createImageDraft<T extends DraftEditor>(draft: T) {
  let enabled = false;
  return Object.freeze({ ...draft,
    get enabled() { return enabled; },
    getValue() { return enabled ? IMAGE_DRAFT_PREFIX + draft.getValue() : draft.getValue(); },
    getPrompt: draft.getValue,
    setValue(value: unknown, { detectImageMode = true, replaceAll = detectImageMode,
      anchors }: { detectImageMode?: boolean; replaceAll?: boolean; anchors?: readonly PastedTextAnchor[] } = {}) {
      const text = String(value ?? '');
      // A visible prompt edit keeps the current mode and its folded material.
      if (!replaceAll) {
        draft.setValue(text, { preservePastedText: true, anchors });
        return;
      }
      enabled = detectImageMode && (text.startsWith(IMAGE_DRAFT_PREFIX) || text === IMAGE_DRAFT_PREFIX.trimEnd());
      draft.setValue(enabled ? text.slice(IMAGE_DRAFT_PREFIX.length) : text);
    },
    setImageMode(next: boolean) {
      if (next && !enabled) {
        const current = directImageForMessage({ content: draft.getValue() });
        if (current) draft.setValue(current.prompt);
      }
      enabled = next;
    },
  });
}
