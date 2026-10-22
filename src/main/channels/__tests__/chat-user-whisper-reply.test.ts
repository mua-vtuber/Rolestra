/**
 * The reply call a user whisper starts (spec 2026-10-18 8-3, 8-4, 8-6): the
 * recipient answers only the user or declines, outside the round queue, and
 * closing the room cuts it off without a notice.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import { CHAT_RESPONSE_TIMEOUT_MS } from '../chat-limits';
import { userWhisperReplyHint } from '../chat-whisper-output';
import {
  createChatRuntime, emptyReply, hang, hintOf, privateReply, publicReply, reply, silentTurn,
  type ChatRuntime, type ModelStep,
} from './chat-runtime-harness';
import { MODEL_USER_DEFAULT_NAME } from '../../../shared/user-profile-types';
import { withUserNameHint } from '../../user-profile/turn-user-name';

/** The reply call's hint: the user-whisper hint plus the user-name line (spec 2026-10-22 6-3). */
const USER_WHISPER_HINT = withUserNameHint(userWhisperReplyHint(), MODEL_USER_DEFAULT_NAME);

let runtime: ChatRuntime | null = null;
afterEach(() => {
  vi.useRealTimers();
  runtime?.close();
  runtime = null;
});

type RuntimeKind = 'api' | 'cli';
const make = (kind: RuntimeKind, ids: string[]): ChatRuntime => {
  runtime = createChatRuntime({ [kind]: ids });
  return runtime;
};

async function settleUntil(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 500 && !condition(); attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (!condition()) throw new Error('Condition not reached');
}

/** A step that waits for `release()` before yielding `step`'s output. */
function gated(step: ModelStep): { step: ModelStep; release: () => void } {
  let release: () => void = () => { throw new Error('Gate not reached'); };
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return { step: async function* (call) { await gate; yield* step(call); }, release: () => release() };
}

const failingProvider = (): ModelStep => async function* () {
  yield* [];
  throw new Error('provider went away');
};

const latestWhisperId = (rt: ChatRuntime, channel: Channel): string => {
  const row = rt.observer(channel.id).filter((m) => m.visibility === 'whisper' && m.authorId === 'user').at(-1);
  if (!row) throw new Error('No user whisper stored');
  return row.id;
};

describe.each<RuntimeKind>(['api', 'cli'])('user whisper reply call (%s)', (kind) => {
  it('stores the AI reply at position 2 and marks the reply finished', async () => {
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', privateReply('ANSWER'));

    const whisper = await rt.sendWhisper(room, 'x', 'Q');

    expect(rt.observer(room.id).at(-1)).toMatchObject({ authorId: 'x', content: 'ANSWER',
      whisper: { recipientId: 'user', recipientKind: 'user', replyToMessageId: whisper.id, threadSeq: 2 } });
    expect(rt.userReplies.status(whisper.id)).toBe('finished');
    expect(hintOf(rt.callsFor('x')[0])).toBe(USER_WHISPER_HINT);
    expect(rt.notices(room.id)).toEqual([]);
  });

  it('stores a user_whisper_passed notice every time the AI declines', async () => {
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', privateReply(null), privateReply(null));

    const first = await rt.sendWhisper(room, 'x', 'Q1');
    const second = await rt.sendWhisper(room, 'x', 'Q2');

    expect(rt.silences(room.id)).toEqual(['user_whisper_passed:x', 'user_whisper_passed:x']);
    const notice = rt.observer(room.id).at(-1);
    expect(notice).toMatchObject({ meetingId: null, authorKind: 'member', role: 'system', visibility: 'public',
      content: 'user_whisper_passed', meta: { chatSilence: { code: 'user_whisper_passed', speakerName: 'X' } } });
    expect(rt.userReplies.status(first.id)).toBe('finished');
    expect(rt.userReplies.status(second.id)).toBe('finished');
  });

  it.each<[string, () => ModelStep, string]>([
    ['invalid output', () => reply('not json'), 'invalid_response'],
    ['an empty response', () => emptyReply(), 'invalid_response'],
    ['a provider failure', () => failingProvider(), 'provider_error'],
    ['a timeout', () => hang(), 'timeout'],
  ])('stores a failure notice with its cause for %s and does not retry', async (_label, step, code) => {
    if (code === 'timeout') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', step());

    const pending = rt.sendWhisper(room, 'x', 'Q');
    if (code === 'timeout') {
      await settleUntil(() => rt.callsFor('x').length === 1);
      await vi.advanceTimersByTimeAsync(CHAT_RESPONSE_TIMEOUT_MS);
    }
    const whisper = await pending;

    expect(rt.notices(room.id)).toEqual([code]);
    expect(rt.observer(room.id).at(-1)).toMatchObject({ authorId: 'x', meta: { chatError: code } });
    expect(rt.callsFor('x')).toHaveLength(1);
    expect(rt.userReplies.status(whisper.id)).toBe('finished');
  });

  it('stores recipient_unavailable when the AI left the room before its reply was stored', async () => {
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', async function* (call) {
      rt.db.prepare('DELETE FROM chat_room_members WHERE channel_id = ? AND provider_id = ?').run(room.id, 'x');
      yield* privateReply('too late')(call);
    });

    const whisper = await rt.sendWhisper(room, 'x', 'Q');

    expect(rt.observer(room.id).filter((m) => m.authorId === 'x' && m.visibility === 'whisper')).toEqual([]);
    expect(rt.observer(room.id).at(-1)).toMatchObject({ authorId: 'x', meta: { chatError: 'recipient_unavailable' } });
    expect(rt.userReplies.status(whisper.id)).toBe('finished');
  });

  it('ends without a notice when the room closes during the reply and marks it interrupted', async () => {
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', hang());

    const pending = rt.sendWhisper(room, 'x', 'Q');
    const whisperId = latestWhisperId(rt, room);
    await settleUntil(() => rt.callsFor('x').length === 1);
    rt.rooms.archive(room.id);
    await pending;

    expect(rt.notices(room.id)).toEqual([]);
    expect(rt.userReplies.status(whisperId)).toBe('interrupted');
    expect(rt.callsFor('x')[0]?.signal?.aborted).toBe(true);
  });

  it('does not enter the round queue: hasActiveRound stays false and no round signal is emitted', async () => {
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    const held = gated(privateReply('ANSWER'));
    rt.script('x', held.step);

    const pending = rt.sendWhisper(room, 'x', 'Q');
    await settleUntil(() => rt.callsFor('x').length === 1);
    expect(rt.responder.hasActiveRound(room.id)).toBe(false);
    expect(rt.responder.activeRoundChannelIds()).toEqual([]);
    held.release();
    await pending;

    expect(rt.timeline(room.id).filter((step) => step.startsWith('round:'))).toEqual([]);
    expect(rt.activity.every((event) => event.kind === 'user_whisper')).toBe(true);
  });

  it('runs a reply beside a running round turn and archiving aborts both and reports idle for both', async () => {
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', hang());
    rt.script('y', hang());

    const round = rt.sendUser(room, 'hi');
    await settleUntil(() => rt.callsFor('x').length === 1);
    const replyPromise = rt.sendWhisper(room, 'y', 'Q');
    // API calls run at once; a CLI reply waits behind x's turn on the shared CLI queue.
    await settleUntil(() => kind === 'api'
      ? rt.callsFor('y').length === 1
      : rt.activity.some((event) => event.providerId === 'y' && event.phase === 'queued'));
    rt.rooms.archive(room.id);
    await Promise.all([round, replyPromise]);

    const idles = rt.activity.filter((e) => e.phase === 'idle');
    expect(idles).toHaveLength(2);
    expect(new Set(idles.map((e) => e.callId)).size).toBe(2);
    expect(rt.callsFor('x')[0]?.signal?.aborted).toBe(true);
    if (kind === 'api') expect(rt.callsFor('y')[0]?.signal?.aborted).toBe(true);
    else expect(rt.callsFor('y')).toEqual([]);
    expect(rt.notices(room.id)).toEqual([]);
  });

  it('waits for running replies in shutdown before closing CLI sessions', async () => {
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', hang());
    const order: string[] = [];
    const coordinatorShutdown = rt.coordinator.shutdown.bind(rt.coordinator);
    vi.spyOn(rt.coordinator, 'shutdown').mockImplementation(async () => {
      order.push('coordinator-shutdown');
      await coordinatorShutdown();
    });

    const pending = rt.sendWhisper(room, 'x', 'Q').then((message) => { order.push('reply-settled'); return message; });
    const whisperId = latestWhisperId(rt, room);
    await settleUntil(() => rt.callsFor('x').length === 1);
    await rt.responder.shutdown();
    await pending;

    expect(order).toEqual(['reply-settled', 'coordinator-shutdown']);
    expect(rt.callsFor('x')[0]?.signal?.aborted).toBe(true);
    // Shutdown leaves the state alone; the next start interrupts it (spec 8-6).
    expect(rt.userReplies.status(whisperId)).toBe('running');
    expect(rt.notices(room.id)).toEqual([]);
  });
});

/**
 * Every row the reply call ends with is written in one transaction with the
 * `finished` state (F22): when the state write fails, the row rolls back, so
 * a crash between them cannot leave the row plus a later `reply_interrupted`.
 * The failed write is simulated once; the retried failure notice then lands.
 */
describe.each<RuntimeKind>(['api', 'cli'])('user whisper reply state atomicity (%s)', (kind) => {
  const failFinishOnce = (rt: ChatRuntime): void => {
    vi.spyOn(rt.userReplies, 'finish').mockImplementationOnce(() => { throw new Error('state write failed'); });
  };

  it('rolls the AI reply row back when its finished state cannot be written', async () => {
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', privateReply('ANSWER'));
    failFinishOnce(rt);

    const whisper = await rt.sendWhisper(room, 'x', 'Q');

    expect(rt.observer(room.id).filter((m) => m.authorId === 'x' && m.visibility === 'whisper')).toEqual([]);
    expect(rt.notices(room.id)).toEqual(['provider_error']);
    expect(rt.userReplies.status(whisper.id)).toBe('finished');
  });

  it('rolls the user_whisper_passed notice back when its finished state cannot be written', async () => {
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', privateReply(null));
    failFinishOnce(rt);

    const whisper = await rt.sendWhisper(room, 'x', 'Q');

    expect(rt.silences(room.id)).toEqual([]);
    expect(rt.notices(room.id)).toEqual(['provider_error']);
    expect(rt.userReplies.status(whisper.id)).toBe('finished');
  });

  it('rolls a failure notice back when its finished state cannot be written', async () => {
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', reply('not json'));
    failFinishOnce(rt);

    const whisper = await rt.sendWhisper(room, 'x', 'Q');

    // Only the retried notice remains; the rolled-back `invalid_response` left nothing behind.
    expect(rt.notices(room.id)).toEqual(['provider_error']);
    expect(rt.userReplies.status(whisper.id)).toBe('finished');
  });

  // M1: nothing finishes the state after the call returns, so each terminal row's own write is the only one.
  it.each<[string, () => ModelStep]>([
    ['an answer', () => privateReply('ANSWER')],
    ['a decline', () => privateReply(null)],
    ['a failure notice', () => reply('not json')],
  ])('finishes the state exactly once, inside the transaction of %s', async (_label, step) => {
    const rt = make(kind, ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', step());
    const realFinish = rt.userReplies.finish.bind(rt.userReplies);
    const inTransaction: boolean[] = [];
    vi.spyOn(rt.userReplies, 'finish').mockImplementation((whisperMessageId) => {
      inTransaction.push(rt.db.inTransaction);
      realFinish(whisperMessageId);
    });

    const whisper = await rt.sendWhisper(room, 'x', 'Q');

    expect(inTransaction).toEqual([true]);
    expect(rt.userReplies.status(whisper.id)).toBe('finished');
  });
});

describe('user whisper reply call (api only)', () => {
  it('keeps two concurrent replies of one API AI apart in activity events', async () => {
    const rt = make('api', ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    const first = gated(privateReply('A1'));
    const second = gated(privateReply('A2'));
    rt.script('x', first.step, second.step);

    const one = rt.sendWhisper(room, 'x', 'Q1');
    const two = rt.sendWhisper(room, 'x', 'Q2');
    await settleUntil(() => rt.callsFor('x').length === 2);
    second.release();
    await two;
    first.release();
    await one;

    const byCall = new Map<string, string[]>();
    for (const event of rt.activity) {
      byCall.set(event.callId, [...(byCall.get(event.callId) ?? []), `${event.providerId}:${event.kind}:${event.phase}`]);
    }
    expect([...byCall.values()]).toEqual([
      ['x:user_whisper:writing', 'x:user_whisper:idle'],
      ['x:user_whisper:writing', 'x:user_whisper:idle'],
    ]);
    expect(rt.observer(room.id).filter((m) => m.authorId === 'x' && m.visibility === 'whisper')
      .map((m) => m.content)).toEqual(['A2', 'A1']);
  });
});

describe('user whisper reply call (cli only)', () => {
  it('answers from the hint alone when a live CLI session already read the whisper (requiresNewInput false)', async () => {
    const rt = make('cli', ['x']);
    const room = rt.createRoom('Room', ['x']);
    const whisper = rt.messages.appendUserWhisper({ channelId: room.id, recipientId: 'x', recipientName: 'X',
      content: 'Q' }, (stored) => rt.userReplies.start(stored.id, room.id));
    rt.script('x', silentTurn(), privateReply('ANSWER'));

    await rt.sendUser(room, 'hi');
    await rt.responder.replyToUserWhisper(whisper, room);

    const [turn, answer] = rt.callsFor('x');
    expect(turn?.messages.map((m) => m.content).join('\n')).toContain('Q');
    expect(answer?.resumed).not.toBeNull();
    expect(answer?.messages).toEqual([]);
    expect(hintOf(answer)).toBe(USER_WHISPER_HINT);
    expect(rt.observer(room.id).at(-1)).toMatchObject({ authorId: 'x', content: 'ANSWER' });
    expect(rt.notices(room.id)).toEqual([]);
    expect(rt.userReplies.status(whisper.id)).toBe('finished');
  });

  it('makes a round CLI turn wait behind an earlier queued reply (first come, first served)', async () => {
    const rt = make('cli', ['w', 'x']);
    const room = rt.createRoom('Room', ['w', 'x']);
    const held = gated(publicReply('w public'));
    rt.script('w', held.step);
    rt.script('x', privateReply('ANSWER'), publicReply('x public'));

    const round = rt.sendUser(room, 'hi');
    await settleUntil(() => rt.callsFor('w').length === 1);
    const replyPromise = rt.sendWhisper(room, 'x', 'Q');
    await settleUntil(() => rt.activity.some((event) => event.kind === 'user_whisper' && event.phase === 'queued'));
    held.release();
    await Promise.all([round, replyPromise]);

    expect(rt.calls.map((call) => call.providerId)).toEqual(['w', 'x', 'x']);
    expect(hintOf(rt.calls[1])).toBe(USER_WHISPER_HINT);
    expect(hintOf(rt.calls[2])).toContain('Room turn:');
    expect(rt.publicReplies(room.id, 'x')).toEqual(['x public']);
  });
});

describe('user whisper reply call contract (F4)', () => {
  it('resolves and stores a failure notice with a finished status when the reply throws unexpectedly', async () => {
    const rt = make('api', ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    const whisper = rt.messages.appendUserWhisper({ channelId: room.id, recipientId: 'x', recipientName: 'X',
      content: 'Q' }, (stored) => rt.userReplies.start(stored.id, room.id));
    // The whisper no longer names a recipient the room has: the reply cannot start.
    rt.db.prepare('DELETE FROM chat_room_members WHERE channel_id = ? AND provider_id = ?').run(room.id, 'x');

    await expect(rt.responder.replyToUserWhisper(whisper, room)).resolves.toBeUndefined();

    expect(rt.callsFor('x')).toEqual([]);
    expect(rt.notices(room.id)).toEqual(['recipient_unavailable']);
    expect(rt.userReplies.status(whisper.id)).toBe('finished');
  });

  it('resolves with a provider_error notice when a non-whisper row reaches it', async () => {
    const rt = make('api', ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    const row = rt.messages.append({ channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user',
      role: 'user', content: 'not a whisper' });

    await expect(rt.responder.replyToUserWhisper(row, room)).resolves.toBeUndefined();

    expect(rt.calls).toEqual([]);
    expect(rt.notices(room.id)).toEqual(['provider_error']);
  });

  it('resolves and leaves the state running when even the closed-room check throws', async () => {
    const rt = make('api', ['x', 'y']);
    const room = rt.createRoom('Room', ['x', 'y']);
    const whisper = rt.messages.appendUserWhisper({ channelId: room.id, recipientId: 'x', recipientName: 'X',
      content: 'Q' }, (stored) => rt.userReplies.start(stored.id, room.id));
    const lookup = vi.spyOn(rt.channels, 'get').mockImplementation(() => { throw new Error('channel read failed'); });

    await expect(rt.responder.replyToUserWhisper(whisper, room)).resolves.toBeUndefined();

    expect(rt.calls).toEqual([]);
    expect(rt.notices(room.id)).toEqual([]);
    expect(rt.userReplies.status(whisper.id)).toBe('running');
    // Not hidden: the next start reports the reply as cut off.
    lookup.mockRestore();
    rt.restart();
    expect(rt.notices(room.id)).toEqual(['reply_interrupted']);
  });
});
