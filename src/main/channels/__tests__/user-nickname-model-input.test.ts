/**
 * The user's nickname in every model input, through the real responder (spec
 * 2026-10-22 user-nickname 6-1, 6-3, 6-4, 10-1 #6, #7, #9, #14). Once a
 * nickname is set, `User` appears nowhere a model reads: API history, CLI
 * input, whisper labels, recipient lists and hints. Turn-time name
 * collisions and a broken stored value skip the turn with a notice.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { USER_AUTHOR_LITERAL } from '../../../shared/message-types';
import { participantAlias } from '../participant-alias';
import {
  createChatRuntime, hintOf, hintParticipants, modelFacingText, privateReply, publicReply, whisperTo,
  type ChatRuntime, type ModelCall,
} from './chat-runtime-harness';

const opened: ChatRuntime[] = [];
afterEach(() => { for (const rt of opened.splice(0)) rt.close(); });

function runtime(input: Parameters<typeof createChatRuntime>[0]): ChatRuntime {
  const rt = createChatRuntime(input);
  opened.push(rt);
  return rt;
}

const count = (text: string, part: string): number => text.split(part).length - 1;
const NAME_LINE = (name: string) => `The human user appears as "${name}" in speaker labels`;

/** The hint of one call carries the user-name line exactly once. */
function expectNameLineOnce(call: ModelCall | undefined, name: string): void {
  expect(call).toBeDefined();
  expect(count(hintOf(call) ?? '', NAME_LINE(name))).toBe(1);
}

describe('user nickname in model input (spec 2026-10-22 6-1, 6-3)', () => {
  it('shows the nickname, never "User", in API and CLI room input, recipient list and hint', async () => {
    const rt = runtime({ api: ['ann'], cli: ['bob'] });
    const room = rt.createRoom('Room', ['ann', 'bob']);
    rt.setUserNickname('Mina');
    rt.script('ann', publicReply('ann one'));
    rt.script('bob', publicReply('bob one'));
    await rt.sendUser(room, 'hello');
    rt.script('ann', publicReply('ann two'));
    rt.script('bob', publicReply('bob two'));
    await rt.sendUser(room, 'again');

    expect(rt.calls).toHaveLength(4);
    for (const call of rt.calls) {
      const text = modelFacingText(call);
      expect(text).toContain('[Speaker: "Mina"]');
      expect(text).not.toContain('"User"');
      expect(hintParticipants(call).at(-1)).toEqual({ id: participantAlias(room.id, USER_AUTHOR_LITERAL), name: 'Mina' });
      expectNameLineOnce(call, 'Mina');
    }
    // The API hint is the last system message; the CLI gets it as the current state hint.
    expect(rt.callsFor('ann')[0]!.messages.at(-1)?.role).toBe('system');
    expect(rt.callsFor('bob')[1]!.resumed).not.toBeNull();
  });

  it('labels whisper replies, user whisper replies and DMs with the nickname, the line once each (#9)', async () => {
    const rt = runtime({ api: ['ann'], cli: ['bob'] });
    const room = rt.createRoom('Room', ['ann', 'bob']);
    rt.setUserNickname('Mina');
    rt.script('ann', whisperTo('bob', 'psst'));
    rt.script('bob', privateReply(null), publicReply('bob public'));
    await rt.sendUser(room, 'start');
    const bobReply = rt.callsFor('bob')[0];
    expect(hintOf(bobReply)).toContain('Private reply to');
    expectNameLineOnce(bobReply, 'Mina');

    rt.script('ann', privateReply('only for you'));
    await rt.sendWhisper(room, 'ann', 'secret');
    const annReply = rt.callsFor('ann').at(-1);
    expect(hintOf(annReply)).toContain('User whisper reply');
    expectNameLineOnce(annReply, 'Mina');
    expect(modelFacingText(annReply!)).toContain('[Private "Mina" → "ANN"]\nsecret');

    const dm = rt.channels.createDm('ann');
    rt.script('ann', async function* () { yield 'dm answer'; });
    await rt.sendUser(dm, 'hey');
    const dmCall = rt.callsFor('ann').at(-1)!;
    expect(dmCall.messages[0]?.content).toBe('[Speaker: "Mina"]\nhey');
    expect(dmCall.messages.at(-1)).toEqual({ role: 'system', content: expect.stringContaining('direct conversation') });
    expectNameLineOnce(dmCall, 'Mina');
    for (const call of rt.calls) expect(modelFacingText(call)).not.toContain('"User"');
  });

  it('relabels past rows with the new name on the API path and sends no rename notice', async () => {
    const rt = runtime({ api: ['ann'] });
    const room = rt.createRoom('Room', ['ann']);
    rt.setUserNickname('Mina');
    rt.script('ann', publicReply('one'), publicReply('two'));
    await rt.sendUser(room, 'first');
    rt.setUserNickname('Rin');
    await rt.sendUser(room, 'second');
    const text = modelFacingText(rt.callsFor('ann')[1]!);
    expect(count(text, '[Speaker: "Rin"]')).toBe(2);
    expect(text).not.toContain('Mina');
    expect(text).not.toContain('previously shown as');
  });

  it('tells a resumed CLI session once about the rename, through the responder (6-2)', async () => {
    const rt = runtime({ cli: ['bob'] });
    const room = rt.createRoom('Room', ['bob']);
    rt.setUserNickname('Mina');
    rt.script('bob', publicReply('one'), publicReply('two'), publicReply('three'));
    await rt.sendUser(room, 'first');
    rt.setUserNickname('Rin');
    await rt.sendUser(room, 'second');
    await rt.sendUser(room, 'third');
    const [, second, third] = rt.callsFor('bob');
    expect(second!.resumed).not.toBeNull();
    expect(second!.messages[0]?.content).toContain('previously shown as "Mina" is now shown as "Rin"');
    expect(second!.messages[1]?.content).toBe('[Speaker: "Rin"]\nsecond');
    expect(third!.resumed).not.toBeNull();
    expect(modelFacingText(third!)).not.toContain('previously shown as');
  });
});

describe('turn-time user name problems (spec 2026-10-22 6-4, #14)', () => {
  it('skips every turn of a room whose AI is named like the user, each with a notice, until the user renames', async () => {
    const rt = runtime({ api: ['bob', 'ann'], names: { bob: 'user' } });
    const room = rt.createRoom('Room', ['bob', 'ann']);
    rt.script('ann', publicReply('ann talks'));
    await rt.sendUser(room, 'hello');
    // Every AI of the room shares the conversation with "User", so every turn is refused.
    expect(rt.callsFor('bob')).toEqual([]);
    expect(rt.notices(room.id)).toEqual(['user_name_in_use', 'user_name_in_use']);
    rt.setUserNickname('Mina');
    rt.script('bob', publicReply('bob talks'));
    await rt.sendUser(room, 'again');
    expect(rt.publicReplies(room.id, 'bob')).toEqual(['bob talks']);
    expect(rt.publicReplies(room.id, 'ann')).toEqual(['ann talks']);
  });

  it('refuses a DM whose AI is named like the user', async () => {
    const rt = runtime({ api: ['bob'], names: { bob: 'Mina' } });
    rt.setUserNickname('mina');
    const dm = rt.channels.createDm('bob');
    await rt.sendUser(dm, 'hey');
    expect(rt.calls).toEqual([]);
    expect(rt.notices(dm.id)).toEqual(['user_name_in_use']);
  });

  it('skips turns with user_name_invalid while the stored name is broken', async () => {
    const rt = runtime({ api: ['ann', 'bob'] });
    const room = rt.createRoom('Room', ['ann', 'bob']);
    rt.setUserNickname('Mi\nna');
    await rt.sendUser(room, 'hello');
    expect(rt.calls).toEqual([]);
    expect(rt.notices(room.id)).toEqual(['user_name_invalid', 'user_name_invalid']);
  });

  it('ends a user whisper reply with the notice when the name is broken', async () => {
    const rt = runtime({ api: ['ann'] });
    const room = rt.createRoom('Room', ['ann']);
    rt.setUserNickname(42);
    const whisper = await rt.sendWhisper(room, 'ann', 'secret');
    expect(rt.calls).toEqual([]);
    expect(rt.notices(room.id)).toEqual(['user_name_invalid']);
    expect(rt.userReplies.status(whisper.id)).toBe('finished');
  });
});
