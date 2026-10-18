/**
 * Whisper recipient chip per chat room (spec 2026-10-18 10-1, 10-2) —
 * zustand, never persisted.
 *
 * The composer's `@name` chip and the message list's "reply" button share
 * this store: `recipientByChannel` holds the AI the room's composer is
 * whispering to (absent = public input). Switching rooms reads that room's
 * entry. `replyTo` also bumps `focusRequest`, which the composer watches to
 * take focus after a reply click; picking a chip by typing does not.
 *
 * `textByChannel` is each conversation's unsent composer text (public or the
 * whisper body), so switching rooms neither drops a draft nor carries text
 * into another room. An empty text removes the entry.
 */
import { create } from 'zustand';

export interface WhisperDraftState {
  /** channelId → recipient providerId. */
  recipientByChannel: Record<string, string>;
  /** channelId → unsent composer text. */
  textByChannel: Record<string, string>;
  /** Increases on every `replyTo` so the composer can focus itself. */
  focusRequest: number;
  setRecipient: (channelId: string, providerId: string) => void;
  clearRecipient: (channelId: string) => void;
  replyTo: (channelId: string, providerId: string) => void;
  setText: (channelId: string, text: string) => void;
}

function without(record: Record<string, string>, key: string): Record<string, string> {
  return Object.fromEntries(Object.entries(record).filter(([entry]) => entry !== key));
}

export const useWhisperDraftStore = create<WhisperDraftState>()((set) => ({
  recipientByChannel: {},
  textByChannel: {},
  focusRequest: 0,
  setRecipient: (channelId, providerId) => set((state) => ({
    recipientByChannel: { ...state.recipientByChannel, [channelId]: providerId },
  })),
  clearRecipient: (channelId) => set((state) => {
    if (!(channelId in state.recipientByChannel)) return state;
    return { recipientByChannel: without(state.recipientByChannel, channelId) };
  }),
  replyTo: (channelId, providerId) => set((state) => ({
    recipientByChannel: { ...state.recipientByChannel, [channelId]: providerId },
    focusRequest: state.focusRequest + 1,
  })),
  setText: (channelId, text) => set((state) => {
    if (text.length > 0) return { textByChannel: { ...state.textByChannel, [channelId]: text } };
    if (!(channelId in state.textByChannel)) return state;
    return { textByChannel: without(state.textByChannel, channelId) };
  }),
}));
