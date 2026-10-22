import { describe, expect, it } from 'vitest';

import { isActiveConversation, landingConversation } from '../landing-conversation';
import { chatChannelForTest } from '../../../../test-utils/channel-fixture';
import type { Channel } from '../../../../shared/channel-types';
import type { ChannelSummary } from '../../../../shared/channel-summary-types';

const retiredGeneral = chatChannelForTest({
  id: 'general', projectId: null, name: '일반', kind: 'system_general', readOnly: false, createdAt: 1,
});
const room = (id: string, archivedAt: number | null = null): Channel => chatChannelForTest({
  id, projectId: null, name: id, kind: 'user', isChatRoom: true,
  readOnly: archivedAt !== null, archivedAt, createdAt: 1,
});
const summary = (channelId: string, lastActivityAt: number): ChannelSummary => ({
  channelId, kind: 'room', name: channelId, archivedAt: null, participants: [],
  lastMessage: null, lastActivityAt, unreadCount: 0,
});

describe('isActiveConversation', () => {
  it('counts unarchived rooms only', () => {
    expect(isActiveConversation(room('a'))).toBe(true);
    expect(isActiveConversation(room('old', 5))).toBe(false);
    expect(isActiveConversation(chatChannelForTest({
      id: 'plain', projectId: null, name: 'not a room', kind: 'user', readOnly: false, createdAt: 1,
    }))).toBe(false);
  });

  it('never treats a system_general row as a conversation', () => {
    expect(isActiveConversation(retiredGeneral)).toBe(false);
    expect(isActiveConversation({ ...retiredGeneral, isChatRoom: undefined } as Channel)).toBe(false);
  });
});

describe('landingConversation (spec 2026-10-08 F1)', () => {
  it('1: waits while the channel lists are not loaded', () => {
    expect(landingConversation({ channels: null, summaries: [], legacyChannelId: 'a' }))
      .toEqual({ kind: 'wait' });
  });

  it('2: restores a legacy selection that still exists', () => {
    expect(landingConversation({
      channels: [room('a')], summaries: null, legacyChannelId: 'a',
    })).toEqual({ kind: 'open', channelId: 'a' });
  });

  it('3: ignores a legacy selection that is gone and opens the most recent room', () => {
    expect(landingConversation({
      channels: [room('a'), room('b')], summaries: [summary('a', 1), summary('b', 2)], legacyChannelId: 'gone',
    })).toEqual({ kind: 'open', channelId: 'b' });
  });

  it('4: says none when there is no active room', () => {
    expect(landingConversation({ channels: [], summaries: null, legacyChannelId: null }))
      .toEqual({ kind: 'none' });
    expect(landingConversation({
      channels: [room('old', 5)], summaries: [summary('old', 9)], legacyChannelId: null,
    })).toEqual({ kind: 'none' });
  });

  it('5: waits for the summaries when active rooms exist', () => {
    expect(landingConversation({
      channels: [room('a')], summaries: null, legacyChannelId: null,
    })).toEqual({ kind: 'wait' });
  });

  it('6: opens the most recent active room, like the top of the chat list', () => {
    expect(landingConversation({
      channels: [room('a'), room('b'), room('old', 5)],
      summaries: [summary('a', 10), summary('b', 20), summary('old', 99)], legacyChannelId: null,
    })).toEqual({ kind: 'open', channelId: 'b' });
  });

  it('7: waits when an active room has no summary yet', () => {
    expect(landingConversation({
      channels: [room('new')], summaries: [], legacyChannelId: null,
    })).toEqual({ kind: 'wait' });
  });

  it('8: does not open a leftover system_general row', () => {
    expect(landingConversation({
      channels: [retiredGeneral], summaries: [summary('general', 9)], legacyChannelId: null,
    })).toEqual({ kind: 'none' });
  });
});
