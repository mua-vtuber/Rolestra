/**
 * Sending a user whisper (spec 2026-10-18 7-5, 8-2): every refusal has a
 * named code and stores nothing; an accepted whisper is stored with the room
 * snapshot name, recorded as `running` and its reply call starts at once,
 * beside the round queue.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import { userWhisperReplyHint } from '../chat-whisper-output';
import { UserWhisperRejectedError } from '../user-whisper-service';
import {
  createChatRuntime, hang, hintOf, insertLegacyGeneralRow, privateReply, publicReply, type ChatRuntime, type ModelStep,
} from './chat-runtime-harness';
import { MODEL_USER_DEFAULT_NAME } from '../../../shared/user-profile-types';
import { withUserNameHint } from '../../user-profile/turn-user-name';

/** The reply call's hint: the user-whisper hint plus the user-name line (spec 2026-10-22 6-3). */
const USER_WHISPER_HINT = withUserNameHint(userWhisperReplyHint(), MODEL_USER_DEFAULT_NAME);

let runtime: ChatRuntime | null = null;
afterEach(() => {
  runtime?.close();
  runtime = null;
});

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

const replyRowCount = (rt: ChatRuntime): unknown =>
  rt.db.prepare('SELECT count(*) AS n FROM chat_user_whisper_replies').get();

type Setup = (rt: ChatRuntime) => { channel: Channel; recipient: string };

describe('UserWhisperService.send refusals', () => {
  it.each<[string, Setup, string]>([
    ['a system_general row', (rt) => ({ channel: insertLegacyGeneralRow(rt.db, 'general'), recipient: 'x' }), 'not_room'],
    ['a DM', (rt) => ({ channel: rt.channels.createDm('x'), recipient: 'x' }), 'not_room'],
    ['an archived room', (rt) => {
      const room = rt.createRoom('Room', ['x', 'y']);
      rt.rooms.archive(room.id);
      return { channel: room, recipient: 'x' };
    }, 'room_archived'],
    ['an AI that is not in the room', (rt) => ({ channel: rt.createRoom('Room', ['x', 'y']), recipient: 'z' }),
      'recipient_not_in_room'],
    ['an AI whose registration was removed', (rt) => {
      const room = rt.createRoom('Room', ['x', 'y']);
      rt.providers.delete('y');
      return { channel: room, recipient: 'y' };
    }, 'recipient_unavailable'],
  ])('refuses %s with a named code and stores nothing', (_label, setup, code) => {
    const rt = runtime = createChatRuntime({ api: ['x', 'y', 'z'] });
    const { channel, recipient } = setup(rt);

    let thrown: unknown;
    try { rt.whispers.send({ channelId: channel.id, recipientProviderId: recipient, content: 'secret' }); }
    catch (error) { thrown = error; }

    expect(thrown).toBeInstanceOf(UserWhisperRejectedError);
    expect((thrown as UserWhisperRejectedError).message).toBe(`user_whisper_rejected:${code} (channel ${channel.id})`);
    expect(rt.observer(channel.id).filter((m) => m.visibility === 'whisper')).toEqual([]);
    expect(replyRowCount(rt)).toEqual({ n: 0 });
    expect(rt.calls).toEqual([]);
  });

  it('refuses the user literal as a recipient even when an AI is registered and seated under it (F2)', () => {
    const rt = runtime = createChatRuntime({ api: ['user', 'y'] });
    const room = rt.createRoom('Room', ['user', 'y']);
    const append = vi.spyOn(rt.messages, 'appendUserWhisper');

    expect(() => rt.whispers.send({ channelId: room.id, recipientProviderId: 'user', content: 'secret' }))
      .toThrow('user_whisper_rejected:recipient_unavailable');
    expect(append).not.toHaveBeenCalled();
    expect(replyRowCount(rt)).toEqual({ n: 0 });
  });

  it('throws "Chat channel not found" for an unknown channel', () => {
    const rt = runtime = createChatRuntime({ api: ['x'] });

    expect(() => rt.whispers.send({ channelId: 'missing', recipientProviderId: 'x', content: 'hi' }))
      .toThrow('Chat channel not found: missing');
    expect(replyRowCount(rt)).toEqual({ n: 0 });
  });

  it('keeps nothing when the reply-status row cannot be written', () => {
    const rt = runtime = createChatRuntime({ api: ['x', 'y'] });
    const room = rt.createRoom('Room', ['x', 'y']);
    vi.spyOn(rt.userReplies, 'start').mockImplementationOnce(() => { throw new Error('status write failed'); });
    const seen: string[] = [];
    rt.messages.on('message', (m: { id: string }) => seen.push(m.id));

    expect(() => rt.whispers.send({ channelId: room.id, recipientProviderId: 'x', content: 'hi' }))
      .toThrow('status write failed');
    expect(rt.observer(room.id).filter((m) => m.visibility === 'whisper')).toEqual([]);
    expect(replyRowCount(rt)).toEqual({ n: 0 });
    expect(seen).toEqual([]);
    expect(rt.calls).toEqual([]);
  });
});

describe('UserWhisperService.send', () => {
  it('stores the whisper with the room snapshot name, records running and starts the reply without waiting', async () => {
    const rt = runtime = createChatRuntime({ api: ['x', 'y'] });
    const room = rt.createRoom('Room', ['x', 'y']);
    // A later rename does not change the name frozen into the room.
    (rt.providers.get('x') as unknown as { displayName: string }).displayName = 'Renamed';
    rt.script('x', hang());

    const message = rt.whispers.send({ channelId: room.id, recipientProviderId: 'x', content: 'Q' });

    expect(message).toMatchObject({ authorId: 'user', authorKind: 'user', visibility: 'whisper', content: 'Q',
      whisper: { recipientId: 'x', recipientKind: 'member', recipientName: 'X', threadSeq: 1 } });
    expect(rt.observer(room.id).at(-1)?.id).toBe(message.id);
    expect(rt.userReplies.status(message.id)).toBe('running');
    await settleUntil(() => rt.callsFor('x').length === 1);
    expect(hintOf(rt.callsFor('x')[0])).toBe(USER_WHISPER_HINT);
    expect(rt.userReplies.status(message.id)).toBe('running');
  });

  it('can send during a running round without changing the round order or the pass state', async () => {
    const rt = runtime = createChatRuntime({ api: ['x', 'y'] });
    const room = rt.createRoom('Room', ['x', 'y']);
    const held = gated(publicReply('x public'));
    rt.script('x', held.step);
    rt.script('y', privateReply('Y_ANSWER'), publicReply('y public'));

    const round = rt.sendUser(room, 'hi');
    await settleUntil(() => rt.callsFor('x').length === 1);
    const whisper = rt.whispers.send({ channelId: room.id, recipientProviderId: 'y', content: 'Q' });
    await settleUntil(() => rt.userReplies.status(whisper.id) === 'finished');

    expect(rt.responder.hasActiveRound(room.id)).toBe(true);
    expect(rt.observer(room.id).at(-1)).toMatchObject({ authorId: 'y', content: 'Y_ANSWER',
      whisper: { recipientKind: 'user', replyToMessageId: whisper.id, threadSeq: 2 } });
    held.release();
    await round;

    expect(rt.responder.hasActiveRound(room.id)).toBe(false);
    const roundCalls = rt.calls.filter((call) => hintOf(call) !== USER_WHISPER_HINT);
    expect(roundCalls.map((call) => call.providerId)).toEqual(['x', 'y']);
    expect(rt.publicReplies(room.id, 'x')).toEqual(['x public']);
    expect(rt.publicReplies(room.id, 'y')).toEqual(['y public']);
    expect(rt.timeline(room.id).filter((step) => step.startsWith('round:'))).toEqual(['round:true', 'round:false']);
    expect(rt.notices(room.id)).toEqual([]);
  });
});

describe('DmAutoResponder.whenUserWhisperRepliesSettled', () => {
  it('waits for every reply call of the room, including one started while it waits', async () => {
    const rt = runtime = createChatRuntime({ api: ['x', 'y'] });
    const room = rt.createRoom('Room', ['x', 'y']);
    const first = gated(privateReply('A1'));
    const second = gated(privateReply('A2'));
    rt.script('x', first.step, second.step);

    const one = rt.whispers.send({ channelId: room.id, recipientProviderId: 'x', content: 'Q1' });
    let settled = false;
    const waiting = rt.responder.whenUserWhisperRepliesSettled(room.id).then(() => { settled = true; });
    await settleUntil(() => rt.callsFor('x').length === 1);
    const two = rt.whispers.send({ channelId: room.id, recipientProviderId: 'x', content: 'Q2' });
    await settleUntil(() => rt.callsFor('x').length === 2);
    first.release();
    await settleUntil(() => rt.userReplies.status(one.id) === 'finished');
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    second.release();
    await waiting;

    expect(rt.userReplies.status(two.id)).toBe('finished');
  });
});
