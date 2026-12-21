/**
 * Spectator narration posting (`room:post-narration`, spec
 * `docs/specs/2026-12-10-participant-spectator-mode.md` §1-4).
 *
 * Stores a model-visible `narration` system row and triggers a round from it
 * (queuing behind any running round instead of rejecting). Never logs the
 * narration body — only channelId and code-point length.
 */
import { CHAT_NARRATION_CODE } from '../../shared/message-types';
import { validateNarrationText } from '../../shared/room-narration-types';
import { USER_SEAT_HOLDER } from '../../shared/room-seat-types';
import { tryGetLogger } from '../log/logger-accessor';
import type { ChatRoomService } from './chat-room-service';
import type { MessageService } from './message-service';
import { RoomControlRejectedError } from './room-control-errors';
import type { RoomSeatService } from './room-seat-service';
import type { RoundTriggerRegistry } from './round-trigger';

export interface NarrationServiceDeps {
  rooms: Pick<ChatRoomService, 'get'>;
  seats: Pick<RoomSeatService, 'getEffectiveSeat'>;
  messages: Pick<MessageService, 'append'>;
  trigger: Pick<RoundTriggerRegistry, 'assertNoGameOwner' | 'startRound'>;
}

export class NarrationService {
  constructor(private readonly deps: NarrationServiceDeps) {}

  post(channelId: string, text: string): { messageId: string } {
    const room = this.deps.rooms.get(channelId);
    if (!room) throw new RoomControlRejectedError('room_not_found', channelId);
    if (room.archivedAt !== null || room.readOnly) {
      throw new RoomControlRejectedError('room_archived', channelId);
    }
    this.deps.trigger.assertNoGameOwner(channelId);
    if (this.deps.seats.getEffectiveSeat(channelId, USER_SEAT_HOLDER) !== 'spectator') {
      throw new RoomControlRejectedError('seat_not_allowed', channelId);
    }
    const validated = validateNarrationText(text);
    if (!validated.ok) {
      throw new RoomControlRejectedError('narration_invalid', channelId);
    }

    const saved = this.deps.messages.append({
      channelId,
      meetingId: null,
      authorId: 'system',
      authorKind: 'system',
      role: 'system',
      content: CHAT_NARRATION_CODE,
      meta: { chatNarration: { text: validated.value } },
    });

    tryGetLogger()?.info({
      component: 'narration-service',
      action: 'posted',
      result: 'success',
      metadata: { channelId, length: [...validated.value].length },
    });

    this.deps.trigger.startRound(channelId, { kind: 'narration', messageId: saved.id });
    return { messageId: saved.id };
  }
}
