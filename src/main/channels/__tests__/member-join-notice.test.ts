/**
 * The invite notice is the one stored system row models read (spec
 * 2026-10-22 user-nickname §7, 10-1 #15-#17): the visibility SQL lets it
 * through for provider and member-public viewers after the join boundary,
 * every other system row stays out, and every model path shows it as one
 * join line with the display name only.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { CHAT_MEMBER_INVITED_CODE, CHAT_ROUND_SILENCE_CODE, type Message } from '../../../shared/message-types';
import { participantAlias } from '../participant-alias';
import {
  createChatRuntime, modelFacingText, publicReply, type ChatRuntime,
} from './chat-runtime-harness';

const opened: ChatRuntime[] = [];
afterEach(() => { for (const rt of opened.splice(0)) rt.close(); });

function runtime(input: Parameters<typeof createChatRuntime>[0]): ChatRuntime {
  const rt = createChatRuntime(input);
  opened.push(rt);
  return rt;
}

const JOINED = (name: string) => `[Room notice]\n"${name}" joined the room.`;

describe('invite notice visibility SQL (spec 2026-10-22 7-2, #15)', () => {
  it('reaches provider and member-public viewers after the boundary; every other system row stays out', () => {
    const rt = runtime({ api: ['ann', 'bob', 'cat'] });
    const room = rt.createRoom('Room', ['ann', 'bob']);
    const sys = (content: string, meta: Message['meta'], authorKind: Message['authorKind'] = 'system',
      authorId = 'system') => rt.messages.append({ channelId: room.id, meetingId: null, authorId, authorKind,
      role: 'system', content, meta });
    rt.messages.append({ channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user',
      role: 'user', content: 'before' });
    sys('timeout', { chatError: 'timeout' }, 'member', 'ann');
    sys('turn_passed', { chatSilence: { code: 'turn_passed', speakerName: 'ANN' } }, 'member', 'ann');
    sys(CHAT_ROUND_SILENCE_CODE, { chatSilence: { code: CHAT_ROUND_SILENCE_CODE } });
    sys('응답 실패: spawn claude.exe ENOENT', null, 'member', 'ann');
    sys('meeting.turnSkipped|Claude|timeout', null);
    sys(CHAT_MEMBER_INVITED_CODE, null);
    rt.invite(room, ['cat']);
    sys(CHAT_MEMBER_INVITED_CODE, { chatMemberInvited: { providerId: 'cat' } } as never);

    const read = (viewer: Parameters<ChatRuntime['messages']['listByChannel']>[2]) =>
      rt.messages.listByChannel(room.id, { limit: 200 }, viewer).reverse()
        .map((m) => (m.role === 'system' ? `${m.content}:${JSON.stringify(m.meta?.chatMemberInvited ?? null)}` : m.content));
    const invite = `${CHAT_MEMBER_INVITED_CODE}:${JSON.stringify({ providerId: 'cat', displayName: 'CAT' })}`;
    expect(read({ kind: 'provider', providerId: 'ann' })).toEqual(['before', invite]);
    expect(read({ kind: 'member-public', providerId: 'ann' })).toEqual(['before', invite]);
    // The invitee reads its own join notice and nothing from before its boundary.
    expect(read({ kind: 'provider', providerId: 'cat' })).toEqual([invite]);
    expect(read({ kind: 'member-public', providerId: 'cat' })).toEqual([invite]);
    // The observer still sees every row: 1 user line, 7 refused system rows, 1 invite notice.
    expect(rt.observer(room.id)).toHaveLength(9);
  });
});

describe('join notice in model input (spec 2026-10-22 7-3, #16, #17)', () => {
  it('tells API members and the invitee who joined, by display name only', async () => {
    const rt = runtime({ api: ['ann', 'cat'], names: { cat: 'Coco' } });
    const room = rt.createRoom('Room', ['ann']);
    rt.script('ann', publicReply('ann one'));
    await rt.sendUser(room, 'PRE_JOIN');
    rt.invite(room, ['cat']);
    rt.script('ann', publicReply('ann two'));
    rt.script('cat', publicReply('cat one'));
    await rt.sendUser(room, 'after');

    const annSecond = rt.callsFor('ann')[1]!;
    expect(annSecond.messages.map((m) => m.content)).toContain(JOINED('Coco'));
    const catFirst = rt.callsFor('cat')[0]!;
    expect(catFirst.messages[0]).toEqual({ role: 'user', content: JOINED('Coco') });
    expect(modelFacingText(catFirst)).not.toContain('PRE_JOIN');
    for (const call of [annSecond, catFirst]) {
      const line = call.messages.find((m) => m.content === JOINED('Coco'))!;
      expect(line.content).not.toContain('cat');
      expect(line.content).not.toContain(participantAlias(room.id, 'cat'));
    }
  });

  it('brings the join notice to a resumed CLI session through its delta', async () => {
    const rt = runtime({ cli: ['bob'], api: ['cat'] });
    const room = rt.createRoom('Room', ['bob']);
    rt.script('bob', publicReply('bob one'), publicReply('bob two'));
    rt.script('cat', publicReply('cat one'));
    await rt.sendUser(room, 'first');
    rt.invite(room, ['cat']);
    await rt.sendUser(room, 'second');
    const [, resumed] = rt.callsFor('bob');
    expect(resumed!.resumed).not.toBeNull();
    expect(resumed!.messages.map((m) => m.content)).toEqual([JOINED('CAT'), '[Speaker: "User"]\nsecond']);
  });
});
