import { describe, expect, it } from 'vitest';
import type { AutoRunState } from '../../../../shared/auto-run-types';
import type { RoomControlState } from '../../../stores/room-state-store';
import {
  optionsSaveReason,
  progressView,
  screenViewerKindForRoom,
  seatToggleReason,
  whisperToggleReason,
  type RoomControlInputs,
} from '../room-control-state';

function makeInputs(overrides: {
  room?: Partial<RoomControlState>;
  archived?: boolean;
  autoRun?: AutoRunState;
  roundActive?: boolean;
  votePendingForUser?: boolean;
  voteRunning?: boolean;
  hasModelContext?: boolean;
} = {}): RoomControlInputs {
  return {
    room: {
      userSeat: 'player',
      options: { whisperVisibility: 'visible', progressionMode: 'manual' },
      gameOwner: null,
      seatError: null,
      ...overrides.room,
    },
    archived: overrides.archived ?? false,
    autoRun: overrides.autoRun ?? { kind: 'idle' },
    roundActive: overrides.roundActive ?? false,
    votePendingForUser: overrides.votePendingForUser ?? false,
    voteRunning: overrides.voteRunning ?? false,
    hasModelContext: overrides.hasModelContext ?? true,
  };
}

describe('room-control-state', () => {
  it('screenViewerKindForRoom matches decideScreenViewer rules', () => {
    expect(screenViewerKindForRoom({ options: { whisperVisibility: 'visible', progressionMode: 'manual' } }, false)).toBe('observer');
    expect(screenViewerKindForRoom({ options: { whisperVisibility: 'hidden', progressionMode: 'manual' } }, false)).toBe('user-player');
    expect(screenViewerKindForRoom({ options: { whisperVisibility: 'hidden', progressionMode: 'manual' } }, true)).toBe('observer');
  });

  it('whisperToggleReason covers every reason branch', () => {
    expect(whisperToggleReason(makeInputs())).toBeNull();
    expect(whisperToggleReason(makeInputs({ archived: true }))).toEqual({ key: 'room.whisperHide.disabled.archived' });
    expect(whisperToggleReason(makeInputs({ room: { gameOwner: { game: 'mafia', gameId: 'g1' } } }))).toEqual({
      key: 'room.whisperHide.disabled.game',
    });
    expect(whisperToggleReason(makeInputs({ roundActive: true }))).toEqual({ key: 'room.whisperHide.disabled.roundRunning' });
    expect(whisperToggleReason(makeInputs({ autoRun: { kind: 'running', runId: 'run-1', roundsDone: 1, limit: 5 } }))).toEqual({
      key: 'room.whisperHide.disabled.roundRunning',
    });
    expect(whisperToggleReason(makeInputs({ autoRun: { kind: 'pausing', runId: 'run-1', roundsDone: 1, limit: 5 } }))).toEqual({
      key: 'room.whisperHide.disabled.roundRunning',
    });
    expect(whisperToggleReason(makeInputs({ autoRun: { kind: 'paused', runId: 'run-1', roundsDone: 1, limit: 5 } }))).toBeNull();
  });

  it('seatToggleReason covers every reason branch', () => {
    expect(seatToggleReason(makeInputs())).toBeNull();
    expect(seatToggleReason(makeInputs({ room: { userSeat: null, seatError: 'room_seat_missing' } }))).toEqual({
      key: 'rooms.list.seatError',
    });
    expect(seatToggleReason(makeInputs({ archived: true }))).toEqual({ key: 'room.seat.rejected.room_archived' });
    expect(seatToggleReason(makeInputs({ room: { gameOwner: { game: 'mafia', gameId: 'g1' } } }))).toEqual({
      key: 'room.seat.disabled.game',
    });
    expect(seatToggleReason(makeInputs({ roundActive: true }))).toEqual({ key: 'room.seat.disabled.roundRunning' });
    expect(seatToggleReason(makeInputs({ autoRun: { kind: 'running', runId: 'run-1', roundsDone: 0, limit: 5 } }))).toEqual({
      key: 'room.seat.disabled.autoRunning',
    });
    expect(seatToggleReason(makeInputs({ autoRun: { kind: 'pausing', runId: 'run-1', roundsDone: 0, limit: 5 } }))).toEqual({
      key: 'room.seat.disabled.autoRunning',
    });
    expect(seatToggleReason(makeInputs({ votePendingForUser: true }))).toEqual({ key: 'room.seat.disabled.votePending' });
    expect(seatToggleReason(makeInputs({ autoRun: { kind: 'paused', runId: 'run-1', roundsDone: 1, limit: 5 } }))).toBeNull();
  });

  it('progressView covers hidden, none, manual spectator advance, and auto play/pause/pausing branches', () => {
    expect(progressView(makeInputs({ room: { gameOwner: { game: 'mafia', gameId: 'g1' } } }))).toEqual({ kind: 'hidden' });
    expect(progressView(makeInputs({ archived: true }))).toEqual({ kind: 'hidden' });
    expect(progressView(makeInputs({ room: { userSeat: 'player' } }))).toEqual({ kind: 'none' });

    expect(progressView(makeInputs({ room: { userSeat: 'spectator' }, hasModelContext: true }))).toEqual({
      kind: 'advance', disabled: null,
    });
    expect(progressView(makeInputs({ room: { userSeat: 'spectator' }, roundActive: true }))).toEqual({
      kind: 'advance', disabled: { key: 'room.progress.advanceRunning' },
    });
    expect(progressView(makeInputs({ room: { userSeat: 'spectator' }, hasModelContext: false }))).toEqual({
      kind: 'advance', disabled: { key: 'room.progress.needNarrationFirst' },
    });

    const autoOpts = { whisperVisibility: 'visible' as const, progressionMode: 'auto' as const, autoRoundLimit: 8 };
    expect(progressView(makeInputs({ room: { userSeat: 'player', options: autoOpts }, hasModelContext: false }))).toEqual({
      kind: 'auto', button: 'play', counter: { done: 0, limit: 8 }, disabled: { key: 'room.progress.needMessageFirst' },
    });
    expect(progressView(makeInputs({ room: { userSeat: 'spectator', options: autoOpts }, hasModelContext: false }))).toEqual({
      kind: 'auto', button: 'play', counter: { done: 0, limit: 8 }, disabled: { key: 'room.progress.needNarrationFirst' },
    });
    expect(progressView(makeInputs({ room: { userSeat: 'spectator', options: autoOpts }, voteRunning: true }))).toEqual({
      kind: 'auto', button: 'play', counter: { done: 0, limit: 8 }, disabled: { key: 'room.progress.disabled.vote' },
    });
    expect(progressView(makeInputs({
      room: { userSeat: 'spectator', options: autoOpts },
      autoRun: { kind: 'running', runId: 'run-1', roundsDone: 3, limit: 8 },
    }))).toEqual({
      kind: 'auto', button: 'pause', counter: { done: 3, limit: 8 }, disabled: null,
    });
    expect(progressView(makeInputs({
      room: { userSeat: 'spectator', options: autoOpts },
      autoRun: { kind: 'pausing', runId: 'run-1', roundsDone: 3, limit: 8 },
    }))).toEqual({
      kind: 'auto', button: 'pausing', counter: { done: 3, limit: 8 }, disabled: { key: 'room.progress.pausing' },
    });
    expect(progressView(makeInputs({
      room: { userSeat: 'spectator', options: autoOpts },
      autoRun: { kind: 'paused', runId: 'run-1', roundsDone: 2, limit: 8 },
    }))).toEqual({
      kind: 'auto', button: 'play', counter: { done: 2, limit: 8 }, disabled: null,
    });
  });

  it('optionsSaveReason covers every reason branch', () => {
    expect(optionsSaveReason(makeInputs())).toBeNull();
    expect(optionsSaveReason(makeInputs({ archived: true }))).toEqual({ key: 'room.options.rejected.room_archived' });
    expect(optionsSaveReason(makeInputs({ room: { gameOwner: { game: 'mafia', gameId: 'g1' } } }))).toEqual({
      key: 'room.options.disabled.game',
    });
    expect(optionsSaveReason(makeInputs({ roundActive: true }))).toEqual({ key: 'room.options.disabled.running' });
    expect(optionsSaveReason(makeInputs({ autoRun: { kind: 'running', runId: 'run-1', roundsDone: 0, limit: 5 } }))).toEqual({
      key: 'room.options.disabled.running',
    });
    expect(optionsSaveReason(makeInputs({ autoRun: { kind: 'paused', runId: 'run-1', roundsDone: 1, limit: 5 } }))).toBeNull();
  });
});
