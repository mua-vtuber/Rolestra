/**
 * Named error classes carrying `RoomControlRejection` codes
 * (spec §1-5, §2-2; plan D-11, D-16).
 */
import { roomControlRejectedMessage, type RoomControlRejection } from '../../shared/room-control-types';

export class RoomControlRejectedError extends Error {
  constructor(readonly code: RoomControlRejection, readonly channelId: string) {
    super(roomControlRejectedMessage(code, channelId));
    this.name = 'RoomControlRejectedError';
  }
}

/** Thrown when a room's seat row is missing (`room_seat_missing`) or invalid (`room_seat_invalid`). */
export class RoomSeatError extends RoomControlRejectedError {
  constructor(code: 'room_seat_missing' | 'room_seat_invalid', channelId: string) {
    super(code, channelId);
    this.name = 'RoomSeatError';
  }
}

/** Thrown when stored or requested room options violate the column pair rules. */
export class RoomOptionsError extends RoomControlRejectedError {
  constructor(channelId: string) {
    super('room_options_invalid', channelId);
    this.name = 'RoomOptionsError';
  }
}
