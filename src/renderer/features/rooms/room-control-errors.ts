/**
 * Maps `room_control_rejected:<code>` and archive game-release errors to
 * feature-specific i18n keys (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §6-4).
 *
 * Returns `null` for unrelated errors or codes outside a feature's allowed
 * set so callers fall back to their existing generic message.
 */
import {
  roomControlRejectionOf,
  type RoomControlRejection,
} from '../../../shared/room-control-types';

export type RoomControlFeature =
  | 'seat'
  | 'options'
  | 'progress'
  | 'narration'
  | 'composer'
  | 'whisper'
  | 'pass'
  | 'voteOpen'
  | 'ballot'
  | 'voteRestart'
  | 'voteSendResult'
  | 'invite'
  | 'archive';

const SEAT_CODES: ReadonlySet<RoomControlRejection> = new Set([
  'room_not_found',
  'room_archived',
  'game_in_progress',
  'seat_change_round_running',
  'seat_change_auto_running',
  'seat_change_vote_pending',
  'room_seat_missing',
  'room_seat_invalid',
]);

const OPTIONS_CODES: ReadonlySet<RoomControlRejection> = new Set([
  'room_not_found',
  'room_archived',
  'game_in_progress',
  'room_options_invalid',
  'room_options_round_running',
]);

const PROGRESS_CODES: ReadonlySet<RoomControlRejection> = new Set([
  'room_not_found',
  'room_archived',
  'game_in_progress',
  'seat_not_allowed',
  'progression_is_auto',
  'progression_not_auto',
  'round_running',
  'auto_run_already_running',
  'auto_run_not_running',
  'auto_run_vote_running',
  'round_no_context',
  'no_participants',
  'room_options_invalid',
  'room_seat_missing',
]);

const NARRATION_CODES: ReadonlySet<RoomControlRejection> = new Set([
  'room_not_found',
  'room_archived',
  'game_in_progress',
  'seat_not_allowed',
  'narration_invalid',
]);

const PASS_KEY_MAP: Partial<Record<RoomControlRejection, string>> = {
  spectator_cannot_send: 'messenger.pass.errors.spectatorCannotSend',
  game_in_progress: 'messenger.pass.errors.gameInProgress',
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : '';
}

export function roomControlErrorKey(feature: RoomControlFeature, error: unknown): string | null {
  if (feature === 'archive') {
    const msg = messageOf(error);
    if (msg.includes('game_not_released:')) return 'rooms.archiveErrors.game_not_released';
    if (msg.includes('game_end_failed:')) return 'rooms.archiveErrors.game_end_failed';
    return null;
  }

  const code = roomControlRejectionOf(error);
  if (code === null) return null;

  switch (feature) {
    case 'seat':
      return SEAT_CODES.has(code) ? `room.seat.rejected.${code}` : null;
    case 'options':
      return OPTIONS_CODES.has(code) ? `room.options.rejected.${code}` : null;
    case 'progress':
      return PROGRESS_CODES.has(code) ? `room.progress.rejected.${code}` : null;
    case 'narration':
      return NARRATION_CODES.has(code) ? `messenger.narration.rejected.${code}` : null;
    case 'composer':
      return code === 'spectator_cannot_send' || code === 'game_in_progress'
        ? `messenger.composer.rejected.${code}`
        : null;
    case 'whisper':
      return code === 'spectator_cannot_send' || code === 'game_in_progress'
        ? `messenger.whisper.sendErrors.${code}`
        : null;
    case 'pass':
      return PASS_KEY_MAP[code] ?? null;
    case 'voteOpen':
      return code === 'spectator_cannot_vote' || code === 'game_in_progress'
        ? `messenger.vote.openRejected.${code}`
        : null;
    case 'ballot':
      return code === 'spectator_cannot_vote' || code === 'game_in_progress'
        ? `messenger.vote.ballotRejected.${code}`
        : null;
    case 'voteRestart':
      return code === 'spectator_cannot_vote' || code === 'game_in_progress'
        ? `messenger.vote.restartRejected.${code}`
        : null;
    case 'voteSendResult':
      return code === 'game_in_progress'
        ? `messenger.vote.sendResultRejected.${code}`
        : null;
    case 'invite':
      return code === 'game_in_progress'
        ? 'rooms.invite.rejected.game_in_progress'
        : null;
  }
}
