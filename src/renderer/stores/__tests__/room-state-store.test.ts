import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatRoom } from '../../../shared/chat-room-types';
import { catalogDefaultForNullRole } from '../../../shared/permission-set-types';
import { useRoomStateStore } from '../room-state-store';
import { useRoomAutoRunStore } from '../room-auto-run-store';

vi.mock('../../ipc/invoke', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '../../ipc/invoke';

function makeRoom(overrides: Partial<ChatRoom> = {}): ChatRoom {
  return {
    id: 'room-1',
    name: 'Room 1',
    projectId: null,
    kind: 'user',
    readOnly: false,
    createdAt: 1,
    role: null,
    purpose: null,
    handoffMode: 'check',
    maxRounds: null,
    permissions: catalogDefaultForNullRole(),
    isChatRoom: true,
    archivedAt: null,
    userSeat: 'player',
    options: { whisperVisibility: 'visible', progressionMode: 'manual' },
    gameOwner: null,
    seatError: null,
    ...overrides,
  };
}

afterEach(() => {
  useRoomStateStore.getState().reset();
  useRoomAutoRunStore.getState().reset();
  vi.clearAllMocks();
});

describe('room-state-store', () => {
  it('fills from room:list and updates from seat, options and game-owner streams', () => {
    useRoomStateStore.getState().replaceAll([
      makeRoom({ id: 'r1', userSeat: 'player' }),
      makeRoom({ id: 'r2', userSeat: 'spectator', options: { whisperVisibility: 'hidden', progressionMode: 'auto', autoRoundLimit: 5 } }),
    ]);

    expect(useRoomStateStore.getState().rooms.r1?.userSeat).toBe('player');
    expect(useRoomStateStore.getState().rooms.r2?.options).toEqual({
      whisperVisibility: 'hidden', progressionMode: 'auto', autoRoundLimit: 5,
    });

    useRoomStateStore.getState().setSeat('r1', 'spectator');
    expect(useRoomStateStore.getState().rooms.r1?.userSeat).toBe('spectator');

    useRoomStateStore.getState().setOptions('r1', {
      whisperVisibility: 'hidden', progressionMode: 'auto', autoRoundLimit: 3,
    });
    expect(useRoomStateStore.getState().rooms.r1?.options).toEqual({
      whisperVisibility: 'hidden', progressionMode: 'auto', autoRoundLimit: 3,
    });

    useRoomStateStore.getState().setGameOwner('r1', { game: 'mafia', gameId: 'g-1' });
    expect(useRoomStateStore.getState().rooms.r1?.gameOwner).toEqual({ game: 'mafia', gameId: 'g-1' });
    useRoomStateStore.getState().setGameOwner('r1', null);
    expect(useRoomStateStore.getState().rooms.r1?.gameOwner).toBeNull();
  });

  it('keeps seatError rooms with userSeat null', () => {
    useRoomStateStore.getState().replaceAll([
      makeRoom({ id: 'broken', userSeat: null, seatError: 'room_seat_missing' }),
    ]);
    expect(useRoomStateStore.getState().rooms.broken).toEqual({
      userSeat: null,
      options: { whisperVisibility: 'visible', progressionMode: 'manual' },
      gameOwner: null,
      seatError: 'room_seat_missing',
    });
  });
});

describe('room-auto-run-store', () => {
  it('loads state and hasModelContext once and follows set()', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      state: { kind: 'paused', runId: 'r1', roundsDone: 2, limit: 5 },
      hasModelContext: true,
    } as never);

    await useRoomAutoRunStore.getState().load('room-1');
    expect(invoke).toHaveBeenCalledWith('room:get-auto-run', { channelId: 'room-1' });
    expect(useRoomAutoRunStore.getState().byRoom['room-1']).toEqual({
      state: { kind: 'paused', runId: 'r1', roundsDone: 2, limit: 5 },
      hasModelContext: true,
      loaded: true,
    });

    useRoomAutoRunStore.getState().set('room-1', { kind: 'idle' });
    expect(useRoomAutoRunStore.getState().byRoom['room-1']).toEqual({
      state: { kind: 'idle' },
      hasModelContext: true,
      loaded: true,
    });
  });
});
