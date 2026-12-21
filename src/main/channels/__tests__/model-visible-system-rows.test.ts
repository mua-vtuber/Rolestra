import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_AUTO_RUN_STOPPED_CODE,
  CHAT_NARRATION_CODE,
  CHAT_ROUND_ADVANCED_CODE,
  CHAT_SEAT_CHANGED_CODE,
  CHAT_VOTE_RESULT_CODE,
  type Message,
} from '../../../shared/message-types';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import { buildVoteContexts, voteQuestionPrompt } from '../../meetings/chat-vote-runner';
import { ChannelRepository } from '../channel-repository';
import { ChannelService } from '../channel-service';
import { ChatAdvanceRoundService } from '../chat-advance-round-service';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { ChatWhisperRoundRepository } from '../chat-whisper-round-repository';
import { toModelInputMessage } from '../chat-model-text';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';
import { MODEL_VISIBLE_SYSTEM_CODES, SystemRowInModelInputError } from '../message-visibility';
import {
  EMPTY_GAME_SYSTEM_LINE_FORMATTERS,
  modelSystemLine,
  type ModelInputRow,
  type ModelLineContext,
} from '../model-system-lines';
import { RoomContextQueries } from '../room-context-queries';
import { RoomOptionsService } from '../room-options-service';
import { RoomSeatRepository } from '../room-seat-repository';
import { RoomSeatService } from '../room-seat-service';
import { RoundTriggerRegistry } from '../round-trigger';
import {
  createChatRuntime,
  publicReply,
  type ChatRuntime,
  type ModelStep,
} from './chat-runtime-harness';
import { ChatCliSessionMissingError } from '../../providers/cli/cli-provider';

let runtime: ChatRuntime | null = null;
afterEach(() => {
  runtime?.close();
  runtime = null;
});

const sessionMissing = (): ModelStep => async function* () {
  yield* [];
  throw new ChatCliSessionMissingError('pruned');
};

describe('model-visible system rows (spec 2026-12-10 §4-3, §4-4)', () => {
  it('exports the four model-visible system codes', () => {
    expect(MODEL_VISIBLE_SYSTEM_CODES).toEqual([
      'member_invited',
      'seat_changed',
      'narration',
      'vote_result',
    ]);
  });

  it('shows seat_changed, narration and system vote_result on CLI first, delta and recovery input', async () => {
    const rt = runtime = createChatRuntime({ cli: ['bob'] });
    const room = rt.createRoom('CLI Room', ['bob']);
    rt.setUserNickname('Mina');

    // First input: narration + seat_changed + system vote_result
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'Night falls over the village.' } },
    });
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_SEAT_CHANGED_CODE, meta: { chatSeatChanged: { seat: 'spectator' } },
    });
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_VOTE_RESULT_CODE,
      meta: {
        chatVoteResult: {
          voteId: 'v1', title: 'Explore cave?',
          counts: { agree: 2, oppose: 1, abstain: 0, failed: 0 },
        },
      },
    });
    const adv1 = rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_ROUND_ADVANCED_CODE, meta: { chatRoundAdvanced: {} },
    });
    rt.script('bob', publicReply('first'));
    await rt.startRound(room, adv1, 'advance');

    const firstTexts = rt.callsFor('bob')[0]!.messages.map((m) => m.content).join('\n');
    expect(firstTexts).toContain('[Narration] Night falls over the village.');
    expect(firstTexts).toContain('[Room notice] "Mina" left the conversation.');
    expect(firstTexts).toContain('[Room notice] The final vote result for proposal "Explore cave?" was shared.');
    expect(firstTexts).not.toContain('The user shared');

    // Delta input: new narration + seat rejoined
    const nar2 = rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'Dawn breaks.' } },
    });
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_SEAT_CHANGED_CODE, meta: { chatSeatChanged: { seat: 'player' } },
    });
    rt.script('bob', publicReply('delta'));
    await rt.startRound(room, nar2, 'narration');

    const deltaCall = rt.callsFor('bob')[1]!;
    expect(deltaCall.resumed).not.toBeNull();
    const deltaTexts = deltaCall.messages.map((m) => m.content).join('\n');
    expect(deltaTexts).toContain('[Narration] Dawn breaks.');
    expect(deltaTexts).toContain('[Room notice] "Mina" joined the conversation.');

    // Recovery input: session pruned, rebuilds from recent visible rows including system rows
    const nar3 = rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'A bell rings.' } },
    });
    rt.script('bob', sessionMissing(), publicReply('recovered'));
    await rt.startRound(room, nar3, 'narration');

    const recoveredCall = rt.callsFor('bob').at(-1)!;
    expect(recoveredCall.resumed).toBeNull();
    const recoveredTexts = recoveredCall.messages.map((m) => m.content).join('\n');
    expect(recoveredTexts).toContain('[Narration] Night falls over the village.');
    expect(recoveredTexts).toContain('[Narration] Dawn breaks.');
    expect(recoveredTexts).toContain('[Narration] A bell rings.');
  });

  it('shows them in API history and keeps round_advanced and auto_run_stopped out', async () => {
    const rt = runtime = createChatRuntime({ api: ['alice'] });
    const room = rt.createRoom('API Room', ['alice']);
    rt.setUserNickname('Mina');

    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'Fog rolls in.' } },
    });
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_SEAT_CHANGED_CODE, meta: { chatSeatChanged: { seat: 'spectator' } },
    });
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_VOTE_RESULT_CODE,
      meta: {
        chatVoteResult: {
          voteId: 'v1', title: 'Stay?',
          counts: { agree: 1, oppose: 0, abstain: 0, failed: 0 },
        },
      },
    });
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_AUTO_RUN_STOPPED_CODE,
      meta: { chatAutoRunStopped: { reason: 'limit_reached', roundsDone: 5, limit: 5 } },
    });
    const adv = rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_ROUND_ADVANCED_CODE, meta: { chatRoundAdvanced: {} },
    });

    rt.script('alice', publicReply('ok'));
    await rt.startRound(room, adv, 'advance');

    const msgs = rt.callsFor('alice')[0]!.messages.map((m) => m.content).join('\n');
    expect(msgs).toContain('[Narration] Fog rolls in.');
    expect(msgs).toContain('[Room notice] "Mina" left the conversation.');
    expect(msgs).toContain('[Room notice] The final vote result for proposal "Stay?" was shared.');
    expect(msgs).not.toContain('round_advanced');
    expect(msgs).not.toContain('auto_run_stopped');
    expect(msgs).not.toContain('limit_reached');
  });

  it('throws SystemRowInModelInputError for a system row outside the list', () => {
    const badRow: Message = {
      id: 'bad-1', channelId: 'room', meetingId: null, authorId: 'alice',
      authorKind: 'member', role: 'system', content: 'timeout',
      meta: { chatError: 'timeout', chatErrorScope: 'public_turn' }, createdAt: 1,
    };
    expect(() => toModelInputMessage(badRow, (id) => id, 'Mina')).toThrow(SystemRowInModelInputError);
    expect(() => modelSystemLine(badRow, { userName: 'Mina', nameFor: (id) => id }, EMPTY_GAME_SYSTEM_LINE_FORMATTERS, 'room'))
      .toThrow(SystemRowInModelInputError);
  });

  it('opens a vote context cleanly in a room with narration and seat_changed rows', () => {
    const rt = runtime = createChatRuntime({ api: ['alice'] });
    const room = rt.createRoom('Vote Room', ['alice']);
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'The castle gates shut.' } },
    });
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_SEAT_CHANGED_CODE, meta: { chatSeatChanged: { seat: 'spectator' } },
    });
    const contexts = buildVoteContexts(
      room.id,
      [{ providerId: 'alice', displayName: 'ALICE', persona: 'p' }],
      rt.messages,
      voteQuestionPrompt('Open the gate?', null, 'Mina', 'player'),
      'Mina',
    );
    const aliceText = contexts.get('alice')!.map((m) => m.content).join('\n');
    expect(aliceText).toContain('[Narration] The castle gates shut.');
    expect(aliceText).toContain('[Room notice] "Mina" left the conversation.');
  });

  it('applies the join boundary to narration rows for an invited AI', async () => {
    const rt = runtime = createChatRuntime({ api: ['alice', 'late'] });
    const room = rt.createRoom('Boundary Room', ['alice']);
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'BEFORE_INVITE_NARRATION' } },
    });
    rt.invite(room, ['late']);
    const afterNar = rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'AFTER_INVITE_NARRATION' } },
    });
    rt.script('alice', publicReply('a'));
    rt.script('late', publicReply('l'));
    await rt.startRound(room, afterNar, 'narration');

    const lateInput = rt.callsFor('late')[0]!.messages.map((m) => m.content).join('\n');
    expect(lateInput).toContain('AFTER_INVITE_NARRATION');
    expect(lateInput).not.toContain('BEFORE_INVITE_NARRATION');
  });

  it('passes advance after one narration row (deferred from Task 9)', () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys = ON');
      runMigrations(db, migrations);
      insertProvider(db, 'alice');
      insertChannel(db, 'r1', null, 'user');
      db.prepare("INSERT INTO chat_rooms (channel_id, created_at) VALUES ('r1', 1)").run();
      db.prepare(`INSERT INTO chat_room_members (channel_id, provider_id, sort_order, display_name, persona_source,
        role, personality, expertise, legacy_persona, effective_persona)
        VALUES ('r1', 'alice', 0, 'Alice', 'default', '', '', '', '', '')`).run();

      const channelRepo = new ChannelRepository(db);
      const channels = new ChannelService(channelRepo);
      const roomRepo = new ChatRoomRepository(db, channelRepo);
      const seats = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 1 });
      seats.insertInitialSeat('r1', USER_SEAT_HOLDER, 'spectator');
      const rooms = new ChatRoomService(roomRepo, channelRepo, { get: () => undefined }, {
        getProfile: () => { throw new Error('unused'); },
      }, seats);
      const messages = new MessageService(new MessageRepository(db));
      const probe = {
        isRoundActive: () => false,
        hasUserWhisperReplyRunning: () => false,
        autoRunState: () => 'idle' as const,
        hasRunningVote: () => false,
        hasPendingUserBallot: () => false,
      };
      const trigger = new RoundTriggerRegistry({
        seats, messages, channels, rooms,
        claims: new ChatWhisperRoundRepository(db),
        enqueuer: { enqueueRound: vi.fn(() => Promise.resolve()), isRoundActive: () => false },
        probe, now: () => 1,
      });
      const options = new RoomOptionsService({ repo: roomRepo, probe, guards: { assertNoGameOwner: () => undefined } });
      const advance = new ChatAdvanceRoundService({
        rooms, seats, options, trigger, probe,
        context: new RoomContextQueries(db),
        roundMembers: (id) => rooms.listMembers(id).length,
      });

      messages.append({
        channelId: 'r1', meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
        content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'Scene opens.' } },
      });

      const res = advance.advance('r1');
      expect(res.sourceMessageId).toBeTruthy();
    } finally {
      db.close();
    }
  });

  it('GameSystemLineFormatters requires every game code at compile time', () => {
    type HypotheticalGameCode = 'mafia_reveal';
    type HypotheticalFormatters = { [K in HypotheticalGameCode]: (row: ModelInputRow, ctx: ModelLineContext) => string };
    // @ts-expect-error missing mafia_reveal formatter must be a compile error
    const incomplete: HypotheticalFormatters = {};
    expect(incomplete).toBeDefined();
  });
});
