/**
 * Pure UI state predicates for room header controls, options dialog and
 * member-panel seat toggle (spec `docs/specs/2026-12-10-participant-spectator-mode.md`
 * §6-3). Reads only store-derived state; main remains the sole authority.
 */
import type { AutoRunState } from '../../../shared/auto-run-types';
import type { ChatVote } from '../../../shared/chat-vote-types';
import { AUTO_ROUND_LIMIT_DEFAULT } from '../../../shared/room-options-types';
import type { RoomControlState } from '../../stores/room-state-store';

export interface RoomControlInputs {
  room: RoomControlState;
  archived: boolean;
  autoRun: AutoRunState;
  roundActive: boolean;
  votePendingForUser: boolean;
  voteRunning: boolean;
  hasModelContext: boolean;
}

export type DisabledReason = { key: string } | null;

export type ProgressView =
  | { kind: 'hidden' }
  | { kind: 'none' }
  | { kind: 'advance'; disabled: DisabledReason }
  | {
      kind: 'auto';
      button: 'play' | 'pause' | 'pausing';
      counter: { done: number; limit: number };
      disabled: DisabledReason;
    };

export type ScreenViewerKind = 'observer' | 'user-player';

export const DEFAULT_ROOM_CONTROL_STATE: RoomControlState = {
  userSeat: 'player',
  options: { whisperVisibility: 'visible', progressionMode: 'manual' },
  gameOwner: null,
  seatError: null,
};

/** Single screen-viewer decision mirroring main's `decideScreenViewer`. */
export function screenViewerKindForRoom(
  room: Pick<RoomControlState, 'options'>,
  archived: boolean,
): ScreenViewerKind {
  if (archived) return 'observer';
  return room.options.whisperVisibility === 'hidden' ? 'user-player' : 'observer';
}

/** Derives vote-blocking flags from a room's vote list. */
export function deriveRoomVoteFlags(votes: readonly ChatVote[] | null): {
  voteRunning: boolean;
  votePendingForUser: boolean;
} {
  if (!votes || votes.length === 0) {
    return { voteRunning: false, votePendingForUser: false };
  }
  let voteRunning = false;
  let votePendingForUser = false;
  for (const vote of votes) {
    if (vote.status === 'running') voteRunning = true;
    if (
      vote.userBallot?.status === 'pending' &&
      (vote.status === 'running' || vote.status === 'interrupted')
    ) {
      votePendingForUser = true;
    }
  }
  return { voteRunning, votePendingForUser };
}

function isAutoRunBusy(autoRun: AutoRunState): boolean {
  return autoRun.kind === 'running' || autoRun.kind === 'pausing';
}

export function whisperToggleReason(i: RoomControlInputs): DisabledReason {
  if (i.archived) return { key: 'room.whisperHide.disabled.archived' };
  if (i.room.gameOwner !== null) return { key: 'room.whisperHide.disabled.game' };
  if (i.roundActive || isAutoRunBusy(i.autoRun)) {
    return { key: 'room.whisperHide.disabled.roundRunning' };
  }
  return null;
}

export function seatToggleReason(i: RoomControlInputs): DisabledReason {
  if (i.room.seatError !== null || i.room.userSeat === null) {
    return { key: 'rooms.list.seatError' };
  }
  if (i.archived) return { key: 'room.seat.rejected.room_archived' };
  if (i.room.gameOwner !== null) return { key: 'room.seat.disabled.game' };
  if (i.roundActive) return { key: 'room.seat.disabled.roundRunning' };
  if (isAutoRunBusy(i.autoRun)) return { key: 'room.seat.disabled.autoRunning' };
  if (i.votePendingForUser) return { key: 'room.seat.disabled.votePending' };
  return null;
}

export function progressView(i: RoomControlInputs): ProgressView {
  if (i.archived || i.room.gameOwner !== null || i.room.seatError !== null || i.room.userSeat === null) {
    return { kind: 'hidden' };
  }
  if (i.room.options.progressionMode === 'manual') {
    if (i.room.userSeat !== 'spectator') return { kind: 'none' };
    const disabled: DisabledReason = i.roundActive
      ? { key: 'room.progress.advanceRunning' }
      : !i.hasModelContext
        ? { key: 'room.progress.needNarrationFirst' }
        : null;
    return { kind: 'advance', disabled };
  }

  const configuredLimit = i.room.options.autoRoundLimit ?? AUTO_ROUND_LIMIT_DEFAULT;
  if (i.autoRun.kind === 'pausing') {
    return {
      kind: 'auto',
      button: 'pausing',
      counter: { done: i.autoRun.roundsDone, limit: i.autoRun.limit },
      disabled: { key: 'room.progress.pausing' },
    };
  }
  if (i.autoRun.kind === 'running') {
    return {
      kind: 'auto',
      button: 'pause',
      counter: { done: i.autoRun.roundsDone, limit: i.autoRun.limit },
      disabled: null,
    };
  }

  const done = i.autoRun.kind === 'paused' ? i.autoRun.roundsDone : 0;
  const limit = i.autoRun.kind === 'paused' ? i.autoRun.limit : configuredLimit;
  const disabled: DisabledReason = i.voteRunning
    ? { key: 'room.progress.disabled.vote' }
    : i.roundActive
      ? { key: 'room.progress.advanceRunning' }
      : !i.hasModelContext
        ? {
            key: i.room.userSeat === 'spectator'
              ? 'room.progress.needNarrationFirst'
              : 'room.progress.needMessageFirst',
          }
        : null;
  return { kind: 'auto', button: 'play', counter: { done, limit }, disabled };
}

export function optionsSaveReason(i: RoomControlInputs): DisabledReason {
  if (i.archived) return { key: 'room.options.rejected.room_archived' };
  if (i.room.gameOwner !== null) return { key: 'room.options.disabled.game' };
  if (i.roundActive || isAutoRunBusy(i.autoRun)) {
    return { key: 'room.options.disabled.running' };
  }
  return null;
}
