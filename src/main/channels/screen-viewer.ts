/**
 * Decides the screen viewer (`observer` vs `user-player`) for a chat room
 * (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §3-2).
 *
 * Screen visibility depends ONLY on the room's `whisperVisibility` option and
 * whether the room is archived — never on the user's current seat. An archived
 * room always uses `observer` so the user can review past whispers after closing.
 */
import type { MessageViewer } from '../../shared/message-types';
import type { WhisperVisibility } from '../../shared/room-options-types';
import type { ChatRoomService } from './chat-room-service';
import { RoomControlRejectedError } from './room-control-errors';
import type { RoomOptionsService } from './room-options-service';

export interface ScreenViewerInput {
  archived: boolean;
  whisperVisibility: WhisperVisibility;
}

export type ScreenViewerKind = 'observer' | 'user-player';

export function screenViewerForKind(kind: ScreenViewerKind): MessageViewer {
  return kind === 'observer' ? { kind: 'observer' } : { kind: 'user-player' };
}

export function decideScreenViewer(input: ScreenViewerInput): MessageViewer {
  if (input.archived) return screenViewerForKind('observer');
  return screenViewerForKind(input.whisperVisibility === 'hidden' ? 'user-player' : 'observer');
}

export interface ScreenViewerResolverDeps {
  options: Pick<RoomOptionsService, 'getOptions' | 'listOptions'>;
  rooms: Pick<ChatRoomService, 'get' | 'archivedStates'> & { listIds?: () => string[] };
}

export class ScreenViewerResolver {
  constructor(private readonly deps: ScreenViewerResolverDeps) {}

  resolveScreenViewer(channelId: string): MessageViewer {
    const room = this.deps.rooms.get(channelId);
    if (!room) throw new RoomControlRejectedError('room_not_found', channelId);
    const options = this.deps.options.getOptions(channelId);
    return decideScreenViewer({
      archived: room.archivedAt !== null,
      whisperVisibility: options.whisperVisibility,
    });
  }

  resolveScreenViewers(channelIds: readonly string[]): Map<string, MessageViewer> {
    const unique = [...new Set(channelIds)];
    if (unique.length === 0) return new Map();
    const archivedMap = this.deps.rooms.archivedStates(unique);
    for (const channelId of unique) {
      if (!archivedMap.has(channelId)) {
        throw new RoomControlRejectedError('room_not_found', channelId);
      }
    }
    const optionsMap = this.deps.options.listOptions(unique);
    const result = new Map<string, MessageViewer>();
    for (const channelId of unique) {
      const archived = archivedMap.get(channelId);
      const options = optionsMap.get(channelId);
      if (archived === undefined || !options) throw new RoomControlRejectedError('room_not_found', channelId);
      result.set(channelId, decideScreenViewer({
        archived,
        whisperVisibility: options.whisperVisibility,
      }));
    }
    return result;
  }

  resolveAllChatRoomViewers(): Map<string, MessageViewer> {
    if (!this.deps.rooms.listIds) {
      throw new Error('ScreenViewerResolver: rooms.listIds is required for resolveAllChatRoomViewers');
    }
    return this.resolveScreenViewers(this.deps.rooms.listIds());
  }
}
