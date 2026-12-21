/**
 * Spectator manual round advance (`chat:advance-round`, spec §1-3, §1-5).
 */
import { USER_SEAT_HOLDER } from '../../shared/room-seat-types';
import type { ChatRoomService } from './chat-room-service';
import type { RoomActivityProbe } from './room-activity-probe';
import type { RoomContextQueries } from './room-context-queries';
import { RoomControlRejectedError } from './room-control-errors';
import type { RoomOptionsService } from './room-options-service';
import type { RoomSeatService } from './room-seat-service';
import { ADVANCE_ROUND_SEATS, type RoundTriggerRegistry } from './round-trigger';

export interface ChatAdvanceRoundServiceDeps {
  rooms: Pick<ChatRoomService, 'get'>;
  seats: Pick<RoomSeatService, 'getEffectiveSeat'>;
  options: Pick<RoomOptionsService, 'getOptions'>;
  trigger: Pick<RoundTriggerRegistry, 'assertNoGameOwner' | 'startRound'>;
  probe: Pick<RoomActivityProbe, 'isRoundActive'>;
  context: Pick<RoomContextQueries, 'hasModelVisibleRow'>;
  roundMembers: (channelId: string) => number;
}

export class ChatAdvanceRoundService {
  constructor(private readonly deps: ChatAdvanceRoundServiceDeps) {}

  advance(channelId: string): { sourceMessageId: string } {
    const room = this.deps.rooms.get(channelId);
    if (!room) throw new RoomControlRejectedError('room_not_found', channelId);
    if (room.archivedAt !== null) throw new RoomControlRejectedError('room_archived', channelId);

    this.deps.trigger.assertNoGameOwner(channelId);

    const seat = this.deps.seats.getEffectiveSeat(channelId, USER_SEAT_HOLDER);
    if (!(ADVANCE_ROUND_SEATS as readonly string[]).includes(seat)) {
      throw new RoomControlRejectedError('seat_not_allowed', channelId);
    }

    const opts = this.deps.options.getOptions(channelId);
    if (opts.progressionMode === 'auto') {
      throw new RoomControlRejectedError('progression_is_auto', channelId);
    }

    if (this.deps.probe.isRoundActive(channelId)) {
      throw new RoomControlRejectedError('round_running', channelId);
    }

    if (!this.deps.context.hasModelVisibleRow(channelId)) {
      throw new RoomControlRejectedError('round_no_context', channelId);
    }

    if (this.deps.roundMembers(channelId) === 0) {
      throw new RoomControlRejectedError('no_participants', channelId);
    }

    return this.deps.trigger.startRound(channelId, { kind: 'advance' });
  }
}
