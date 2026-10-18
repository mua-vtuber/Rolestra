/**
 * Spec 2026-10-18 8-5 and 12: model input around user whispers. The user is
 * "User" everywhere a model reads a name, whisper labels come from one
 * builder (API history and CLI input alike), and a room turn may whisper to
 * the user through the user's opaque alias. No model input carries the raw
 * `user` id, a provider id or the channel id.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { BaseProvider } from '../../providers/provider-interface';
import { providerRegistry } from '../../providers/registry';
import { participantAlias } from '../participant-alias';
import {
  createChatRuntime, hintOf, hintParticipants, publicReply, silentTurn, type ChatRuntime, type ModelCall,
  type ModelStep,
} from './chat-runtime-harness';

let runtime: ChatRuntime | null = null;
const registered: string[] = [];
afterEach(() => {
  runtime?.close();
  runtime = null;
  for (const id of registered.splice(0)) providerRegistry.discardUnstarted(id);
});

/** A room turn that whispers to the user by the alias its hint lists under the name "User". */
const whisperToUser = (...contents: string[]): ModelStep => async function* (call) {
  const alias = hintParticipants(call).find((item) => item.name === 'User')?.id;
  if (alias === undefined) throw new Error(`Hint for ${call.providerId} does not list the user`);
  yield JSON.stringify({ public: null, whispers: contents.map((content) => ({ recipientId: alias, content })) });
};

/** Stores the D row: `authorId`'s answer to the user whisper `rootId`. */
function storeReplyToUser(rt: ChatRuntime, channelId: string, authorId: string, rootId: string,
  content: string): void {
  rt.messages.appendWhisper({ channelId, authorId, recipientId: 'user', recipientKind: 'user',
    senderName: rt.providers.get(authorId)!.displayName, recipientName: 'user', content,
    sourceMessageId: rootId, replyToMessageId: rootId, threadSeq: 2 });
}

/** Every string a model could read from one call. */
function modelFacingText(call: ModelCall): string {
  return [
    ...call.messages.map((m) => m.content), call.persona, hintOf(call) ?? '',
    JSON.stringify(call.options?.structuredOutput ?? null),
  ].join('\n');
}

describe.each(['api', 'cli'] as const)('user whisper labels in model input (%s runtime)', (kind) => {
  it('labels a user whisper and the AI reply to it with "User"', async () => {
    const rt = runtime = createChatRuntime({ [kind]: ['x', 'y'] });
    const room = rt.createRoom('R', ['x', 'y']);
    const whisper = rt.sendUserWhisperRow(room, 'x', 'SECRET_U_TO_X');
    storeReplyToUser(rt, room.id, 'x', whisper.id, 'SECRET_X_TO_U');
    rt.script('x', publicReply('hi'));
    rt.script('y', publicReply('hi'));

    await rt.sendUser(room, 'next');

    const history = rt.callsFor('x')[0]!.messages.map((m) => m.content).join('\n');
    expect(history).toContain('[Speaker: "User"]\n[Private "User" → "X"]\nSECRET_U_TO_X');
    expect(history).toContain('[Speaker: "X"]\n[Private "X" → "User"]\nSECRET_X_TO_U');
    const other = rt.callsFor('y')[0]!.messages.map((m) => m.content).join('\n');
    expect(other).not.toContain('SECRET_U_TO_X');
    expect(other).not.toContain('SECRET_X_TO_U');
    expect(other).not.toContain('[Private');
  });
});

describe('the user as a whisper recipient of a room turn', () => {
  it('lists the user last with the alias and the name "User", in the hint and the schema alike', async () => {
    const rt = runtime = createChatRuntime({ api: ['x', 'y'] });
    const room = rt.createRoom('R', ['x', 'y']);
    rt.script('x', publicReply('hi'));
    rt.script('y', publicReply('hi'));

    await rt.sendUser(room, 'hello');

    const userEntry = { id: participantAlias(room.id, 'user'), name: 'User' };
    expect(hintParticipants(rt.callsFor('x')[0]!)).toEqual([
      { id: participantAlias(room.id, 'y'), name: 'Y' }, userEntry]);
    expect(hintParticipants(rt.callsFor('y')[0]!)).toEqual([
      { id: participantAlias(room.id, 'x'), name: 'X' }, userEntry]);
    expect(rt.callsFor('x')[0]!.options?.structuredOutput).toMatchObject({ schema: { properties: { whispers: {
      items: { properties: { recipientId: { enum: [participantAlias(room.id, 'y'), userEntry.id] } } } } } } });
  });

  it('does not list the user in the general channel', async () => {
    const rt = runtime = createChatRuntime({ api: ['x', 'y'] });
    for (const id of ['x', 'y']) {
      providerRegistry.register({ id, toInfo: () => ({ id }) } as unknown as BaseProvider);
      registered.push(id);
    }
    const general = rt.general.provisionOnFirstRun()!;
    rt.script('x', publicReply('hi'));
    rt.script('y', publicReply('hi'));

    await rt.sendUser(general, 'hello');

    for (const id of ['x', 'y']) {
      const listed = hintParticipants(rt.callsFor(id)[0]!);
      expect(listed.map((item) => item.name)).not.toContain('User');
      expect(listed.map((item) => item.id)).not.toContain(participantAlias(general.id, 'user'));
    }
  });

  it('stores a whisper to the user as an AI-to-user root, asks no reply turn and counts the turn as spoken',
    async () => {
      const rt = runtime = createChatRuntime({ api: ['x', 'y'] });
      const room = rt.createRoom('R', ['x', 'y']);
      rt.script('x', whisperToUser('PSST'));
      rt.script('y', silentTurn());

      await rt.sendUser(room, 'hello');

      const source = rt.observer(room.id).find((m) => m.content === 'hello')!;
      expect(rt.observer(room.id).find((m) => m.content === 'PSST')).toMatchObject({ authorId: 'x',
        authorKind: 'member', visibility: 'whisper',
        whisper: { recipientId: 'user', recipientKind: 'user', recipientName: 'user', senderName: 'X',
          sourceMessageId: source.id, replyToMessageId: null, threadSeq: 1 } });
      expect(rt.callsFor('x')).toHaveLength(1);
      expect(rt.callsFor('y')).toHaveLength(1);
      expect(rt.silences(room.id)).toEqual(['turn_passed:y']);
      expect(rt.notices(room.id)).toEqual([]);
    });

  it('rejects two whispers to the user in one turn as invalid output', async () => {
    const rt = runtime = createChatRuntime({ api: ['x', 'y'] });
    const room = rt.createRoom('R', ['x', 'y']);
    rt.script('x', whisperToUser('one', 'two'));
    rt.script('y', publicReply('hi'));

    await rt.sendUser(room, 'hello');

    expect(rt.notices(room.id)).toEqual(['invalid_response']);
    expect(rt.observer(room.id).some((m) => m.visibility === 'whisper')).toBe(false);
    expect(rt.publicReplies(room.id, 'y')).toEqual(['hi']);
  });

  it('refuses a room turn when an AI participant id equals the user literal', async () => {
    const rt = runtime = createChatRuntime({ api: ['user', 'y'] });
    const room = rt.createRoom('R', ['user', 'y']);

    await rt.sendUser(room, 'hello');

    expect(rt.notices(room.id)).toEqual(['participant_alias_collision', 'participant_alias_collision']);
    expect(rt.callsFor('user')).toEqual([]);
    expect(rt.callsFor('y')).toEqual([]);
  });

  it('never puts the raw "user" id, a provider id or the channel id into model input', async () => {
    const rt = runtime = createChatRuntime({ api: ['ai-x'], cli: ['ai-y'], names: { 'ai-x': 'X', 'ai-y': 'Y' } });
    const room = rt.createRoom('R', ['ai-x', 'ai-y']);
    rt.script('ai-x', whisperToUser('AI_TO_USER'), publicReply('round two x'));
    rt.script('ai-y', publicReply('round one y'), publicReply('round two y'));

    await rt.sendUser(room, 'hello');
    const whisper = rt.sendUserWhisperRow(room, 'ai-x', 'USER_TO_AI');
    storeReplyToUser(rt, room.id, 'ai-x', whisper.id, 'AI_REPLY_TO_USER');
    await rt.sendUser(room, 'again');

    expect(rt.calls).toHaveLength(4);
    for (const call of rt.calls) {
      const text = modelFacingText(call);
      for (const forbidden of ['"user"', 'ai-x', 'ai-y', room.id]) expect(text).not.toContain(forbidden);
    }
    const xSecondInput = rt.callsFor('ai-x')[1]!.messages.map((m) => m.content).join('\n');
    expect(xSecondInput).toContain('[Private "X" → "User"]\nAI_TO_USER');
    expect(xSecondInput).toContain('[Private "User" → "X"]\nUSER_TO_AI');
    expect(xSecondInput).toContain('[Private "X" → "User"]\nAI_REPLY_TO_USER');
    for (const call of rt.callsFor('ai-y')) {
      const text = modelFacingText(call);
      for (const secret of ['AI_TO_USER', 'USER_TO_AI', 'AI_REPLY_TO_USER', '[Private']) {
        expect(text).not.toContain(secret);
      }
    }
    const [yFirst, ySecond] = rt.callsFor('ai-y');
    expect(hintOf(ySecond)).toBe(hintOf(yFirst));
    expect(ySecond!.options?.structuredOutput).toEqual(yFirst!.options?.structuredOutput);
  });
});
