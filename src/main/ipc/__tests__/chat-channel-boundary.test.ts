import { describe, expect, it } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import type { ChatRoom } from '../../../shared/chat-room-types';
import {
  requireChatChannel,
  requireChatOpinionChannel,
  requireDeletableDm,
} from '../chat-channel-boundary';

const channels = new Map<string, Channel>([
  ['general', { id: 'general', kind: 'system_general', projectId: null } as Channel],
  ['dm', { id: 'dm', kind: 'dm', projectId: null } as Channel],
  ['room', { id: 'room', kind: 'user', projectId: null, readOnly: false } as Channel],
  ['work', { id: 'work', kind: 'user', projectId: 'legacy-project' } as Channel],
]);
const lookup = { get: (id: string) => channels.get(id) ?? null };
const rooms = {
  get: (id: string): ChatRoom | null => (id === 'room' ? { ...channels.get('room')!, isChatRoom: true, archivedAt: null } : null),
};

describe('live chat IPC channel boundary', () => {
  it('allows DMs and projectless chat rooms', () => {
    expect(requireChatChannel(lookup, 'dm').kind).toBe('dm');
    expect(requireChatChannel(lookup, 'room', rooms)).toMatchObject({ id: 'room', isChatRoom: true });
    expect(() => requireChatOpinionChannel(lookup, 'room', rooms, true)).not.toThrow();
  });

  it('rejects a system_general row as a chat conversation', () => {
    expect(() => requireChatChannel(lookup, 'general')).toThrow('Chat channel not found: general');
    expect(() => requireChatChannel(lookup, 'general', rooms)).toThrow('Chat channel not found: general');
    expect(() => requireChatOpinionChannel(lookup, 'general', rooms)).toThrow('Chat channel not found: general');
    expect(() => requireDeletableDm(lookup, 'general')).toThrow();
  });

  it('rejects archived work channels, room rows without a room record and missing IDs', () => {
    expect(() => requireChatChannel(lookup, 'work')).toThrow();
    expect(() => requireChatChannel(lookup, 'room')).toThrow('Chat channel not found: room');
    expect(() => requireChatChannel(lookup, 'missing')).toThrow();
    expect(() => requireChatOpinionChannel(lookup, 'dm', rooms)).toThrow('Chat channel not found: dm');
  });

  it('lets channel:delete take a DM only', () => {
    expect(() => requireDeletableDm(lookup, 'dm')).not.toThrow();
    // Rooms are deleted through room:delete.
    expect(() => requireDeletableDm(lookup, 'room')).toThrow('Chat channel not found: room');
    expect(() => requireDeletableDm(lookup, 'work')).toThrow('Chat channel not found: work');
    expect(() => requireDeletableDm(lookup, 'missing')).toThrow('Chat channel not found: missing');
  });
});
