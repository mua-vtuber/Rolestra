import type { ChannelService } from '../channels/channel-service';
import type { Channel } from '../../shared/channel-types';
import type { ChatRoomRecord } from '../../shared/chat-room-types';

type ChannelLookup = Pick<ChannelService, 'get'>;
type RoomLookup = { get(channelId: string): ChatRoomRecord | null };

/**
 * A chat conversation: a projectless chat room (a 'user' channel with a room
 * row). Anything else — legacy general-channel rows included — is "not
 * found" (spec 2026-10-20 6-1, 6-3; DMs are gone, spec 2026-10-22).
 */
export function requireChatChannel(
  channels: ChannelLookup,
  channelId: string,
  rooms?: RoomLookup,
): Channel {
  const channel = channels.get(channelId);
  const room = rooms?.get(channelId);
  if (!channel || channel.kind !== 'user' || channel.projectId !== null || !room) {
    throw new Error(`Chat channel not found: ${channelId}`);
  }
  return room;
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
