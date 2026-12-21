/**
 * Per-room auto-run state and `hasModelContext` store (spec
 * `docs/specs/2026-12-10-participant-spectator-mode.md` §6-1, §6-3).
 *
 * Loaded via `room:get-auto-run` and updated live from `stream:room-auto-run`.
 * Never persisted: main resets every room to `idle` on restart.
 */
import { create } from 'zustand';
import type { AutoRunState } from '../../shared/auto-run-types';
import { invoke } from '../ipc/invoke';

export interface RoomAutoRunEntry {
  state: AutoRunState;
  hasModelContext: boolean;
  loaded: boolean;
}

export interface RoomAutoRunStore {
  byRoom: Record<string, RoomAutoRunEntry>;
  set: (channelId: string, state: AutoRunState) => void;
  load: (channelId: string) => Promise<void>;
  clear: (channelId: string) => void;
  reset: () => void;
}

const DEFAULT_IDLE: AutoRunState = { kind: 'idle' };
const loadSeqByRoom = new Map<string, number>();

export const useRoomAutoRunStore = create<RoomAutoRunStore>()((set) => ({
  byRoom: {},
  set: (channelId, nextState) => set((store) => {
    const existing = store.byRoom[channelId];
    return {
      byRoom: {
        ...store.byRoom,
        [channelId]: {
          state: nextState,
          hasModelContext: existing?.hasModelContext ?? false,
          loaded: existing?.loaded ?? false,
        },
      },
    };
  }),
  load: async (channelId) => {
    const seq = (loadSeqByRoom.get(channelId) ?? 0) + 1;
    loadSeqByRoom.set(channelId, seq);
    try {
      const result = await invoke('room:get-auto-run', { channelId });
      if (loadSeqByRoom.get(channelId) !== seq) return;
      set((store) => ({
        byRoom: {
          ...store.byRoom,
          [channelId]: {
            state: result.state,
            hasModelContext: result.hasModelContext,
            loaded: true,
          },
        },
      }));
    } catch {
      // Keep prior state; main enforces rules on any subsequent action.
    }
  },
  clear: (channelId) => set((store) => {
    if (!(channelId in store.byRoom)) return store;
    const { [channelId]: _removed, ...rest } = store.byRoom;
    return { byRoom: rest };
  }),
  reset: () => {
    loadSeqByRoom.clear();
    set({ byRoom: {} });
  },
}));

export function roomAutoRunStateOf(
  byRoom: Record<string, RoomAutoRunEntry>,
  channelId: string,
): AutoRunState {
  return byRoom[channelId]?.state ?? DEFAULT_IDLE;
}
