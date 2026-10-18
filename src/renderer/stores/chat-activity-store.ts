/**
 * Chat writing indicator and round state (spec 2026-10-01 F5, QA M1) —
 * zustand, never persisted.
 *
 * - Activity: main reports each provider call of a chat turn as `queued`,
 *   `writing` and finally `idle` (`stream:chat-activity`). The store keeps
 *   the calls still in progress, per channel and call id (spec 2026-10-18
 *   8-7: one AI can have a round call and a user-whisper reply call at the
 *   same time); `idle` removes the entry. The indicator line reads this.
 * - Rounds: main reports whether a channel has a round running or waiting
 *   (`stream:chat-round`), which stays on between turns. A reloaded renderer
 *   starts from `chat:list-active-rounds`. The pass button reads both.
 *
 * When a round ends nothing of it can still be running, so its channel's
 * round-call entries go too (a closed room clears at once, QA m6). A
 * user-whisper reply call runs beside rounds and leaves only on its own
 * `idle` (main sends one for every call when a room closes, 8-4); it never
 * makes the channel busy for the pass button.
 */
import { create } from 'zustand';

import type {
  ChatActivityPhase, ChatActivityTarget, StreamChatActivityPayload, StreamChatRoundPayload,
} from '../../shared/stream-events';

export interface ChatActivityEntry {
  callId: string;
  providerId: string;
  phase: Exclude<ChatActivityPhase, 'idle'>;
  target: ChatActivityTarget;
}

export interface ChatActivityState {
  /** channelId → callId → the call in progress. */
  byChannel: Record<string, Record<string, ChatActivityEntry>>;
  /** Channels whose round is running or waiting. */
  activeRounds: Record<string, true>;
  apply: (payload: StreamChatActivityPayload) => void;
  applyRound: (payload: StreamChatRoundPayload) => void;
  setActiveRounds: (channelIds: readonly string[]) => void;
  reset: () => void;
}

function targetOf(payload: StreamChatActivityPayload): ChatActivityTarget {
  switch (payload.kind) {
    case 'whisper': return { kind: 'whisper', peerProviderId: payload.peerProviderId };
    case 'user_whisper': return { kind: 'user_whisper' };
    case 'turn': return { kind: 'turn' };
  }
}

/** A user-whisper reply call runs beside rounds, so it is not part of one. */
function isRoundCall(entry: ChatActivityEntry): boolean {
  return entry.target.kind !== 'user_whisper';
}

/** `byChannel` with this channel set to `entries`; the channel key goes when none remain. */
function withChannelEntries(
  byChannel: ChatActivityState['byChannel'], channelId: string, entries: Record<string, ChatActivityEntry>,
): ChatActivityState['byChannel'] {
  const others = without(byChannel, channelId);
  return Object.keys(entries).length === 0 ? others : { ...others, [channelId]: entries };
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([entryKey]) => entryKey !== key));
}

export const useChatActivityStore = create<ChatActivityState>()((set) => ({
  byChannel: {},
  activeRounds: {},
  apply: (payload) => set((state) => {
    const current = state.byChannel[payload.channelId] ?? {};
    if (payload.phase === 'idle') {
      if (!(payload.callId in current)) return state;
      return { byChannel: withChannelEntries(state.byChannel, payload.channelId, without(current, payload.callId)) };
    }
    const entry: ChatActivityEntry = {
      callId: payload.callId, providerId: payload.providerId, phase: payload.phase, target: targetOf(payload),
    };
    return { byChannel: { ...state.byChannel, [payload.channelId]: { ...current, [payload.callId]: entry } } };
  }),
  applyRound: ({ channelId, active }) => set((state) => {
    if (active) return { activeRounds: { ...state.activeRounds, [channelId]: true } };
    const current = state.byChannel[channelId] ?? {};
    const replies = Object.fromEntries(Object.entries(current).filter(([, entry]) => !isRoundCall(entry)));
    return {
      activeRounds: without(state.activeRounds, channelId),
      byChannel: withChannelEntries(state.byChannel, channelId, replies),
    };
  }),
  setActiveRounds: (channelIds) => set({
    activeRounds: Object.fromEntries(channelIds.map((channelId) => [channelId, true] as const)),
  }),
  reset: () => set({ byChannel: {}, activeRounds: {} }),
}));

/** True while any call of this channel's round is queued or writing (user-whisper replies do not count). */
export function channelHasActivity(state: Pick<ChatActivityState, 'byChannel'>, channelId: string): boolean {
  return Object.values(state.byChannel[channelId] ?? {}).some(isRoundCall);
}

/** True while this channel's round runs or waits, including between turns. */
export function channelBusy(state: Pick<ChatActivityState, 'byChannel' | 'activeRounds'>, channelId: string): boolean {
  return channelId in state.activeRounds || channelHasActivity(state, channelId);
}
