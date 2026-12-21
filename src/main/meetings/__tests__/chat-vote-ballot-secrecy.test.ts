/**
 * The user's vote ballot never reaches a model (spec 2026-10-21 unified-vote
 * 5-7, user decision 6), and this change leaves existing room CLI sessions
 * alone (spec §7). Real rooms, messages, responder and CLI session
 * coordinator; only model calls are scripted. Every "never appears" check
 * first asserts that the calls it inspects happened.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import { asAbsolutePath } from '../../../shared/absolute-path';
import type { BaseProvider } from '../../providers/provider-interface';
import { ChatCliSessionMissingError } from '../../providers/cli/cli-provider';
import { ChatVoteRepository } from '../chat-vote-repository';
import { ChatVoteService } from '../chat-vote-service';
import {
  createChatRuntime, modelFacingText, publicReply, type ChatRuntime, type ModelStep,
} from '../../channels/__tests__/chat-runtime-harness';

const opened: ChatRuntime[] = [];
afterEach(() => { for (const rt of opened.splice(0)) rt.close(); });

const MARK = 'USER-BALLOT-SECRET-7f3a';
/** The response format line of every vote call names all three choices; it is not a ballot. */
const FORMAT_CHOICES = 'agree|oppose|abstain';

const sessionMissing = (): ModelStep => async function* () {
  yield* [];
  throw new ChatCliSessionMissingError('session pruned');
};

async function settleUntil(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 500 && !condition(); attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (!condition()) throw new Error('Condition not reached');
}

interface VoteCall { providerId: string; text: string }

function voteRoom() {
  const rt = createChatRuntime({ api: ['a1', 'a2'], cli: ['c1'] });
  opened.push(rt);
  const room = rt.createRoom('Room', ['a1', 'c1', 'a2']);
  const voteCalls: VoteCall[] = [];
  const holds = new Map<string, Promise<void>>();
  const votes = new ChatVoteService(new ChatVoteRepository(rt.db), rt.rooms, rt.messages, rt.readUserName,
    { get: (id: string) => rt.providers.get(id) },
    (provider: BaseProvider) => ({
      async *streamCompletion(messages: Array<{ content: string }>, persona: string) {
        voteCalls.push({ providerId: provider.id, text: [...messages.map((m) => m.content), persona].join('\n') });
        await holds.get(provider.id);
        yield '{"opinion":"fine","vote":"agree"}';
      },
      cooldown: async () => undefined,
    }) as never,
    () => 'C:/chat-consensus', asAbsolutePath('C:/chat-cli-instructions', 'vote ballot secrecy'),
    undefined,
    {
      append: (input) => rt.messages.append(input),
      assertWritable: (channelId) => rt.rooms.assertAppendAllowed(channelId),
      startVoteResultRound: () => undefined,
    },
    { assertNoGameOwner: () => undefined, assertUserCanSpeak: () => undefined, assertUserCanVote: () => undefined },
  );
  const hold = (providerId: string) => {
    let release!: () => void;
    holds.set(providerId, new Promise<void>((done) => { release = done; }));
    return () => { holds.delete(providerId); release(); };
  };
  const scriptRound = (label: string, c1: ModelStep[] = [publicReply(`c1 ${label}`)]) => {
    rt.script('a1', publicReply(`a1 ${label}`));
    rt.script('c1', ...c1);
    rt.script('a2', publicReply(`a2 ${label}`));
  };
  return { rt, room, votes, voteCalls, hold, scriptRound };
}

const roomText = (rt: ChatRuntime, from: number) => rt.calls.slice(from).map((call) => modelFacingText(call));

describe('user ballot secrecy (spec 2026-10-21 unified-vote 5-7)', () => {
  it('keeps the ballot and its reason out of every model input before and after the result', async () => {
    const { rt, room, votes, voteCalls, hold, scriptRound } = voteRoom();
    const release = hold('a1');
    const vote = votes.openVote({ channelId: room.id, question: 'Adopt plan B?', participate: true, proposalId: null });
    await settleUntil(() => voteCalls.length === 1);
    votes.submitUserBallot({ questionId: vote.questionId, vote: 'oppose', reason: `I object ${MARK}` });
    release();
    await settleUntil(() => votes.getVote(vote.questionId)?.status === 'completed');
    // The rest of the same vote ran after the ballot was stored.
    expect(voteCalls.map((call) => call.providerId)).toEqual(['a1', 'c1', 'a2']);

    // Next room round: CLI first input for c1, API history for a1 and a2.
    scriptRound('two');
    await rt.sendUser(room, 'after the vote');
    expect(rt.callsFor('c1')).toHaveLength(1);
    expect(rt.callsFor('c1')[0]!.resumed).toBeNull();
    expect(rt.callsFor('a1')).toHaveLength(1);

    const beforeResult = { room: rt.calls.length, vote: voteCalls.length };
    for (const text of [...roomText(rt, 0), ...voteCalls.map((call) => call.text)]) {
      expect(text).not.toContain(MARK);
      expect(text.replaceAll(FORMAT_CHOICES, '')).not.toMatch(/oppose/i);
    }

    // The result goes out with counts only; the round it starts is a CLI delta for c1.
    const sent = votes.sendResult(vote.questionId);
    const resultRow = rt.observer(room.id).find((message) => message.id === sent.resultMessageId)!;
    scriptRound('three');
    await rt.startRound(room as Channel, resultRow, 'vote_result');
    expect(rt.callsFor('c1')[1]!.resumed).not.toBeNull();
    const tally = 'Final tally — agree: 3; oppose: 1; abstain: 0; unanswered: 0.';
    expect(modelFacingText(rt.callsFor('a1')[1]!)).toContain(tally);
    expect(modelFacingText(rt.callsFor('c1')[1]!)).toContain(tally);

    // CLI session-loss recovery reads recent history again.
    scriptRound('four', [sessionMissing(), publicReply('c1 recovered')]);
    await rt.sendUser(room, 'third message');
    expect(rt.callsFor('c1')).toHaveLength(4);
    expect(modelFacingText(rt.callsFor('c1')[3]!)).toContain('after the vote');

    // The next vote reads the room again, result row included.
    const next = votes.openVote({ channelId: room.id, question: 'Next?', participate: false, proposalId: null });
    await settleUntil(() => votes.getVote(next.questionId)?.status === 'completed');
    expect(voteCalls).toHaveLength(6);
    expect(voteCalls.slice(3).every((call) => call.text.includes(tally))).toBe(true);

    expect(rt.calls.length).toBeGreaterThan(beforeResult.room);
    for (const text of [...roomText(rt, 0), ...voteCalls.map((call) => call.text)]) {
      expect(text).not.toContain(MARK);
      expect(text).not.toContain('I object');
    }
    // After the result only the tally names a choice.
    for (const text of [...roomText(rt, beforeResult.room), ...voteCalls.slice(beforeResult.vote).map((call) => call.text)]) {
      expect(text.replaceAll(FORMAT_CHOICES, '').replaceAll(tally, '')).not.toMatch(/oppose/i);
    }
    // The ballot is no message: no stored row carries it.
    expect(JSON.stringify(rt.observer(room.id))).not.toContain(MARK);
    expect(votes.getVote(vote.questionId)?.userBallot).toEqual({ status: 'submitted', vote: 'oppose', reason: `I object ${MARK}` });
  });
});

describe('room CLI session fingerprint (spec 2026-10-21 unified-vote §7)', () => {
  it('stays the value it had before the change, so existing CLI sessions are kept', async () => {
    const rt = createChatRuntime({ cli: ['c1', 'c2'] });
    opened.push(rt);
    const room = rt.createRoom('Room', ['c1', 'c2']);
    rt.script('c1', publicReply('one'));
    rt.script('c2', publicReply('two'));
    await rt.sendUser(room, 'hello');
    // Updated once for spec 2026-12-10 §5-4 (moving the user whisper sentence
    // from `roomOutputPersona` to per-turn `turnPresenceLines`); seat changes
    // and vote hints stay outside the fingerprint.
    expect(rt.db.prepare('SELECT provider_id, context_fingerprint FROM cli_chat_sessions ORDER BY provider_id').all())
      .toEqual([
        { provider_id: 'c1', context_fingerprint: 'eb011438055ca78a1df5e58fc404622d319ae360ed9efc16f0593a9ab0269b11' },
        { provider_id: 'c2', context_fingerprint: 'acfa945bfd0b4a0761f2566dbe03fbc88615af114beb93972b4e05d2ec149265' },
      ]);
  });
});
