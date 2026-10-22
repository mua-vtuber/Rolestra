/**
 * A scoped chat CLI call whose saved native session is gone (pruned rollout,
 * unknown conversation). The chat session coordinator catches it and
 * rebuilds the session once from the visible app transcript.
 */

export class ChatCliSessionMissingError extends Error {
  constructor(cause: string) {
    super(`Chat CLI session no longer exists: ${cause}`);
    this.name = 'ChatCliSessionMissingError';
  }
}

/** True when a CLI failure says the resumed session/thread does not exist. */
export function isMissingChatSessionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no conversation found|no rollout found for thread id|(?:session|thread|conversation).*(?:not found|does not exist|unknown)|(?:not found|does not exist).*(?:session|thread|conversation)|failed to (?:load|find) rollout/i.test(message);
}
