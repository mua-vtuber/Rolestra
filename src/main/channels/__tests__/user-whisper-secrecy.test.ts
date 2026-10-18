/**
 * No-leak proof for user whispers (spec 2026-10-18 12-2). A room has AI X, AI
 * Y and the user U. U whispers to X, X replies to U, and X whispers to U from
 * a round turn. None of it may reach Y in any model input (API history, CLI
 * first input, CLI delta, CLI session-loss recovery, vote context), and Y's
 * input must look exactly as it would in the same conversation without any
 * user whisper. X keeps all of it. Observer notices reach no model at all.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import { asAbsolutePath } from '../../../shared/absolute-path';
import type { BaseProvider } from '../../providers/provider-interface';
import { ChatCliSessionMissingError } from '../../providers/cli/cli-provider';
import { ChatVoteRepository } from '../../meetings/chat-vote-repository';
import { ChatVoteService } from '../../meetings/chat-vote-service';
import { OpinionRepository } from '../../meetings/opinion-repository';
import { CHAT_HISTORY_LIMIT } from '../chat-limits';
import { participantAlias } from '../participant-alias';
import {
  createChatRuntime, hang, hintOf, modelFacingText, privateReply, publicReply, reply, silentTurn,
  whisperToUser, type ChatRuntime, type ModelCall, type ModelStep,
} from './chat-runtime-harness';

const opened: ChatRuntime[] = [];
afterEach(() => { for (const rt of opened.splice(0)) rt.close(); });

const SECRETS = ['SECRET_U_TO_X', 'SECRET_X_REPLY', 'SECRET_X_TO_U'];
const NOTICE_CODES = ['user_whisper_passed', 'invalid_response', 'reply_interrupted'];
type Kind = 'api' | 'cli';

async function settleUntil(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 500 && !condition(); attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (!condition()) throw new Error('Condition not reached');
}

const sessionMissing = (): ModelStep => async function* () {
  yield* [];
  throw new ChatCliSessionMissingError('session pruned');
};

interface Conversation { rt: ChatRuntime; room: Channel }

/**
 * Three rounds in one room. With `userWhispers`, X whispers to U in round 1,
 * then U whispers to X and X replies before round 2; without, X stays silent
 * in round 1 and nothing private happens. In round 3 Y's CLI session is gone
 * and Y recovers from the recent visible history (CLI only).
 */
async function converse(kind: Kind, userWhispers: boolean): Promise<Conversation> {
  const rt = createChatRuntime({ [kind]: ['x', 'y'] });
  opened.push(rt);
  const room = rt.createRoom('Room', ['x', 'y']);
  rt.script('x', userWhispers ? whisperToUser('SECRET_X_TO_U') : silentTurn());
  rt.script('y', publicReply('y one'));
  await rt.sendUser(room, 'hello');
  if (userWhispers) {
    rt.script('x', privateReply('SECRET_X_REPLY'));
    await rt.sendWhisper(room, 'x', 'SECRET_U_TO_X');
  }
  rt.script('x', publicReply('x two'), publicReply('x three'));
  rt.script('y', publicReply('y two'));
  await rt.sendUser(room, 'again');
  if (kind === 'cli') rt.script('y', sessionMissing(), publicReply('y three'));
  else rt.script('y', publicReply('y three'));
  await rt.sendUser(room, 'third');
  return { rt, room };
}

/** Replaces the room's opaque aliases, which differ per room id, by stable names. */
function normalize({ room }: Conversation, text: string): string {
  return ['x', 'y', 'user'].reduce((out, id) => out.replaceAll(participantAlias(room.id, id), `<alias:${id}>`), text);
}

const roundCalls = (c: Conversation, providerId: string): ModelCall[] => c.rt.callsFor(providerId);
const inputOf = (c: Conversation, call: ModelCall): string[] => call.messages.map((m) => normalize(c, m.content));

function expectNoPrivateText(text: string): void {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  expect(text).not.toContain('[Private');
}

describe('user whispers stay out of the other AI input', () => {
  it('keeps U→X, X→U reply and X→U whispers out of Y API history and in X history', async () => {
    const withWhispers = await converse('api', true);
    const without = await converse('api', false);

    const yCalls = roundCalls(withWhispers, 'y');
    expect(yCalls).toHaveLength(3);
    for (const call of yCalls) expectNoPrivateText(modelFacingText(call));
    expect(yCalls.map((call) => inputOf(withWhispers, call)))
      .toEqual(roundCalls(without, 'y').map((call) => inputOf(without, call)));

    const xRoundTwo = withWhispers.rt.callsFor('x').find((call) =>
      call.messages.some((m) => m.content.includes('again')))!;
    const xInput = xRoundTwo.messages.map((m) => m.content).join('\n');
    expect(xInput).toContain('[Private "X" → "User"]\nSECRET_X_TO_U');
    expect(xInput).toContain('[Private "User" → "X"]\nSECRET_U_TO_X');
    expect(xInput).toContain('[Private "X" → "User"]\nSECRET_X_REPLY');
  });

  it('keeps them out of Y CLI first input, delta input and session-loss recovery input', async () => {
    const withWhispers = await converse('cli', true);
    const without = await converse('cli', false);

    const yCalls = roundCalls(withWhispers, 'y');
    // First input, delta, the failed resumed attempt, the recovery from recent history.
    expect(yCalls.map((call) => call.resumed === null)).toEqual([true, false, false, true]);
    for (const call of yCalls) expectNoPrivateText(modelFacingText(call));
    expect(yCalls.map((call) => inputOf(withWhispers, call)))
      .toEqual(roundCalls(without, 'y').map((call) => inputOf(without, call)));
    // The recovery input is the recent visible history, with nothing private in it.
    expect(yCalls[3]!.messages.map((m) => m.content).join('\n')).toContain('x two');
  });

  it.each<Kind>(['api', 'cli'])(
    'gives Y the same room-turn hint and output schema with and without a user whisper, character for character (%s)',
    async (kind) => {
      const withWhispers = await converse(kind, true);
      const without = await converse(kind, false);
      const shape = (c: Conversation): Array<[string, string]> => roundCalls(c, 'y').map((call) => [
        normalize(c, hintOf(call) ?? ''), normalize(c, JSON.stringify(call.options?.structuredOutput ?? null)),
      ]);

      expect(shape(withWhispers)).toEqual(shape(without));
      expect(shape(withWhispers)[0]![0]).toContain('Room turn:');
    });

  it.each<Kind>(['api', 'cli'])(
    'keeps user_whisper_passed, reply failures and reply_interrupted notices out of every model input, X included (%s)',
    async (kind) => {
      const rt = createChatRuntime({ [kind]: ['x', 'y'] });
      opened.push(rt);
      const room = rt.createRoom('Room', ['x', 'y']);
      rt.script('x', privateReply(null), reply('not json'), hang());
      await rt.sendWhisper(room, 'x', 'Q1');
      await rt.sendWhisper(room, 'x', 'Q2');
      rt.whispers.send({ channelId: room.id, recipientProviderId: 'x', content: 'Q3' });
      await settleUntil(() => rt.callsFor('x').length === 3);
      rt.restart();
      expect(rt.silences(room.id)).toEqual(['user_whisper_passed:x']);
      expect(rt.notices(room.id)).toEqual(['invalid_response', 'reply_interrupted']);
      const before = rt.calls.length;

      rt.script('x', publicReply('x after'), privateReply('fine'));
      rt.script('y', publicReply('y after'));
      await rt.sendUser(room, 'after');
      await rt.sendWhisper(room, 'x', 'Q4');

      const later = rt.calls.slice(before);
      expect(later.map((call) => call.providerId)).toEqual(['x', 'y', 'x']);
      for (const call of rt.calls) {
        const text = modelFacingText(call);
        for (const code of NOTICE_CODES) expect(text).not.toContain(code);
      }
    });

  it('never points Y CLI checkpoint at a user whisper row', async () => {
    const rt = createChatRuntime({ cli: ['x', 'y'] });
    opened.push(rt);
    const room = rt.createRoom('Room', ['x', 'y']);
    const checkpointOf = (providerId: string): string | undefined => (rt.db.prepare(
      'SELECT last_message_id AS id FROM cli_chat_sessions WHERE channel_id = ? AND provider_id = ?',
    ).get(room.id, providerId) as { id: string } | undefined)?.id;
    const visibilityOf = (id: string | undefined): unknown =>
      rt.db.prepare('SELECT visibility FROM messages WHERE id = ?').get(id);

    // X's whisper to the user is the newest row when Y's turn starts.
    rt.script('x', whisperToUser('SECRET_X_TO_U'));
    rt.script('y', publicReply('y one'));
    await rt.sendUser(room, 'hello');
    const hello = rt.observer(room.id).find((m) => m.content === 'hello')!;
    expect(checkpointOf('y')).toBe(hello.id);

    rt.script('x', privateReply('SECRET_X_REPLY'), silentTurn());
    await rt.sendWhisper(room, 'x', 'SECRET_U_TO_X');
    rt.script('y', publicReply('y two'));
    await rt.sendUser(room, 'again');
    expect(visibilityOf(checkpointOf('y'))).toEqual({ visibility: 'public' });
    expect(checkpointOf('y')).toBe(rt.observer(room.id).find((m) => m.content === 'again')!.id);
  });

  it('leaves user whispers out of the vote context (public viewer, recent 50)', async () => {
    const voteInputs = async (userWhispers: boolean): Promise<string[][]> => {
      const c = await converse('api', userWhispers);
      const { rt, room } = c;
      rt.db.prepare(`INSERT INTO opinion(id, meeting_id, channel_id, kind, author_label, title, content, status,
        round, created_at, updated_at) VALUES ('op', NULL, ?, 'user-raised', 'user_1', 'Proposal', 'Body',
        'pending', 0, 1, 1)`).run(room.id);
      const seen: Array<{ providerId: string; messages: string[] }> = [];
      const votes = new ChatVoteService(
        new ChatVoteRepository(rt.db), new OpinionRepository(rt.db), rt.rooms, rt.messages,
        { get: (id: string) => rt.providers.get(id) },
        (provider: BaseProvider) => ({
          async *streamCompletion(messages: Array<{ content: string }>) {
            seen.push({ providerId: provider.id, messages: messages.map((m) => normalize(c, m.content)) });
            yield '{"opinion":"ok","vote":"agree"}';
          },
          cooldown: async () => undefined,
        }) as never,
        () => 'C:/chat-consensus', asAbsolutePath('C:/chat-cli-instructions', 'user-whisper-secrecy'),
      );
      votes.startVote('op');
      await settleUntil(() => votes.getVote('op')?.status === 'completed');
      expect(rt.messages.listByChannel(room.id, { limit: CHAT_HISTORY_LIMIT }, { kind: 'public' })
        .filter((m) => m.visibility === 'whisper')).toEqual([]);
      expect(seen.map((item) => item.providerId)).toEqual(['x', 'y']);
      for (const item of seen) expectNoPrivateText(item.messages.join('\n'));
      expect(seen[0]!.messages).toContain('[Speaker: "User"]\nhello');
      return seen.map((item) => item.messages);
    };

    expect(await voteInputs(true)).toEqual(await voteInputs(false));
  });
});

describe('the whispered AI keeps the exchange', () => {
  it('lets X remember the exchange in its next round turn', async () => {
    const { rt } = await converse('api', true);
    const xNext = rt.callsFor('x').find((call) => call.messages.some((m) => m.content.includes('again')))!;
    const input = xNext.messages.map((m) => m.content).join('\n');

    expect(input).toContain('[Speaker: "User"]\n[Private "User" → "X"]\nSECRET_U_TO_X');
    expect(input).toContain('[Speaker: "X"]\n[Private "X" → "User"]\nSECRET_X_REPLY');
  });

  it('hands X the whisper in its CLI reply call, which its next round turn resumes', async () => {
    const { rt } = await converse('cli', true);
    const [, replyCall, nextTurn] = rt.callsFor('x');

    expect(replyCall!.messages.map((m) => m.content).join('\n'))
      .toContain('[Speaker: "User"]\n[Private "User" → "X"]\nSECRET_U_TO_X');
    expect(nextTurn!.resumed).not.toBeNull();
    expect(nextTurn!.messages.map((m) => m.content).join('\n')).toContain('again');
  });
});
