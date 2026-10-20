/**
 * No-leak proof for the invite join boundary (spec 2026-10-20 10-4, user
 * decision 4). Room members X and Y talk before AI LATE is invited: a user
 * public message, an AI public line, an AI-to-AI whisper and its reply, and a
 * pass row are stored. After the invite, none of it may reach LATE through any
 * model input (CLI first / delta / session-loss recovery, API history, whisper
 * reply turns, user whisper reply turns, vote context), while original members
 * keep their full view. Every "never appears" check first asserts that the
 * calls it inspects actually happened, so none can pass vacuously.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import { CHAT_MEMBER_INVITED_CODE } from '../../../shared/message-types';
import { asAbsolutePath } from '../../../shared/absolute-path';
import type { BaseProvider } from '../../providers/provider-interface';
import { ChatCliSessionMissingError } from '../../providers/cli/cli-provider';
import { ChatVoteRepository } from '../../meetings/chat-vote-repository';
import { ChatVoteService } from '../../meetings/chat-vote-service';
import { OpinionRepository } from '../../meetings/opinion-repository';
import { CHAT_HISTORY_LIMIT } from '../chat-limits';
import { CHAT_PASS_MODEL_LINE } from '../chat-whisper-output';
import {
  createChatRuntime, hintOf, modelFacingText, privateReply, publicReply, roomTurn, silentTurn,
  type ChatRuntime, type ModelCall, type ModelStep,
} from './chat-runtime-harness';

const opened: ChatRuntime[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const rt of opened.splice(0)) rt.close();
});

const marks = /PRE_JOIN_MARK_\d/;
type Kind = 'api' | 'cli';
const LATE_VIEWER = { kind: 'provider', providerId: 'late' } as const;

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

let roundNo = 0;
/** Scripts one public line per listed member for the next round. */
function scriptRound(rt: ChatRuntime, ids: string[]): void {
  roundNo += 1;
  for (const id of ids) rt.script(id, publicReply(`${id} line ${roundNo}`));
}

/** Asserts the calls happened and none of them carries a pre-join row. */
function expectNoPreJoinRows(calls: ModelCall[]): void {
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    const text = modelFacingText(call);
    expect(text).not.toMatch(marks);
    expect(text).not.toContain(CHAT_PASS_MODEL_LINE);
  }
}

const text = (call: ModelCall): string => modelFacingText(call);
const userRow = (room: Channel, content: string) => ({ channelId: room.id, meetingId: null,
  authorId: 'user', authorKind: 'user' as const, role: 'user' as const, content });

/**
 * X and Y converse before LATE exists in the room. Marks: 1 user public,
 * 2 X public, 3 X→Y whisper, 4 Y's whisper reply, 5 Y public; then a pass
 * round in which both stay silent. Asserts the setup stored every row.
 */
async function preJoinConversation(kind: Kind): Promise<{ rt: ChatRuntime; room: Channel }> {
  const rt = createChatRuntime({ [kind]: ['x', 'y', 'late'] });
  opened.push(rt);
  const room = rt.createRoom('Room', ['x', 'y']);
  rt.script('x', roomTurn('PRE_JOIN_MARK_2', [['y', 'PRE_JOIN_MARK_3']]), privateReply(null), silentTurn());
  rt.script('y', privateReply('PRE_JOIN_MARK_4'), publicReply('PRE_JOIN_MARK_5'), silentTurn());
  await rt.sendUser(room, 'PRE_JOIN_MARK_1');
  await rt.passTurn(room);
  const stored = rt.observer(room.id);
  for (const n of [1, 2, 3, 4, 5]) {
    expect(stored.some((m) => m.content === `PRE_JOIN_MARK_${n}`)).toBe(true);
  }
  expect(stored.filter((m) => m.visibility === 'whisper').map((m) => m.content))
    .toEqual(['PRE_JOIN_MARK_3', 'PRE_JOIN_MARK_4']);
  expect(stored.some((m) => m.meta?.chatPass !== undefined)).toBe(true);
  return { rt, room };
}

describe.each<Kind>(['cli', 'api'])('invited AI never receives pre-join rows (%s)', (kind) => {
  it('CLI first turn / API history of the first round after the invite', async () => {
    const { rt, room } = await preJoinConversation(kind);
    const before = rt.calls.length;
    rt.invite(room, ['late']);
    scriptRound(rt, ['x', 'y', 'late']);
    await rt.sendUser(room, 'POST_JOIN_HELLO');

    const lateCalls = rt.callsFor('late');
    expect(lateCalls).toHaveLength(1);
    if (kind === 'cli') expect(lateCalls[0]!.resumed).toBeNull();
    expectNoPreJoinRows(lateCalls);
    expect(text(lateCalls[0]!)).toContain('POST_JOIN_HELLO');
    // The round's earlier speakers reach LATE, so the input is not empty.
    expect(text(lateCalls[0]!)).toContain(`y line ${roundNo}`);

    const originals = rt.calls.slice(before).filter((call) => call.providerId !== 'late');
    expect(originals.map((call) => call.providerId)).toEqual(['x', 'y']);
    if (kind === 'api') {
      // The boundary applies to LATE only: X's full history still has the pre-join rows.
      expect(text(originals[0]!)).toContain('PRE_JOIN_MARK_1');
      expect(text(originals[0]!)).toContain('PRE_JOIN_MARK_3');
      expect(text(originals[0]!)).toContain(CHAT_PASS_MODEL_LINE);
    } else {
      // CLI X resumes its saved session and gets only the unseen delta.
      expect(originals[0]!.resumed).not.toBeNull();
    }
  });

  it('whisper reply turn when another AI whispers to the invited AI', async () => {
    const { rt, room } = await preJoinConversation(kind);
    rt.invite(room, ['late']);
    rt.script('x', roomTurn(null, [['late', 'X_TO_LATE']]), privateReply(null));
    rt.script('y', publicReply('y after whisper'));
    rt.script('late', privateReply('LATE_ANSWER'), publicReply('late public'));
    await rt.sendUser(room, 'POST_JOIN_HELLO');

    const lateCalls = rt.callsFor('late');
    expect(lateCalls).toHaveLength(2);
    const replyCall = lateCalls[0]!;
    expect(hintOf(replyCall)).toContain('Private reply to "X"');
    expectNoPreJoinRows(lateCalls);
    expect(text(replyCall)).toContain('X_TO_LATE');
    expect(rt.observer(room.id).some((m) => m.content === 'LATE_ANSWER')).toBe(true);
  });

  it('user whisper reply turn', async () => {
    const { rt, room } = await preJoinConversation(kind);
    rt.invite(room, ['late']);
    rt.script('late', privateReply('LATE_TO_USER'));
    await rt.sendWhisper(room, 'late', 'U_TO_LATE');

    const lateCalls = rt.callsFor('late');
    expect(lateCalls).toHaveLength(1);
    expectNoPreJoinRows(lateCalls);
    expect(text(lateCalls[0]!)).toContain('U_TO_LATE');
  });

  it('vote context: the invited AI gets no pre-join row while an original member still does', async () => {
    const { rt, room } = await preJoinConversation(kind);
    // The card comes from a pre-invite message (user decision 8); its proposal goes to everyone.
    rt.db.prepare(`INSERT INTO opinion(id, meeting_id, channel_id, kind, author_label, title, content, status,
      round, created_at, updated_at) VALUES ('op', NULL, ?, 'user-raised', 'user_1', 'Proposal', 'Body',
      'pending', 0, 1, 1)`).run(room.id);
    rt.invite(room, ['late']);
    scriptRound(rt, ['x', 'y', 'late']);
    await rt.sendUser(room, 'POST_JOIN_HELLO');

    const seenBy = new Map<string, string>();
    const votes = new ChatVoteService(
      new ChatVoteRepository(rt.db), new OpinionRepository(rt.db), rt.rooms, rt.messages,
      { get: (id: string) => rt.providers.get(id) },
      (provider: BaseProvider) => ({
        async *streamCompletion(messages: Array<{ content: string }>, persona: string) {
          seenBy.set(provider.id, [...messages.map((m) => m.content), persona].join('\n'));
          yield '{"opinion":"ok","vote":"agree"}';
        },
        cooldown: async () => undefined,
      }) as never,
      () => 'C:/chat-consensus', asAbsolutePath('C:/chat-cli-instructions', 'invite-boundary-secrecy'),
    );
    votes.startVote('op');
    await settleUntil(() => votes.getVote('op')?.status === 'completed');

    expect([...seenBy.keys()].sort()).toEqual(['late', 'x', 'y']);
    const late = seenBy.get('late')!;
    expect(late).not.toMatch(marks);
    expect(late).not.toContain(CHAT_PASS_MODEL_LINE);
    expect(late).toContain('POST_JOIN_HELLO');
    expect(late).toContain('Proposal: Proposal\nBody');
    expect(seenBy.get('x')).toMatch(/PRE_JOIN_MARK_1/);
    expect(seenBy.get('x')).toContain('POST_JOIN_HELLO');
    // The vote context is public only: no member gets the pre-join whisper.
    for (const seen of seenBy.values()) expect(seen).not.toContain('PRE_JOIN_MARK_3');
  });

  it('keeps the invite notice out of every model input', async () => {
    const { rt, room } = await preJoinConversation(kind);
    rt.invite(room, ['late']);
    const notice = rt.observer(room.id).find((m) => m.meta?.chatMemberInvited !== undefined);
    expect(notice).toMatchObject({ role: 'system', content: CHAT_MEMBER_INVITED_CODE });
    const before = rt.calls.length;
    rt.script('x', roomTurn('x public', [['late', 'X_TO_LATE']]), privateReply(null));
    rt.script('y', publicReply('y public'));
    rt.script('late', privateReply('LATE_ANSWER'), publicReply('late public'), privateReply('LATE_TO_USER'));
    await rt.sendUser(room, 'POST_JOIN_HELLO');
    await rt.sendWhisper(room, 'late', 'U_TO_LATE');

    const after = rt.calls.slice(before);
    expect(new Set(after.map((call) => call.providerId))).toEqual(new Set(['x', 'y', 'late']));
    expect(rt.calls.every((call) => !modelFacingText(call).includes(CHAT_MEMBER_INVITED_CODE))).toBe(true);
  });

  it('gives the invited AI no regular turn in a round whose source predates the invite, and no false failure notice',
    async () => {
      const { rt, room } = await preJoinConversation(kind);
      const source = rt.messages.append(userRow(room, 'ROUND_BEFORE_INVITE'));
      rt.invite(room, ['late']);
      scriptRound(rt, ['x', 'y']);
      await rt.responder.handle(source, room);
      expect(rt.publicReplies(room.id, 'y')).toContain(`y line ${roundNo}`);
      expect(rt.callsFor('late')).toHaveLength(0);
      expect(rt.notices(room.id)).toEqual([]);

      scriptRound(rt, ['x', 'y', 'late']);
      await rt.sendUser(room, 'ROUND_AFTER_INVITE');
      expect(rt.callsFor('late')).toHaveLength(1);
      expectNoPreJoinRows(rt.callsFor('late'));
      expect(text(rt.callsFor('late')[0]!)).toContain('ROUND_AFTER_INVITE');
      expect(text(rt.callsFor('late')[0]!)).not.toContain('ROUND_BEFORE_INVITE');
      expect(rt.notices(room.id)).toEqual([]);
    });

  it('drops a row stored in the same millisecond as the invite and keeps the next one', async () => {
    const { rt, room } = await preJoinConversation(kind);
    const now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    rt.messages.append(userRow(room, 'PRE_JOIN_MARK_9'));
    rt.invite(room, ['late']);
    rt.messages.append(userRow(room, 'SAME_MS_AFTER'));
    vi.restoreAllMocks();
    const stamped = rt.observer(room.id).filter((m) => m.createdAt === now).map((m) => m.content);
    expect(stamped).toEqual(['PRE_JOIN_MARK_9', CHAT_MEMBER_INVITED_CODE, 'SAME_MS_AFTER']);

    const rows = rt.messages.listByChannel(room.id, { limit: CHAT_HISTORY_LIMIT }, LATE_VIEWER)
      .map((m) => m.content);
    expect(rows).toContain('SAME_MS_AFTER');
    expect(rows.join('\n')).not.toMatch(marks);

    scriptRound(rt, ['x', 'y', 'late']);
    await rt.sendUser(room, 'POST_JOIN_HELLO');
    expectNoPreJoinRows(rt.callsFor('late'));
    expect(text(rt.callsFor('late')[0]!)).toContain('SAME_MS_AFTER');
  });
});

describe('invited AI never receives pre-join rows (cli sessions)', () => {
  it('CLI delta turn with a saved session', async () => {
    const { rt, room } = await preJoinConversation('cli');
    rt.invite(room, ['late']);
    scriptRound(rt, ['x', 'y', 'late']);
    await rt.sendUser(room, 'POST_JOIN_HELLO');
    scriptRound(rt, ['x', 'y', 'late']);
    await rt.sendUser(room, 'POST_JOIN_AGAIN');

    const lateCalls = rt.callsFor('late');
    expect(lateCalls.map((call) => call.resumed === null)).toEqual([true, false]);
    expectNoPreJoinRows(lateCalls);
    expect(text(lateCalls[1]!)).toContain('POST_JOIN_AGAIN');
  });

  it('CLI session-loss recovery', async () => {
    const { rt, room } = await preJoinConversation('cli');
    rt.invite(room, ['late']);
    scriptRound(rt, ['x', 'y', 'late']);
    await rt.sendUser(room, 'POST_JOIN_HELLO');
    scriptRound(rt, ['x', 'y', 'late']);
    await rt.sendUser(room, 'POST_JOIN_AGAIN');
    scriptRound(rt, ['x', 'y']);
    rt.script('late', sessionMissing(), publicReply('late recovered'));
    await rt.sendUser(room, 'POST_JOIN_THIRD');

    const lateCalls = rt.callsFor('late');
    // First input, delta, the failed resumed attempt, the recovery from recent history.
    expect(lateCalls.map((call) => call.resumed === null)).toEqual([true, false, false, true]);
    expectNoPreJoinRows(lateCalls);
    const recovery = text(lateCalls[3]!);
    expect(recovery).toContain('POST_JOIN_HELLO');
    expect(recovery).toContain('POST_JOIN_THIRD');
    expect(rt.publicReplies(room.id, 'late')).toContain('late recovered');
  });
});
