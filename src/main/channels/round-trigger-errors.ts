/**
 * Named error classes for `RoundTriggerRegistry` (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-5).
 */
import { RoomControlRejectedError } from './room-control-errors';

export class RoundSourceInvalidError extends Error {
  constructor(readonly channelId: string, readonly messageId: string, readonly reason: string) {
    super(`Invalid round source ${messageId} in channel ${channelId}: ${reason}`);
    this.name = 'RoundSourceInvalidError';
  }
}

export class RoundClaimLostError extends Error {
  constructor(readonly channelId: string, readonly messageId: string) {
    super(`Round claim lost for ${messageId} in channel ${channelId}`);
    this.name = 'RoundClaimLostError';
  }
}

export type RoundTriggerConflictReason =
  | 'game_in_progress'
  | 'round_running'
  | 'auto_run_running'
  | 'vote_in_progress';

export class RoundTriggerConflictError extends Error {
  constructor(readonly reason: RoundTriggerConflictReason, readonly channelId: string) {
    super(`Round trigger conflict (${reason}) in channel ${channelId}`);
    this.name = 'RoundTriggerConflictError';
  }
}

/** Propagates across IPC with the shared `room_control_rejected:game_in_progress:<channelId>` prefix. */
export class GameInProgressError extends RoomControlRejectedError {
  constructor(channelId: string) {
    super('game_in_progress', channelId);
    this.name = 'GameInProgressError';
  }
}

/**
 * Thrown when `endForArchive()` finishes without calling its release handle.
 * Renderer maps `game_not_released:` to `rooms.archiveErrors.game_not_released`.
 */
export class GameNotReleasedError extends Error {
  constructor(readonly channelId: string) {
    super(`game_not_released:${channelId}`);
    this.name = 'GameNotReleasedError';
  }
}
