import { describe, expect, it } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import type { ChatRoomRecord } from '../../../shared/chat-room-types';
import { requireChatChannel, requireChatVoteChannel } from '../chat-channel-boundary';

const channels = new Map<string, Channel>([
  ['general', { id: 'general', kind: 'system_general', projectId: null } as Channel],
  ['dm', { id: 'dm', kind: 'dm', projectId: null } as unknown as Channel],
  ['room', { id: 'room', kind: 'user', projectId: null, readOnly: false } as Channel],
  ['work', { id: 'work', kind: 'user', projectId: 'legacy-project' } as Channel],
]);
const lookup = { get: (id: string) => channels.get(id) ?? null };
const rooms = {
  get: (id: string): ChatRoomRecord | null => (id === 'room' ? { ...channels.get('room')!, isChatRoom: true, archivedAt: null } : null),
};

describe('live chat IPC channel boundary', () => {
  it('allows projectless chat rooms', () => {
    expect(requireChatChannel(lookup, 'room', rooms)).toMatchObject({ id: 'room', isChatRoom: true });
    expect(() => requireChatVoteChannel(lookup, 'room', rooms, true)).not.toThrow();
  });

  it('rejects a system_general row as a chat conversation', () => {
    expect(() => requireChatChannel(lookup, 'general')).toThrow('Chat channel not found: general');
    expect(() => requireChatChannel(lookup, 'general', rooms)).toThrow('Chat channel not found: general');
    expect(() => requireChatVoteChannel(lookup, 'general', rooms)).toThrow('Chat channel not found: general');
  });

  it('rejects archived work channels, room rows without a room record and missing IDs', () => {
    expect(() => requireChatChannel(lookup, 'work')).toThrow();
    expect(() => requireChatChannel(lookup, 'room')).toThrow('Chat channel not found: room');
    expect(() => requireChatChannel(lookup, 'missing')).toThrow();
    expect(() => requireChatVoteChannel(lookup, 'dm', rooms)).toThrow('Chat channel not found: dm');
  });

  it('rejects a leftover DM row (spec 2026-10-22 dm-removal)', () => {
    expect(() => requireChatChannel(lookup, 'dm')).toThrow('Chat channel not found: dm');
    expect(() => requireChatChannel(lookup, 'dm', rooms)).toThrow('Chat channel not found: dm');
  });
});
