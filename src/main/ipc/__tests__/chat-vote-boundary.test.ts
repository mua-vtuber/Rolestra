import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import type { ChatRoom } from '../../../shared/chat-room-types';
import { CURRENT_SCHEMA_VERSION, LIVE_IPC_CHANNELS } from '../../../shared/ipc-types';
import { v3ChannelSchemas } from '../../../shared/ipc-schemas';
import {
  CHAT_VOTE_QUESTION_MAX_CHARS, CHAT_VOTE_USER_REASON_MAX_CHARS,
} from '../../../shared/chat-vote-types';
import type { ChatVoteService } from '../../meetings/chat-vote-service';
import { setChatVoteServiceAccessor } from '../handlers/vote-handler';

const registered = vi.hoisted(() => new Map<string, (_event: unknown, envelope: unknown) => Promise<unknown>>());
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (_event: unknown, envelope: unknown) => Promise<unknown>) => {
      registered.set(channel, handler);
    },
    removeHandler: (channel: string) => registered.delete(channel),
  },
  app: { getPath: () => 'C:/temp' },
  dialog: {},
}));

import { registerIpcHandlers, unregisterIpcHandlers } from '../router';

const meta = {
  requestId: '550e8400-e29b-41d4-a716-446655440000',
  schemaVersion: CURRENT_SCHEMA_VERSION,
  timestamp: Date.now(),
};

function channel(id: string, kind: Channel['kind'], projectId: string | null = null, readOnly = false): Channel {
  return { id, kind, projectId, readOnly } as Channel;
}

const channelRows = new Map<string, Channel>([
  ['general', channel('general', 'system_general')],
  ['room', channel('room', 'user')],
  ['archived', channel('archived', 'user')],
  ['readonly', channel('readonly', 'user', null, true)],
  ['dm', channel('dm', 'dm')],
  ['project', channel('project', 'user', 'old-project')],
]);
const channels = { get: (id: string) => channelRows.get(id) ?? null };
const ROOMS = new Set(['room', 'archived', 'readonly']);
const rooms = { get: (id: string): ChatRoom | null => {
  const base = channelRows.get(id);
  return base && ROOMS.has(id) ? { ...base, isChatRoom: true, archivedAt: id === 'archived' ? 123 : null } : null;
} };
/** `<room>-q` / `<room>-p` name a question / proposal of that room. */
const roomOf = (id: string, suffix: string) => (id.endsWith(suffix) ? id.slice(0, -suffix.length) : null);
const service = {
  channelOfQuestion: vi.fn((id: string) => roomOf(id, '-q')),
  channelOfProposal: vi.fn((id: string) => roomOf(id, '-p')),
  listVotes: vi.fn((channelId: string) => [{ id: 'v', channelId }]),
  getVote: vi.fn((questionId: string) => ({ id: 'v', questionId })),
  openVote: vi.fn((input: { channelId: string }) => ({ id: 'v', channelId: input.channelId })),
  restartVote: vi.fn((questionId: string) => ({ id: 'v2', questionId })),
  submitUserBallot: vi.fn((input: { questionId: string }) => ({ id: 'v', questionId: input.questionId })),
  skipUserBallot: vi.fn((input: { questionId: string }) => ({ id: 'v', questionId: input.questionId })),
  sendResult: vi.fn((questionId: string) => ({ id: 'v', questionId, resultMessageId: 'm' })),
  listProposals: vi.fn((channelId: string) => [{ id: 'p', channelId }]),
  dismissProposal: vi.fn((proposalId: string) => ({ proposalId })),
};
const WRITE_METHODS = ['openVote', 'restartVote', 'submitUserBallot', 'skipUserBallot', 'sendResult',
  'dismissProposal'] as const;

function call(channelName: string, data: unknown): Promise<unknown> {
  const handler = registered.get(channelName);
  if (!handler) throw new Error(`IPC handler missing: ${channelName}`);
  return handler(null, { meta, data });
}

/** Every write channel, aimed at room `room`. */
const writes = (room: string): Array<[string, unknown]> => [
  ['vote:open', { channelId: room, question: 'Q?', participate: true, proposalId: null }],
  ['vote:restart', { questionId: `${room}-q` }],
  ['vote:submitBallot', { questionId: `${room}-q`, vote: 'oppose', reason: null }],
  ['vote:skipBallot', { questionId: `${room}-q` }],
  ['vote:sendResult', { questionId: `${room}-q` }],
  ['vote:dismissProposal', { proposalId: `${room}-p` }],
];
const reads = (room: string): Array<[string, unknown]> => [
  ['vote:list', { channelId: room }],
  ['vote:get', { questionId: `${room}-q` }],
  ['vote:listProposals', { channelId: room }],
];

describe('room vote IPC boundary (spec 2026-10-21 unified-vote 12-3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setChatVoteServiceAccessor(() => service as unknown as ChatVoteService);
    registerIpcHandlers(channels as never, service as never, rooms as never);
  });
  afterEach(() => {
    unregisterIpcHandlers();
    registered.clear();
    setChatVoteServiceAccessor(null);
  });

  it('registers the vote channels and no retired opinion channel anywhere', () => {
    expect([...registered.keys()].sort()).toEqual([...LIVE_IPC_CHANNELS].sort());
    for (const name of ['vote:list', 'vote:get', 'vote:open', 'vote:restart', 'vote:submitBallot',
      'vote:skipBallot', 'vote:sendResult', 'vote:listProposals', 'vote:dismissProposal']) {
      expect(registered.has(name)).toBe(true);
      expect(Object.hasOwn(v3ChannelSchemas, name)).toBe(true);
    }
    for (const name of ['opinion:postFromGeneral', 'opinion:listGeneralCards', 'opinion:toggleLightVote',
      'opinion:startVote', 'opinion:restartVote', 'opinion:getVote', 'opinion:sendVoteResult']) {
      expect(registered.has(name)).toBe(false);
      expect((LIVE_IPC_CHANNELS as readonly string[]).includes(name)).toBe(false);
      expect(Object.hasOwn(v3ChannelSchemas, name)).toBe(false);
    }
    expect((LIVE_IPC_CHANNELS as readonly string[]).some((name) => name.startsWith('opinion:'))).toBe(false);
  });

  it('allows every write and read in an open chat room', async () => {
    for (const [name, data] of [...writes('room'), ...reads('room')]) {
      await expect(call(name, data)).resolves.toHaveProperty('result');
    }
    expect(service.openVote).toHaveBeenCalledWith({ channelId: 'room', question: 'Q?', participate: true, proposalId: null });
    expect(service.submitUserBallot).toHaveBeenCalledWith({ questionId: 'room-q', vote: 'oppose', reason: null });
    expect(service.skipUserBallot).toHaveBeenCalledWith({ questionId: 'room-q' });
    expect(service.dismissProposal).toHaveBeenCalledWith('room-p');
  });

  it.each(['archived', 'readonly'])('rejects every write in an %s room but keeps its reads', async (room) => {
    for (const [name, data] of writes(room)) {
      await expect(call(name, data)).rejects.toThrow(`Chat room archived: ${room}`);
    }
    for (const method of WRITE_METHODS) expect(service[method]).not.toHaveBeenCalled();
    for (const [name, data] of reads(room)) {
      await expect(call(name, data)).resolves.toHaveProperty('result');
    }
  });

  it.each(['general', 'dm', 'project', 'missing'])('rejects every vote request for %s', async (room) => {
    for (const [name, data] of [...writes(room), ...reads(room)]) {
      await expect(call(name, data)).rejects.toThrow();
    }
    for (const method of [...WRITE_METHODS, 'listVotes', 'getVote', 'listProposals'] as const) {
      expect(service[method]).not.toHaveBeenCalled();
    }
  });

  it('applies the boundary of the room a question or proposal belongs to', async () => {
    // Nothing in these requests names a room: an archived room's question or
    // proposal stays archived even when the user is looking at an open room.
    await expect(call('vote:submitBallot', { questionId: 'archived-q', vote: 'agree', reason: null }))
      .rejects.toThrow('Chat room archived: archived');
    await expect(call('vote:dismissProposal', { proposalId: 'archived-p' }))
      .rejects.toThrow('Chat room archived: archived');
    await expect(call('vote:get', { questionId: 'unknown' })).rejects.toThrow('Chat vote not found: unknown');
    await expect(call('vote:dismissProposal', { proposalId: 'unknown' }))
      .rejects.toThrow('Vote proposal not found: unknown');
    expect(service.submitUserBallot).not.toHaveBeenCalled();
    expect(service.dismissProposal).not.toHaveBeenCalled();
    expect(service.getVote).not.toHaveBeenCalled();
  });

  it.each([
    ['an extra key on open', 'vote:open', { channelId: 'room', question: 'Q', participate: false, proposalId: null, extra: 1 }],
    ['a too long question', 'vote:open',
      { channelId: 'room', question: 'x'.repeat(CHAT_VOTE_QUESTION_MAX_CHARS + 1), participate: false, proposalId: null }],
    ['an empty question', 'vote:open', { channelId: 'room', question: '', participate: false, proposalId: null }],
    ['a non-boolean participate', 'vote:open', { channelId: 'room', question: 'Q', participate: 'yes', proposalId: null }],
    ['a missing proposal id key', 'vote:open', { channelId: 'room', question: 'Q', participate: false }],
    ['an empty proposal id', 'vote:open', { channelId: 'room', question: 'Q', participate: false, proposalId: '' }],
    ['a too long reason', 'vote:submitBallot',
      { questionId: 'room-q', vote: 'agree', reason: 'x'.repeat(CHAT_VOTE_USER_REASON_MAX_CHARS + 1) }],
    ['an empty reason', 'vote:submitBallot', { questionId: 'room-q', vote: 'agree', reason: '' }],
    ['an unknown choice', 'vote:submitBallot', { questionId: 'room-q', vote: 'yes', reason: null }],
    ['an extra key on a ballot', 'vote:submitBallot', { questionId: 'room-q', vote: 'agree', reason: null, user: 'x' }],
    ['an extra key on skip', 'vote:skipBallot', { questionId: 'room-q', vote: 'agree' }],
    ['a too long question id', 'vote:get', { questionId: 'x'.repeat(129) }],
    ['a numeric proposal id', 'vote:dismissProposal', { proposalId: 7 }],
    ['an extra key on list', 'vote:list', { channelId: 'room', limit: 3 }],
  ])('rejects %s before any service call', async (_label, name, data) => {
    await expect(call(name, data)).rejects.toThrow();
    for (const method of Object.keys(service) as Array<keyof typeof service>) {
      if (method !== 'channelOfQuestion' && method !== 'channelOfProposal') expect(service[method]).not.toHaveBeenCalled();
    }
  });

  it('accepts the longest question and reason', async () => {
    await expect(call('vote:open', { channelId: 'room', question: 'x'.repeat(CHAT_VOTE_QUESTION_MAX_CHARS),
      participate: false, proposalId: 'room-p' })).resolves.toHaveProperty('result');
    await expect(call('vote:submitBallot', { questionId: 'room-q', vote: 'abstain',
      reason: 'x'.repeat(CHAT_VOTE_USER_REASON_MAX_CHARS) })).resolves.toHaveProperty('result');
  });
});
