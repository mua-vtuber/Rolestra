/**
 * Room seat and game ownership types shared across main, renderer and IPC
 * (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-5, §2-2).
 */
import { USER_AUTHOR_LITERAL } from './message-types';

/** Human seat kinds. A future guest feature adds `'guest'` here alone. */
export const SEAT_KINDS = ['user'] as const;
export type SeatKind = (typeof SEAT_KINDS)[number];

export const ROOM_SEATS = ['player', 'spectator'] as const;
export type RoomSeat = (typeof ROOM_SEATS)[number];

export function isRoomSeat(value: unknown): value is RoomSeat {
  return typeof value === 'string' && (ROOM_SEATS as readonly string[]).includes(value);
}

export interface SeatHolder {
  kind: SeatKind;
  key: string;
}

/** The sole app user's seat holder key. */
export const USER_SEAT_HOLDER: SeatHolder = { kind: 'user', key: USER_AUTHOR_LITERAL };

/** Games that may own a room via `RoundTrigger`. */
export type GameKind = 'mafia';

/** Public room ownership marker returned by `room:list` and `stream:room-game-owner-changed`. */
export interface RoomGameOwner {
  game: GameKind;
  gameId: string;
}
