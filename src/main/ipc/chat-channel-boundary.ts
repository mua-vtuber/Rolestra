import type { ChannelService } from '../channels/channel-service';
import type { Channel } from '../../shared/channel-types';
import type { ChatRoom } from '../../shared/chat-room-types';

type ChannelLookup = Pick<ChannelService, 'get'>;
type RoomLookup = { get(channelId: string): ChatRoom | null };

/**
 * A chat conversation: a DM, or a projectless chat room (a 'user' channel
 * with a room row). Anything else — legacy general-channel rows included —
 * is "not found" (spec 2026-10-20 6-1, 6-3).
 */
export function requireChatChannel(
  channels: ChannelLookup,
  channelId: string,
  rooms?: RoomLookup,
): Channel {
  const channel = channels.get(channelId);
  if (!channel || (channel.kind !== 'dm' &&
    !(channel.kind === 'user' && channel.projectId === null && rooms?.get(channelId)))) {
    throw new Error(`Chat channel not found: ${channelId}`);
  }
  return rooms?.get(channelId) ?? channel;
}

/**
 * Votes and vote proposals live only in a projectless chat room; writes also
 * need it open (spec 2026-10-21 unified-vote §9).
 */
export function requireChatVoteChannel(
  channels: ChannelLookup,
  channelId: string,
  rooms?: RoomLookup,
  write = false,
): void {
  const channel = channels.get(channelId);
  const room = rooms?.get(channelId);
  if (!channel || channel.projectId !== null || channel.kind !== 'user' || !room) {
    throw new Error(`Chat channel not found: ${channelId}`);
  }
  if (write && (channel.readOnly || room.archivedAt != null)) {
    throw new Error(`Chat room archived: ${channelId}`);
  }
}

/**
 * channel:delete 가 지울 수 있는 채널: DM 만. 채팅방은 room:delete 를 쓰고,
 * 그 밖의 행(옛 일반 채널 행 포함)은 이 경로에서 "없는 채팅 채널" 이다.
 */
export function requireDeletableDm(channels: ChannelLookup, channelId: string): void {
  const channel = channels.get(channelId);
  if (!channel || channel.kind !== 'dm') throw new Error(`Chat channel not found: ${channelId}`);
}
