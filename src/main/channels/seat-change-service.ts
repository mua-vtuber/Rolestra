/**
 * Mid-conversation user seat switching (`room:set-user-seat`, spec
 * `docs/specs/2026-12-10-participant-spectator-mode.md` §4-1, §4-2).
 *
 * Updates the seat row and appends the model-visible `seat_changed` system
 * notice inside one SQLite transaction, then emits `seat-changed` after
 * commit and resets any `paused` auto-run state to `idle`.
 */
import type Database from 'better-sqlite3';
import { CHAT_SEAT_CHANGED_CODE } from '../../shared/message-types';
import type { RoomSeat, SeatHolder } from '../../shared/room-seat-types';
import type { ChatRoomService } from './chat-room-service';
import type { MessageService } from './message-service';
import type { RoomActivityProbe } from './room-activity-probe';
import { RoomControlRejectedError } from './room-control-errors';
import type { RoomInputGuards } from './room-input-guards';
import { SEAT_CHANGED_EVENT, type RoomSeatService, type SeatChange } from './room-seat-service';

export interface SeatChangeServiceDeps {
  db: Database.Database;
  rooms: Pick<ChatRoomService, 'get'>;
  seats: Pick<RoomSeatService, 'getEffectiveSeat' | 'writeSeat' | 'emit'>;
  messages: Pick<MessageService, 'append'>;
  probe: RoomActivityProbe;
  guards: Pick<RoomInputGuards, 'assertNoGameOwner'>;
  resetAutoRun(channelId: string): void;
}

export class SeatChangeService {
  constructor(private readonly deps: SeatChangeServiceDeps) {}

  setSeat(channelId: string, holder: SeatHolder, seat: RoomSeat): SeatChange {
    const room = this.deps.rooms.get(channelId);
    if (!room) throw new RoomControlRejectedError('room_not_found', channelId);
    if (room.archivedAt !== null || room.readOnly) {
      throw new RoomControlRejectedError('room_archived', channelId);
    }
    this.deps.guards.assertNoGameOwner(channelId);
    if (this.deps.probe.isRoundActive(channelId) || this.deps.probe.hasUserWhisperReplyRunning(channelId)) {
      throw new RoomControlRejectedError('seat_change_round_running', channelId);
    }
    const autoState = this.deps.probe.autoRunState(channelId);
    if (autoState === 'running' || autoState === 'pausing') {
      throw new RoomControlRejectedError('seat_change_auto_running', channelId);
    }
    if (seat === 'spectator' && this.deps.probe.hasPendingUserBallot(channelId)) {
      throw new RoomControlRejectedError('seat_change_vote_pending', channelId);
    }

    const current = this.deps.seats.getEffectiveSeat(channelId, holder);
    if (current === seat) return { seat, changed: false };

    let change: SeatChange = { seat, changed: false };
    this.deps.db.transaction(() => {
      change = this.deps.seats.writeSeat(channelId, holder, seat);
      if (change.changed) {
        this.deps.messages.append({
          channelId,
          meetingId: null,
          authorId: 'system',
          authorKind: 'system',
          role: 'system',
          content: CHAT_SEAT_CHANGED_CODE,
          meta: { chatSeatChanged: { seat } },
        });
      }
    })();

    if (change.changed) {
      this.deps.seats.emit(SEAT_CHANGED_EVENT, { channelId, seat });
      if (autoState === 'paused') {
        this.deps.resetAutoRun(channelId);
      }
    }
    return change;
  }
}
