export interface ComposerAsyncScope {
  readonly conversationId: string | undefined;
  readonly pluginToken: string;
  readonly clearRevision: number;
}

/** Keep an awaited user action attached to the conversation and mode that began it. */
export function ownsComposerAsyncScope(owner: ComposerAsyncScope, current: ComposerAsyncScope): boolean {
  return owner.conversationId === current.conversationId && owner.pluginToken === current.pluginToken
    && owner.clearRevision === current.clearRevision;
}
