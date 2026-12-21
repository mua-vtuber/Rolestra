import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import {
  CHAT_NARRATION_CODE,
  CHAT_PASS_CODE,
  CHAT_ROUND_ADVANCED_CODE,
  type Message,
} from '../../../shared/message-types';
import {
  ROUND_FINISHED_EVENT,
  RoomAutoResponder,
  type RoundFinishedEvent,
} from '../room-auto-responder';
import {
  createChatRuntime,
  publicReply,
  silentTurn,
  type ChatRuntime,
  type ModelStep,
} from './chat-runtime-harness';

let runtime: ChatRuntime | null = null;
afterEach(() => {
  runtime?.close();
  runtime = null;
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

function makeRoundAdvanced(rt: ChatRuntime, channelId: string): Message {
  return rt.messages.append({
    channelId, meetingId: null, authorId: 'system', authorKind: 'system',
    role: 'system', content: CHAT_ROUND_ADVANCED_CODE, meta: { chatRoundAdvanced: {} },
  });
}

describe('RoomAutoResponder round-finished signal and RoomRoundControl (spec 2026-12-10 §1-6, §2-2)', () => {
  it('emits round-finished exactly once on each of the nine exit paths', async () => {
    const collect = (responder: RoomAutoResponder): RoundFinishedEvent[] => {
      const list: RoundFinishedEvent[] = [];
      responder.on(ROUND_FINISHED_EVENT, (ev: RoundFinishedEvent) => list.push(ev));
      return list;
    };

    // 1. Completed normally
    {
      const rt = runtime = createChatRuntime({ api: ['alice'] });
      const room = rt.createRoom('R1', ['alice']);
      const events = collect(rt.responder);
      rt.script('alice', publicReply('hello'));
      const msg = rt.messages.append({
        channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: 'hi',
      });
      await rt.responder.enqueueRound(room, msg, 'user_message');
      expect(events).toEqual([{
        channelId: room.id,
        source: { messageId: msg.id, kind: 'user_message' },
        outcomes: ['spoke'],
        endReason: 'completed',
      }]);
      rt.close();
      runtime = null;
    }

    // 2. App shutting down
    {
      const rt = runtime = createChatRuntime({ api: ['alice'] });
      const room = rt.createRoom('R2', ['alice']);
      const events = collect(rt.responder);
      await rt.responder.shutdown();
      const msg = rt.messages.append({
        channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: 'hi',
      });
      await rt.responder.enqueueRound(room, msg, 'user_message');
      expect(events).toEqual([{
        channelId: room.id,
        source: { messageId: msg.id, kind: 'user_message' },
        outcomes: [],
        endReason: 'closed',
      }]);
      rt.close();
      runtime = null;
    }

    // 3. Room closed before round starts
    {
      const rt = runtime = createChatRuntime({ api: ['alice'] });
      const room = rt.createRoom('R3', ['alice']);
      const events = collect(rt.responder);
      const msg = rt.messages.append({
        channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: 'hi',
      });
      rt.responder.closeRoom(room.id);
      await rt.responder.enqueueRound(room, msg, 'user_message');
      expect(events).toEqual([{
        channelId: room.id,
        source: { messageId: msg.id, kind: 'user_message' },
        outcomes: [],
        endReason: 'closed',
      }]);
      rt.close();
      runtime = null;
    }

    // 4. Not a chat room throws -> endReason 'error'
    {
      const rt = runtime = createChatRuntime({ api: ['alice'] });
      const events = collect(rt.responder);
      rt.db.prepare(
        "INSERT INTO channels (id, project_id, name, kind, created_at) VALUES ('not-a-room', NULL, 'X', 'user', 1)",
      ).run();
      const fakeChannel = { id: 'not-a-room', kind: 'user', projectId: null, name: 'X' } as Channel;
      const fakeMsg = { id: 'm-fake', channelId: 'not-a-room' } as Message;
      await expect(rt.responder.enqueueRound(fakeChannel, fakeMsg, 'user_message'))
        .rejects.toThrow('Chat room not found');
      expect(events).toEqual([{
        channelId: 'not-a-room',
        source: { messageId: 'm-fake', kind: 'user_message' },
        outcomes: [],
        endReason: 'error',
      }]);
      rt.close();
      runtime = null;
    }

    // 5. Missing source row throws in listRoundMembers -> endReason 'error'
    {
      const rt = runtime = createChatRuntime({ api: ['alice'] });
      const room = rt.createRoom('R5', ['alice']);
      const events = collect(rt.responder);
      const ghostMsg = { id: 'ghost-source', channelId: room.id } as Message;
      await expect(rt.responder.enqueueRound(room, ghostMsg, 'user_message'))
        .rejects.toThrow('Round source not found');
      expect(events).toEqual([{
        channelId: room.id,
        source: { messageId: 'ghost-source', kind: 'user_message' },
        outcomes: [],
        endReason: 'error',
      }]);
      rt.close();
      runtime = null;
    }

    // 6. Zero round members -> endReason 'no_member'
    {
      const rt = runtime = createChatRuntime({ api: ['alice'] });
      const room = rt.createRoom('R6', ['alice']);
      const events = collect(rt.responder);
      const msg = rt.messages.append({
        channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: 'hi',
      });
      rt.db.prepare('DELETE FROM chat_room_members WHERE channel_id = ?').run(room.id);
      await rt.responder.enqueueRound(room, msg, 'user_message');
      expect(events).toEqual([{
        channelId: room.id,
        source: { messageId: msg.id, kind: 'user_message' },
        outcomes: [],
        endReason: 'no_member',
      }]);
      rt.close();
      runtime = null;
    }

    // 7. Exception inside turn loop -> endReason 'error' with outcomes collected so far
    {
      const roomChannel = { id: 'r-err', kind: 'user', projectId: null, name: 'Err' } as Channel;
      const roomService = {
        get: () => ({ ...roomChannel, isChatRoom: true, archivedAt: null }),
        listMembers: () => [
          { providerId: 'a', displayName: 'A', effectivePersona: 'p', sortOrder: 0 },
          { providerId: 'b', displayName: 'B', effectivePersona: 'p', sortOrder: 1 },
        ],
        listRoundMembers: () => [
          { providerId: 'a', displayName: 'A', effectivePersona: 'p', sortOrder: 0 },
          { providerId: 'b', displayName: 'B', effectivePersona: 'p', sortOrder: 1 },
        ],
        getEffectivePersona: () => 'p',
        assertActive: () => undefined,
      };
      let calls = 0;
      const responder = new RoomAutoResponder({
        channelService: { get: () => roomChannel },
        messageService: {
          listByChannel: () => [],
          append: vi.fn((input) => {
            calls += 1;
            if (calls >= 2) throw new Error('disk full');
            return { ...input, id: `m-${calls}`, createdAt: calls, meta: input.meta ?? null } as Message;
          }),
          appendWhisper: vi.fn() as never,
        },
        providerLookup: {
          get: (id: string) => ({
            id, displayName: id.toUpperCase(), type: 'api', persona: '', config: { type: 'api' },
            resetConversationContext: () => undefined,
            streamCompletion: async function* () { yield '{"public":"ok","whispers":[]}'; },
          }) as never,
        },
        consensusPath: () => 'C:/consensus',
        roomService: roomService as never,
        userWhisperReplies: { finish: vi.fn(), interruptChannel: vi.fn() },
        readUserName: () => 'User',
        readUserSeat: () => 'player',
      });
      const events = collect(responder);
      const src = { id: 'src-1', channelId: 'r-err' } as Message;
      await expect(responder.enqueueRound(roomChannel, src, 'user_message')).rejects.toThrow('disk full');
      expect(events).toEqual([{
        channelId: 'r-err',
        source: { messageId: 'src-1', kind: 'user_message' },
        outcomes: ['spoke'],
        endReason: 'error',
      }]);
    }

    // 8. Room closed mid-round -> endReason 'closed' with outcomes so far
    {
      const rt = runtime = createChatRuntime({ api: ['alice', 'bob'] });
      const room = rt.createRoom('R8', ['alice', 'bob']);
      const events = collect(rt.responder);
      const gate = deferred();
      const firstStarted = deferred();
      rt.script('alice', async function* () {
        firstStarted.resolve();
        await gate.promise;
        yield '{"public":"first","whispers":[]}';
      });
      rt.script('bob', publicReply('never'));
      const msg = rt.messages.append({
        channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: 'hi',
      });
      const pending = rt.responder.enqueueRound(room, msg, 'user_message');
      await firstStarted.promise;
      rt.responder.closeRoom(room.id);
      gate.resolve();
      await pending;
      expect(events).toHaveLength(1);
      expect(events[0]?.endReason).toBe('closed');
      expect(rt.callsFor('bob')).toHaveLength(0);
      rt.close();
      runtime = null;
    }

    // 9. Stopped mid-auto-round -> endReason 'stopped'
    {
      const rt = runtime = createChatRuntime({ api: ['alice', 'bob'] });
      const room = rt.createRoom('R9', ['alice', 'bob']);
      const events = collect(rt.responder);
      const gate = deferred();
      const started = deferred();
      rt.script('alice', async function* () {
        started.resolve();
        await gate.promise;
        yield '{"public":"first","whispers":[]}';
      });
      rt.script('bob', publicReply('skipped'));
      const adv = makeRoundAdvanced(rt, room.id);
      const pending = rt.responder.enqueueRound(room, adv, 'auto');
      await started.promise;
      rt.responder.stopAfterCurrentTurn(room.id);
      gate.resolve();
      await pending;
      expect(events).toEqual([{
        channelId: room.id,
        source: { messageId: adv.id, kind: 'auto' },
        outcomes: ['spoke'],
        endReason: 'stopped',
      }]);
      rt.close();
      runtime = null;
    }
  });

  it('stopAfterCurrentTurn finishes the speaking turn and skips the rest of an auto round', async () => {
    const rt = runtime = createChatRuntime({ api: ['alice', 'bob', 'carol'] });
    const room = rt.createRoom('Auto', ['alice', 'bob', 'carol']);
    const events: RoundFinishedEvent[] = [];
    rt.responder.on(ROUND_FINISHED_EVENT, (ev: RoundFinishedEvent) => events.push(ev));

    const started = deferred();
    const gate = deferred();
    rt.script('alice', async function* () {
      started.resolve();
      await gate.promise;
      yield '{"public":null,"whispers":[]}';
    });
    rt.script('bob', publicReply('bob'));
    rt.script('carol', publicReply('carol'));

    const adv = makeRoundAdvanced(rt, room.id);
    rt.db.prepare(
      "INSERT INTO chat_whisper_rounds (channel_id, user_message_id, status, created_at, updated_at) VALUES (?, ?, 'running', 1, 1)",
    ).run(room.id, adv.id);

    const pending = rt.responder.enqueueRound(room, adv, 'auto');
    await started.promise;
    rt.responder.stopAfterCurrentTurn(room.id);
    gate.resolve();
    await pending;

    expect(rt.callsFor('alice')).toHaveLength(1);
    expect(rt.callsFor('bob')).toHaveLength(0);
    expect(rt.callsFor('carol')).toHaveLength(0);
    expect(events).toEqual([{
      channelId: room.id,
      source: { messageId: adv.id, kind: 'auto' },
      outcomes: ['silent'],
      endReason: 'stopped',
    }]);
    expect(rt.roundStatus(adv.id)).toBe('finished');
    // Must not emit round_all_silent for a stopped round even if the single turn was silent.
    expect(rt.silences(room.id)).not.toContain('round_all_silent:system');
  });

  it('stopAfterCurrentTurn does not cut a user_message, narration or pass round', async () => {
    for (const kind of ['user_message', 'narration', 'pass'] as const) {
      const rt = runtime = createChatRuntime({ api: ['alice', 'bob'] });
      const room = rt.createRoom(`Room-${kind}`, ['alice', 'bob']);
      const events: RoundFinishedEvent[] = [];
      rt.responder.on(ROUND_FINISHED_EVENT, (ev: RoundFinishedEvent) => events.push(ev));

      const started = deferred();
      const gate = deferred();
      rt.script('alice', async function* () {
        started.resolve();
        await gate.promise;
        yield '{"public":"a","whispers":[]}';
      });
      rt.script('bob', publicReply('b'));

      let source: Message;
      if (kind === 'user_message') {
        source = rt.messages.append({
          channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: 'hi',
        });
      } else if (kind === 'pass') {
        source = rt.messages.append({
          channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user',
          content: CHAT_PASS_CODE, meta: { chatPass: CHAT_PASS_CODE },
        });
      } else {
        source = rt.messages.append({
          channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
          content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'story' } },
        });
      }

      const pending = rt.responder.enqueueRound(room, source, kind);
      await started.promise;
      rt.responder.stopAfterCurrentTurn(room.id);
      gate.resolve();
      await pending;

      expect(rt.callsFor('bob'), kind).toHaveLength(1);
      expect(events[0]?.endReason, kind).toBe('completed');
      rt.close();
      runtime = null;
    }
  });

  it('queuedRoundCount counts rounds behind the running one', async () => {
    const rt = runtime = createChatRuntime({ api: ['alice'] });
    const room = rt.createRoom('Queue', ['alice']);
    const firstStarted = deferred();
    const firstGate = deferred();
    const secondStarted = deferred();
    const secondGate = deferred();

    const step = (started: { resolve: () => void }, gate: { promise: Promise<void> }, text: string): ModelStep =>
      async function* () {
        started.resolve();
        await gate.promise;
        yield JSON.stringify({ public: text, whispers: [] });
      };
    rt.script('alice', step(firstStarted, firstGate, '1'), step(secondStarted, secondGate, '2'), publicReply('3'));

    const m1 = rt.messages.append({ channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: '1' });
    const m2 = rt.messages.append({ channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: '2' });
    const m3 = rt.messages.append({ channelId: room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: '3' });

    const p1 = rt.responder.enqueueRound(room, m1, 'user_message');
    await firstStarted.promise;
    expect(rt.responder.queuedRoundCount(room.id)).toBe(0);

    const p2 = rt.responder.enqueueRound(room, m2, 'user_message');
    const p3 = rt.responder.enqueueRound(room, m3, 'user_message');
    expect(rt.responder.queuedRoundCount(room.id)).toBe(2);

    firstGate.resolve();
    await secondStarted.promise;
    expect(rt.responder.queuedRoundCount(room.id)).toBe(1);

    secondGate.resolve();
    await Promise.all([p1, p2, p3]);
    expect(rt.responder.queuedRoundCount(room.id)).toBe(0);
  });

  it('keeps stream:chat-round on and off as before', async () => {
    const rt = runtime = createChatRuntime({ api: ['alice'] });
    const room = rt.createRoom('Signal', ['alice']);
    rt.script('alice', silentTurn());
    await rt.sendUser(room, 'hello');
    expect(rt.timeline(room.id)).toEqual(['round:true', 'alice:writing', 'alice:idle', 'round:false']);
  });
});
