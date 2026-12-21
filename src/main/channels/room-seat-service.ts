/**
 * Single entry point for reading and writing room seats (spec §2-2).
 *
 * Callers outside this file read seats through {@link getEffectiveSeat} (or
 * the named exception {@link getStoredSeat} for new-game starts). Calling
 * `getSeat` outside this file is forbidden and guarded by a source scan test.
 * The full mid-conversation seat-change flow lives in `seat-change-service.ts`.
 */
import { EventEmitter } from 'node:events';
import {
  isRoomSeat,
  USER_SEAT_HOLDER,
  type RoomSeat,
  type SeatHolder,
} from '../../shared/room-seat-types';
import { RoomControlRejectedError, RoomSeatError } from './room-control-errors';
import type { RoomSeatRepository } from './room-seat-repository';

export interface SeatChange {
  seat: RoomSeat;
  changed: boolean;
}

export const SEAT_CHANGED_EVENT = 'seat-changed' as const;

export interface RoomSeatServiceDeps {
  repo: RoomSeatRepository;
  now: () => number;
}

export class RoomSeatService extends EventEmitter {
  constructor(private readonly deps: RoomSeatServiceDeps) {
    super();
  }

  /** Stored seat row for `holder`. Throws `room_seat_missing` or `room_seat_invalid`. */
  getSeat(channelId: string, holder: SeatHolder): RoomSeat {
    const raw = this.deps.repo.get(channelId, holder);
    if (raw === null) throw new RoomSeatError('room_seat_missing', channelId);
    if (!isRoomSeat(raw)) throw new RoomSeatError('room_seat_invalid', channelId);
    return raw;
  }

  /** Single entry point for the seat in effect right now (extended by game overlays later). */
  getEffectiveSeat(channelId: string, holder: SeatHolder): RoomSeat {
    return this.getSeat(channelId, holder);
  }

  /** Named exception for reading the persisted room seat directly (new-game start / lobby). */
  getStoredSeat(channelId: string): RoomSeat {
    return this.getSeat(channelId, USER_SEAT_HOLDER);
  }

  /** Persists a seat change inside the caller's transaction. */
  writeSeat(channelId: string, holder: SeatHolder, seat: RoomSeat): SeatChange {
    if (!isRoomSeat(seat)) throw new RoomSeatError('room_seat_invalid', channelId);
    const current = this.getSeat(channelId, holder);
    if (current === seat) return { seat, changed: false };
    const changes = this.deps.repo.update(channelId, holder, seat, this.deps.now());
    if (changes === 0) throw new RoomSeatError('room_seat_missing', channelId);
    return { seat, changed: true };
  }

  /** Inserts the initial seat row inside the room creation transaction. */
  insertInitialSeat(channelId: string, holder: SeatHolder, seat: RoomSeat): void {
    if (!isRoomSeat(seat)) throw new RoomSeatError('room_seat_invalid', channelId);
    this.deps.repo.insert(channelId, holder, seat, this.deps.now());
  }

  assertUserCanSpeak(channelId: string): void {
    if (this.getEffectiveSeat(channelId, USER_SEAT_HOLDER) === 'spectator') {
      throw new RoomControlRejectedError('spectator_cannot_send', channelId);
    }
  }

  assertUserCanVote(channelId: string): void {
    if (this.getEffectiveSeat(channelId, USER_SEAT_HOLDER) === 'spectator') {
      throw new RoomControlRejectedError('spectator_cannot_vote', channelId);
    }
  }
}
