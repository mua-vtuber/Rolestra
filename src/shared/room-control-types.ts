/**
 * Shared rejection codes for room seat, option, narration, round advance,
 * auto-run and game-owner checks (spec §1-5, §6-1).
 */
export const ROOM_CONTROL_REJECTIONS = [
  'room_not_found',
  'room_archived',
  'game_in_progress',
  'seat_not_allowed',
  'spectator_cannot_send',
  'spectator_cannot_vote',
  'seat_change_round_running',
  'seat_change_auto_running',
  'seat_change_vote_pending',
  'room_seat_missing',
  'room_seat_invalid',
  'room_options_invalid',
  'room_options_round_running',
  'progression_is_auto',
  'progression_not_auto',
  'round_running',
  'round_no_context',
  'no_participants',
  'auto_run_already_running',
  'auto_run_not_running',
  'auto_run_vote_running',
  'narration_invalid',
] as const;

export type RoomControlRejection = (typeof ROOM_CONTROL_REJECTIONS)[number];

export const ROOM_CONTROL_REJECTED_PREFIX = 'room_control_rejected:' as const;

const REJECTION_SET: ReadonlySet<string> = new Set(ROOM_CONTROL_REJECTIONS);

export function roomControlRejectedMessage(code: RoomControlRejection, channelId: string): string {
  return `${ROOM_CONTROL_REJECTED_PREFIX}${code}:${channelId}`;
}

/**
 * Extracts a `RoomControlRejection` from an IPC-wrapped error message.
 * Reads the token up to the next `:` (or whitespace/end) so codes never collide by prefix.
 */
export function roomControlRejectionOf(error: unknown): RoomControlRejection | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const start = message.indexOf(ROOM_CONTROL_REJECTED_PREFIX);
  if (start < 0) return null;
  const rest = message.slice(start + ROOM_CONTROL_REJECTED_PREFIX.length);
  const token = rest.split(/[:\s]/, 1)[0] ?? '';
  return REJECTION_SET.has(token) ? (token as RoomControlRejection) : null;
}
