import { afterEach, describe, expect, it } from 'vitest';
import { asAbsolutePath } from '../../../shared/absolute-path';
import {
  CHAT_VOTE_RESULT_CODE,
  isChatVoteResultMessage,
  isUserVoteResultMessage,
  type Message,
} from '../../../shared/message-types';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import { isRowVisibleTo } from '../../channels/message-visibility';
import { ChatWhisperRoundRepository } from '../../channels/chat-whisper-round-repository';
import { RoundTriggerRegistry } from '../../channels/round-trigger';
import {
  createChatRuntime,
  publicReply,
  type ChatRuntime,
} from '../../channels/__tests__/chat-runtime-harness';
import type { BaseProvider } from '../../providers/provider-interface';
import type { Message as ProviderMessage } from '../../../shared/provider-types';
import { ChatVoteRepository } from '../chat-vote-repository';
import { ChatVoteService } from '../chat-vote-service';

const INSTRUCTIONS_DIR = asAbsolutePath('C:/chat-cli-instructions', 'chat-vote-spectator-test');

let runtime: ChatRuntime | null = null;
afterEach(() => {
  runtime?.close();
  runtime = null;
});

function setup(initialSeat: 'player' | 'spectator' = 'spectator') {
  const rt = runtime = createChatRuntime({ api: ['alice', 'bob'] });
  rt.setUserNickname('Mina');
  const room = rt.rooms.create({
    name: 'Vote Room',
    participants: [
      { providerId: 'alice', personaSource: 'default' },
      { providerId: 'bob', personaSource: 'default' },
    ],
    userSeat: initialSeat,
    progressionMode: 'manual',
    autoRoundLimit: null,
  });

  const votePrompts: Array<{ providerId: string; messages: ProviderMessage[] }> = [];
  const voteRepo = new ChatVoteRepository(rt.db);
  const claims = new ChatWhisperRoundRepository(rt.db);
  const enqueued: Promise<void>[] = [];
  const trigger = new RoundTriggerRegistry({
    seats: rt.seats,
    messages: rt.messages,
    channels: rt.channels,
    rooms: rt.rooms,
    claims,
    enqueuer: {
      enqueueRound: (ch, src, kind) => {
        const p = rt.responder.enqueueRound(ch, src, kind);
        enqueued.push(p);
        return p;
      },
      isRoundActive: (id) => rt.responder.isRoundActive(id),
    },
    probe: {
      isRoundActive: (id) => rt.responder.isRoundActive(id),
      hasUserWhisperReplyRunning: () => false,
      autoRunState: () => 'idle',
      hasRunningVote: (id) => voteRepo.hasRunningVote(id),
      hasPendingUserBallot: (id) => voteRepo.hasPendingUserBallot(id),
    },
    now: () => 1,
  });

  const votes = new ChatVoteService(
    voteRepo,
    rt.rooms,
    rt.messages,
    rt.readUserName,
    { get: (id: string) => rt.providers.get(id) },
    (provider: BaseProvider) => ({
      async *streamCompletion(messages: ProviderMessage[]) {
        votePrompts.push({ providerId: provider.id, messages });
        yield '{"opinion":"agreed","vote":"agree"}';
      },
      cooldown: async () => undefined,
    }) as never,
    () => 'C:/chat-consensus',
    INSTRUCTIONS_DIR,
    5000,
    {
      append: (input) => rt.messages.append(input),
      assertWritable: (channelId) => rt.rooms.assertAppendAllowed(channelId),
      startVoteResultRound: (channelId, messageId) => {
        trigger.startRound(channelId, { kind: 'vote_result', messageId });
      },
    },
    {
      assertNoGameOwner: (id) => trigger.assertNoGameOwner(id),
      assertUserCanSpeak: (id) => rt.seats.assertUserCanSpeak(id),
      assertUserCanVote: (id) => rt.seats.assertUserCanVote(id),
    },
    (channelId) => rt.seats.getEffectiveSeat(channelId, USER_SEAT_HOLDER),
  );

  const waitVoteDone = async (questionId: string) => {
    for (let i = 0; i < 200 && votes.getVote(questionId)?.status === 'running'; i += 1) {
      await new Promise((r) => setImmediate(r));
    }
  };

  return { rt, room, votes, voteRepo, votePrompts, trigger, enqueued, waitVoteDone };
}

describe('spectator votes — opened_seat and system vote results (spec 2026-12-10 §5-1, §4-3)', () => {
  it('stores opened_seat spectator and omits the user name line from a spectator-opened vote question', async () => {
    const { room, votes, voteRepo, votePrompts, waitVoteDone } = setup('spectator');
    const vote = votes.openVote({ channelId: room.id, question: 'Go north?', participate: false, proposalId: null });
    expect(voteRepo.openedSeatOf(vote.id)).toBe('spectator');
    await waitVoteDone(vote.questionId);

    expect(votePrompts).toHaveLength(2);
    for (const call of votePrompts) {
      const prompt = call.messages.at(-1)!.content;
      expect(prompt).toContain('Vote question: Go north?');
      expect(prompt).not.toContain('Mina');
      expect(prompt).not.toMatch(/human user/i);
    }
  });

  it('keeps the question prompt after the user switches seat', async () => {
    const { rt, room, votes, votePrompts, waitVoteDone } = setup('spectator');
    const vote = votes.openVote({ channelId: room.id, question: 'Hold line?', participate: false, proposalId: null });
    // Switch seat immediately while vote is queued/running
    rt.seats.writeSeat(room.id, USER_SEAT_HOLDER, 'player');
    await waitVoteDone(vote.questionId);

    for (const call of votePrompts) {
      expect(call.messages.at(-1)!.content).not.toContain('Mina');
      expect(call.messages.at(-1)!.content).not.toMatch(/human user/i);
    }
  });

  it('vote:restart carries opened_seat over even after the user switches seat', async () => {
    const { rt, room, votes, voteRepo, votePrompts, waitVoteDone } = setup('spectator');
    const vote = votes.openVote({ channelId: room.id, question: 'Retry?', participate: false, proposalId: null });
    votes.interruptChannel(room.id);
    rt.seats.writeSeat(room.id, USER_SEAT_HOLDER, 'player');
    votePrompts.length = 0;

    const restarted = votes.restartVote(vote.questionId);
    expect(voteRepo.openedSeatOf(restarted.id)).toBe('spectator');
    await waitVoteDone(restarted.questionId);

    expect(votePrompts).toHaveLength(2);
    for (const call of votePrompts) {
      expect(call.messages.at(-1)!.content).not.toContain('Mina');
      expect(call.messages.at(-1)!.content).not.toMatch(/human user/i);
    }
  });

  it('stores a spectator vote result as a system row without user wording and starts a round from it', async () => {
    const { rt, room, votes, enqueued, waitVoteDone } = setup('spectator');
    const vote = votes.openVote({ channelId: room.id, question: 'Build bridge?', participate: false, proposalId: null });
    await waitVoteDone(vote.questionId);

    rt.script('alice', publicReply('Bridge it is!'));
    rt.script('bob', publicReply('I agree.'));
    const sent = votes.sendResult(vote.questionId);
    expect(sent.resultMessageId).not.toBeNull();
    await Promise.all(enqueued);

    const resultRow = rt.messages.get(sent.resultMessageId!)!;
    expect(resultRow.role).toBe('system');
    expect(resultRow.authorKind).toBe('system');
    expect(resultRow.authorId).toBe('system');
    expect(resultRow.content).toBe(CHAT_VOTE_RESULT_CODE);
    expect(rt.roundStatus(resultRow.id)).toBe('finished');

    // Model input sees the spectator wording without "The user shared"
    const aliceInput = rt.callsFor('alice')[0]!.messages.map((m) => m.content).join('\n');
    expect(aliceInput).toContain('[Room notice] The final vote result for proposal "Build bridge?" was shared.');
    expect(aliceInput).not.toContain('The user shared');

    // A user-player screen sees the spectator vote result row
    expect(isRowVisibleTo({ kind: 'user-player' }, {
      role: resultRow.role,
      authorKind: resultRow.authorKind,
      authorId: resultRow.authorId,
      visibility: resultRow.visibility ?? 'public',
      whisperRecipientKind: null,
      content: resultRow.content,
      meta: resultRow.meta,
    })).toBe(true);
  });

  it('keeps the player vote result as a user public row and rejects a second delivery in both shapes', async () => {
    const { rt, room, votes, waitVoteDone } = setup('player');
    const vote = votes.openVote({ channelId: room.id, question: 'Stay?', participate: false, proposalId: null });
    await waitVoteDone(vote.questionId);

    const sent = votes.sendResult(vote.questionId);
    const resultRow = rt.messages.get(sent.resultMessageId!)!;
    expect(resultRow.role).toBe('user');
    expect(resultRow.authorKind).toBe('user');
    expect(resultRow.authorId).toBe('user');

    // Trigger 037 rejects a second delivery even if attempted in system shape
    expect(() => rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_VOTE_RESULT_CODE,
      meta: resultRow.meta,
    })).toThrow();
  });

  it('rejects a second delivery for a spectator vote result in user shape through trigger 037', async () => {
    const { rt, room, votes, enqueued, waitVoteDone } = setup('spectator');
    const vote = votes.openVote({ channelId: room.id, question: 'Move?', participate: false, proposalId: null });
    await waitVoteDone(vote.questionId);

    rt.script('alice', publicReply('ok'));
    rt.script('bob', publicReply('ok'));
    const sent = votes.sendResult(vote.questionId);
    await Promise.all(enqueued);
    const resultRow = rt.messages.get(sent.resultMessageId!)!;

    expect(() => rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user',
      content: CHAT_VOTE_RESULT_CODE,
      meta: resultRow.meta,
    })).toThrow();
  });

  it('isChatVoteResultMessage accepts both shapes and isUserVoteResultMessage only the user shape', () => {
    const meta = {
      chatVoteResult: { voteId: 'v1', title: 'Q?', counts: { agree: 1, oppose: 0, abstain: 0, failed: 0 } },
    };
    const userRow: Pick<Message, 'authorKind' | 'role' | 'meta'> = { authorKind: 'user', role: 'user', meta };
    const systemRow: Pick<Message, 'authorKind' | 'role' | 'meta'> = { authorKind: 'system', role: 'system', meta };
    const memberRow: Pick<Message, 'authorKind' | 'role' | 'meta'> = { authorKind: 'member', role: 'assistant', meta };

    expect(isChatVoteResultMessage(userRow)).toBe(true);
    expect(isChatVoteResultMessage(systemRow)).toBe(true);
    expect(isChatVoteResultMessage(memberRow)).toBe(false);

    expect(isUserVoteResultMessage(userRow)).toBe(true);
    expect(isUserVoteResultMessage(systemRow)).toBe(false);
    expect(isUserVoteResultMessage(memberRow)).toBe(false);
  });
});
