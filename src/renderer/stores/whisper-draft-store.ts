/**
 * Whisper recipient chip per chat room (spec 2026-10-18 10-1, 10-2) —
 * zustand, never persisted.
 *
 * The composer's `@name` chip and the message list's "reply" button share
 * this store: `recipientByChannel` holds the AI the room's composer is
 * whispering to (absent = public input). Switching rooms reads that room's
 * entry. `replyTo` also bumps `focusRequest`, which the composer watches to
 * take focus after a reply click; picking a chip by typing does not.
 */
import { create } from 'zustand';

export interface WhisperDraftState {
  /** channelId → recipient providerId. */
  recipientByChannel: Record<string, string>;
  /** Increases on every `replyTo` so the composer can focus itself. */
  focusRequest: number;
  setRecipient: (channelId: string, providerId: string) => void;
  clearRecipient: (channelId: string) => void;
  replyTo: (channelId: string, providerId: string) => void;
}

export const useWhisperDraftStore = create<WhisperDraftState>()((set) => ({
  recipientByChannel: {},
  focusRequest: 0,
  setRecipient: (channelId, providerId) => set((state) => ({
    recipientByChannel: { ...state.recipientByChannel, [channelId]: providerId },
  })),
  clearRecipient: (channelId) => set((state) => {
    if (!(channelId in state.recipientByChannel)) return state;
    return {
      recipientByChannel: Object.fromEntries(
        Object.entries(state.recipientByChannel).filter(([key]) => key !== channelId),
      ),
    };
  }),
  replyTo: (channelId, providerId) => set((state) => ({
    recipientByChannel: { ...state.recipientByChannel, [channelId]: providerId },
    focusRequest: state.focusRequest + 1,
  })),
}));
