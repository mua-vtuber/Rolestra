/**
 * Tells a room's vote panel to read its votes and proposals again after a
 * vote was opened from somewhere else (the room menu, the chat-list menu or
 * a proposal) — spec 2026-10-21 unified-vote 8-4. Votes have no stream
 * event of their own, so this in-renderer signal is the only push.
 */
const listeners = new Set<(channelId: string) => void>();

export function subscribeVotesChanged(listener: (channelId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyVotesChanged(channelId: string): void {
  for (const listener of listeners) listener(channelId);
}
