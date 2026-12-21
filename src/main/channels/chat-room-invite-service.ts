/**
 * Invites registered AIs into an open chat room (spec 2026-10-20 7-2, 7-8,
 * 7-9; user decisions 3 and 4).
 *
 * Order of one invite:
 *   1. Every check (7-2). A refusal throws {@link ChatRoomInviteRejectedError}
 *      carrying a code, never a sentence; nothing is stored. The user's
 *      current model name counts as a taken name from the start (spec
 *      2026-10-22 user-nickname 4-5), so an AI sharing it is `name_in_use`.
 *   2. Every snapshot is built up front (same rule as room creation,
 *      `chat-room-member-snapshot.ts`), so a persona error stores nothing.
 *   3. One transaction (`MessageService.appendNotices`): read the join
 *      boundary B = global `MAX(messages.rowid)`, insert every member row with
 *      B, then store one notice per invitee. The notices therefore have
 *      rowids above B, so every member, the invitee included, reads its join
 *      notice (the one system row models read, spec 2026-10-22 7-1). Member
 *      rows and notices land or roll back together, and the notices are
 *      broadcast only after commit.
 *   4. Returns every member of the room after the invite, by sort order.
 */
import {
  isRoomMemberNameTaken,
  roomInviteRejectedMessage,
  type RoomInviteRejectionCode,
} from '../../shared/chat-room-invite-types';
import type { ChatRoomMember, CreateChatRoomParticipant } from '../../shared/chat-room-types';
import { CHAT_MEMBER_INVITED_CODE } from '../../shared/message-types';
import { CHAT_ROOM_MAX_PARTICIPANTS } from './chat-limits';
import { buildRoomMemberSnapshot } from './chat-room-member-snapshot';
import type { ChatRoomRepository } from './chat-room-repository';
import type { ChatRoomProfileLookup, ChatRoomProviderLookup } from './chat-room-service';
import type { AppendMessageInput, MessageService } from './message-service';
import type { RoomInputGuards } from './room-input-guards';

/** Author id of the stored invite notice (a system row, migration 005 trigger allows it). */
const INVITE_NOTICE_AUTHOR_ID = 'system';

export class ChatRoomInviteRejectedError extends Error {
  constructor(readonly code: RoomInviteRejectionCode, readonly channelId: string) {
    super(`${roomInviteRejectedMessage(code)} (channel ${channelId})`);
    this.name = 'ChatRoomInviteRejectedError';
  }
}

export class ChatRoomInviteService {
  constructor(
    private readonly repo: ChatRoomRepository,
    private readonly providers: ChatRoomProviderLookup,
    private readonly profiles: ChatRoomProfileLookup,
    private readonly messages: Pick<MessageService, 'appendNotices'>,
    /** The user's current model name (`readModelUserName`); read once per invite. */
    private readonly readUserName: () => string,
    private readonly guards: Pick<RoomInputGuards, 'assertNoGameOwner'>,
  ) {}

  invite(channelId: string, participants: CreateChatRoomParticipant[]): ChatRoomMember[] {
    if (participants.length === 0) throw new Error('Chat room invite requires at least one participant');
    const reject = (code: RoomInviteRejectionCode): never => {
      throw new ChatRoomInviteRejectedError(code, channelId);
    };

    const room = this.repo.get(channelId);
    if (!room) return reject('room_not_found');
    if (room.archivedAt !== null || room.readOnly) return reject('room_archived');
    this.guards.assertNoGameOwner(channelId);

    const existing = this.repo.listMembers(channelId);
    const memberIds = new Set(existing.map((member) => member.providerId));
    const takenNames = [this.readUserName(), ...existing.map((member) => member.displayName)];
    const chosen: Array<{ participant: CreateChatRoomParticipant; provider: { displayName: string } }> = [];
    for (const participant of participants) {
      if (memberIds.has(participant.providerId)) return reject('already_member');
      const provider = this.providers.get(participant.providerId);
      if (!provider) return reject('provider_unavailable');
      if (isRoomMemberNameTaken(provider.displayName, takenNames)) return reject('name_in_use');
      memberIds.add(participant.providerId);
      takenNames.push(provider.displayName);
      chosen.push({ participant, provider });
    }
    if (existing.length + chosen.length > CHAT_ROOM_MAX_PARTICIPANTS) return reject('too_many');

    const firstSortOrder = existing.reduce((max, member) => Math.max(max, member.sortOrder), -1) + 1;
    const snapshots = chosen.map(({ participant, provider }, index) => buildRoomMemberSnapshot({
      channelId,
      sortOrder: firstSortOrder + index,
      participant,
      provider,
      profile: this.profiles.getProfile(participant.providerId),
    }));
    const notices: AppendMessageInput[] = snapshots.map((snapshot) => ({
      channelId,
      meetingId: null,
      authorId: INVITE_NOTICE_AUTHOR_ID,
      authorKind: 'system',
      role: 'system',
      content: CHAT_MEMBER_INVITED_CODE,
      meta: { chatMemberInvited: { providerId: snapshot.providerId, displayName: snapshot.displayName } },
    }));

    const invitedAt = Date.now();
    this.messages.appendNotices(notices, () => {
      const joinedAfterMessageRowid = this.repo.maxMessageRowid();
      for (const snapshot of snapshots) {
        this.repo.insertMember(snapshot, { joinedAfterMessageRowid, invitedAt });
      }
    });
    return this.repo.listMembers(channelId);
  }
}
