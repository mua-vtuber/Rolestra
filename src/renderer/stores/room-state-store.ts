/**
 * Per-room seat, options, game-owner and seatError store (spec
 * `docs/specs/2026-12-10-participant-spectator-mode.md` §6-3).
 *
 * Never persisted: main is the sole source of truth, filled from `room:list`
 * and kept current by `stream:room-seat-changed`, `stream:room-options-changed`
 * and `stream:room-game-owner-changed`.
 */
import { create } from 'zustand';
import type { ChatRoom } from '../../shared/chat-room-types';
import type { RoomOptions } from '../../shared/room-options-types';
import type { RoomGameOwner, RoomSeat } from '../../shared/room-seat-types';

export interface RoomControlState {
  userSeat: RoomSeat | null;
  options: RoomOptions;
  gameOwner: RoomGameOwner | null;
  seatError: 'room_seat_missing' | null;
}

export interface RoomStateStore {
  rooms: Record<string, RoomControlState>;
  replaceAll: (list: readonly ChatRoom[]) => void;
  setSeat: (channelId: string, seat: RoomSeat) => void;
  setOptions: (channelId: string, options: RoomOptions) => void;
  setGameOwner: (channelId: string, owner: RoomGameOwner | null) => void;
  reset: () => void;
}

export const useRoomStateStore = create<RoomStateStore>()((set) => ({
  rooms: {},
  replaceAll: (list) => set(() => {
    const rooms: Record<string, RoomControlState> = {};
    for (const room of list) {
      const seatError = room.seatError ?? null;
      rooms[room.id] = {
        userSeat: room.userSeat === undefined ? 'player' : room.userSeat,
        options: room.options ?? { whisperVisibility: 'visible', progressionMode: 'manual' },
        gameOwner: room.gameOwner ?? null,
        seatError,
      };
    }
    return { rooms };
  }),
  setSeat: (channelId, seat) => set((state) => {
    const existing = state.rooms[channelId];
    if (!existing) return state;
    return {
      rooms: {
        ...state.rooms,
        [channelId]: { ...existing, userSeat: seat, seatError: null },
      },
    };
  }),
  setOptions: (channelId, options) => set((state) => {
    const existing = state.rooms[channelId];
    if (!existing) return state;
    return {
      rooms: {
        ...state.rooms,
        [channelId]: { ...existing, options },
      },
    };
  }),
  setGameOwner: (channelId, gameOwner) => set((state) => {
    const existing = state.rooms[channelId];
    if (!existing) return state;
    return {
      rooms: {
        ...state.rooms,
        [channelId]: { ...existing, gameOwner },
      },
    };
  }),
  reset: () => set({ rooms: {} }),
}));
