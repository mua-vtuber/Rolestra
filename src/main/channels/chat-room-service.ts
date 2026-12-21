import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { tryGetLogger } from '../log/logger-accessor';
import type { ChatRoomMember, ChatRoomRecord, CreateChatRoomInput } from '../../shared/chat-room-types';
import type { Channel } from '../../shared/channel-types';
import type { MemberProfile } from '../../shared/member-profile-types';
import { catalogDefaultForNullRole } from '../../shared/permission-set-types';
import { roomOptionsFromColumns } from '../../shared/room-options-types';
import { USER_SEAT_HOLDER } from '../../shared/room-seat-types';
import { CHAT_ROOM_MAX_PARTICIPANTS } from './chat-limits';
import { buildRoomMemberSnapshot } from './chat-room-member-snapshot';
import { ChannelRepository } from './channel-repository';
import { ChatRoomRepository } from './chat-room-repository';
import { RoomOptionsError } from './room-control-errors';
import type { RoomSeatService } from './room-seat-service';

export interface ChatRoomProviderLookup {
  get(id: string): { displayName: string } | undefined;
}

export interface ChatRoomProfileLookup {
  getProfile(providerId: string): MemberProfile;
}

export class ChatRoomService extends EventEmitter {
  constructor(
    private readonly repo: ChatRoomRepository,
    private readonly channels: ChannelRepository,
    private readonly providers: ChatRoomProviderLookup,
    private readonly profiles: ChatRoomProfileLookup,
    private readonly seats?: Pick<RoomSeatService, 'insertInitialSeat'>,
  ) { super(); }

  create(input: CreateChatRoomInput): ChatRoomRecord {
    const name = input.name.trim();
    if (!name || name.length > 200) throw new Error('Invalid chat room name');
    if (input.participants.length < 1 || input.participants.length > CHAT_ROOM_MAX_PARTICIPANTS) {
      throw new Error(`Chat room requires 1 to ${CHAT_ROOM_MAX_PARTICIPANTS} participants`);
    }
    const ids = input.participants.map((part) => part.providerId);
    if (new Set(ids).size !== ids.length) throw new Error('Duplicate chat room participant');
    const validatedOptions = roomOptionsFromColumns({
      whisperVisibility: 'visible',
      progressionMode: input.progressionMode,
      autoRoundLimit: input.autoRoundLimit,
    });
    if (!validatedOptions) throw new RoomOptionsError('new');
    if (!this.seats) throw new Error('ChatRoomService: seat writer is required for room creation');

    const id = randomUUID();
    const createdAt = Date.now();
    const members: Array<Omit<ChatRoomMember, 'invitedAt'>> = input.participants.map((participant, sortOrder) => {
      const provider = this.providers.get(participant.providerId);
      if (!provider) throw new Error(`Chat room provider not found: ${participant.providerId}`);
      const profile = this.profiles.getProfile(participant.providerId);
      return buildRoomMemberSnapshot({ channelId: id, sortOrder, participant, provider, profile });
    });
    const channel: Channel = {
      id, projectId: null, name, kind: 'user', readOnly: false, createdAt,
      role: null, purpose: null, handoffMode: 'check', maxRounds: null,
      permissions: catalogDefaultForNullRole(),
    };
    const seatWriter = this.seats;
    this.repo.transaction(() => {
      this.channels.insert(channel);
      this.repo.insert(id, createdAt, {
        whisperVisibility: 'visible',
        progressionMode: validatedOptions.progressionMode,
        autoRoundLimit: validatedOptions.progressionMode === 'auto' ? validatedOptions.autoRoundLimit : null,
      });
      for (const member of members) this.repo.insertMember(member, null);
      seatWriter.insertInitialSeat(id, USER_SEAT_HOLDER, input.userSeat);
    });
    return { ...channel, isChatRoom: true, archivedAt: null };
  }

  get(channelId: string): ChatRoomRecord | null { return this.repo.get(channelId); }
  list(): ChatRoomRecord[] { return this.repo.list(); }
  listIds(): string[] { return this.repo.listIds(); }
  archivedStates(channelIds: readonly string[]): Map<string, boolean> {
    return this.repo.listArchivedStates(channelIds);
  }

  listMembers(channelId: string): ChatRoomMember[] {
    if (!this.repo.get(channelId)) throw new Error(`Chat room not found: ${channelId}`);
    return this.repo.listMembers(channelId);
  }

  /** Regular-turn members of one round (spec 2026-10-20 7-5); see the repository method. */
  listRoundMembers(channelId: string, sourceMessageId: string): ChatRoomMember[] {
    if (!this.repo.get(channelId)) throw new Error(`Chat room not found: ${channelId}`);
    return this.repo.listRoundMembers(channelId, sourceMessageId);
  }

  getEffectivePersona(channelId: string, providerId: string): string {
    const member = this.listMembers(channelId).find((item) => item.providerId === providerId);
    if (!member) throw new Error(`Chat room participant not found: ${providerId}`);
    return member.effectivePersona;
  }

  assertActive(channelId: string): void {
    const room = this.get(channelId);
    if (!room) throw new Error(`Chat room not found: ${channelId}`);
    if (room.archivedAt !== null) throw new Error(`Chat room archived: ${channelId}`);
  }

  /** No-op for legacy channels; invoked synchronously just before every INSERT. */
  assertAppendAllowed(channelId: string): void {
    const room = this.get(channelId);
    if (room && room.archivedAt !== null) {
      throw new Error(`Chat room archived: ${channelId}`);
    }
  }

  private notifyClosed(channelId: string): void {
    try {
      this.emit('closed', { channelId });
    } catch (error) {
      // The database transition already committed; a listener cannot undo
      // it. console.warn does not persist in the packaged app — route
      // through the project logger so the failure stays observable.
      tryGetLogger()?.error({
        component: 'chat-room', action: 'close-listener', result: 'failure',
        metadata: { channelId, error: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  private notifyViewerChanged(channelId: string): void {
    try {
      this.emit('viewer-changed', { channelId });
    } catch (error) {
      tryGetLogger()?.error({
        component: 'chat-room', action: 'viewer-changed-listener', result: 'failure',
        metadata: { channelId, error: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  archive(channelId: string): ChatRoomRecord {
    this.assertActive(channelId);
    const wasHidden = this.repo.getOptionColumns(channelId)?.whisperVisibility === 'hidden';
    this.repo.transaction(() => this.repo.setArchived(channelId, Date.now()));
    this.notifyClosed(channelId);
    if (wasHidden) this.notifyViewerChanged(channelId);
    const archived = this.get(channelId);
    if (!archived) throw new Error(`Chat room not found after archive: ${channelId}`);
    return archived;
  }

  delete(channelId: string): void {
    const room = this.get(channelId);
    if (!room) throw new Error(`Chat room not found: ${channelId}`);
    if (room.archivedAt === null) throw new Error('Archive chat room before deletion');
    this.repo.transaction(() => this.repo.delete(channelId));
    this.notifyClosed(channelId);
  }
}
