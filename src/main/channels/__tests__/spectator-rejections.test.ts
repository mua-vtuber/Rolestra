import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { asAbsolutePath } from '../../../shared/absolute-path';
import type { MemberProfile } from '../../../shared/member-profile-types';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertProvider } from '../../database/__tests__/_helpers';
import { ChatVoteRepository } from '../../meetings/chat-vote-repository';
import { ChatVoteService } from '../../meetings/chat-vote-service';
import type { BaseProvider } from '../../providers/provider-interface';
import { ChannelRepository } from '../channel-repository';
import { ChannelService } from '../channel-service';
import { ChatPassService } from '../chat-pass-service';
import { ChatRoomInviteService } from '../chat-room-invite-service';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { ChatUserWhisperReplyRepository } from '../chat-user-whisper-reply-repository';
import { ChatWhisperRoundRepository } from '../chat-whisper-round-repository';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';
import type { RoomActivityProbe } from '../room-activity-probe';
import { RoomControlRejectedError } from '../room-control-errors';
import type { RoomInputGuards } from '../room-input-guards';
import { RoomSeatRepository } from '../room-seat-repository';
import { RoomSeatService } from '../room-seat-service';
import { RoundTriggerRegistry, type GameRoundTrigger } from '../round-trigger';
import { UserWhisperService } from '../user-whisper-service';

const INSTRUCTIONS_DIR = asAbsolutePath('C:/chat-cli-instructions', 'spectator-rejections-test');

function setup(initialSeat: 'player' | 'spectator' = 'spectator') {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations);
  insertProvider(db, 'alice');
  insertProvider(db, 'bob');

  const providers = new Map<string, BaseProvider>();
  for (const id of ['alice', 'bob']) {
    providers.set(id, {
      id, type: 'api', displayName: id.toUpperCase(), persona: '',
      config: { type: 'api' }, resetConversationContext: vi.fn(),
      cooldown: async () => undefined,
      streamCompletion: async function* () {
        yield JSON.stringify({ opinion: 'ok', vote: 'agree' });
      },
    } as unknown as BaseProvider);
  }
  const providerLookup = { get: (id: string) => providers.get(id) };
  const profiles = {
    getProfile: (providerId: string) => ({
      providerId, characterSheet: '', avatarKind: 'default',
      avatarData: null, statusOverride: null, updatedAt: 0,
    } as MemberProfile),
  };

  const channelRepo = new ChannelRepository(db);
  const channels = new ChannelService(channelRepo);
  const roomRepo = new ChatRoomRepository(db, channelRepo);
  const seats = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 1 });
  const rooms = new ChatRoomService(roomRepo, channelRepo, providerLookup, profiles, seats);
  const messages = new MessageService(new MessageRepository(db), {
    assertAppendAllowed: (channelId) => rooms.assertAppendAllowed(channelId),
  });
  const replies = new ChatUserWhisperReplyRepository(db);

  let roundActive = false;
  const voteRepo = new ChatVoteRepository(db);
  const probe: RoomActivityProbe = {
    isRoundActive: () => roundActive,
    hasUserWhisperReplyRunning: () => false,
    autoRunState: () => 'idle',
    hasRunningVote: (id) => voteRepo.hasRunningVote(id),
    hasPendingUserBallot: (id) => voteRepo.hasPendingUserBallot(id),
  };

  const trigger = new RoundTriggerRegistry({
    seats, messages, channels, rooms,
    claims: new ChatWhisperRoundRepository(db),
    enqueuer: { enqueueRound: vi.fn(() => Promise.resolve()), isRoundActive: () => roundActive },
    probe, now: () => 1,
  });

  const guards: RoomInputGuards = {
    assertNoGameOwner: (channelId) => trigger.assertNoGameOwner(channelId),
    assertUserCanSpeak: (channelId) => seats.assertUserCanSpeak(channelId),
    assertUserCanVote: (channelId) => seats.assertUserCanVote(channelId),
  };

  const passes = new ChatPassService({
    channels, rooms, messages,
    rounds: { hasActiveRound: () => roundActive },
    guards,
  });
  const whispers = new UserWhisperService({
    channels, rooms, providerLookup, messages, replies,
    responder: { replyToUserWhisper: vi.fn(() => Promise.resolve()) },
    guards,
  });
  const invites = new ChatRoomInviteService(roomRepo, providerLookup, profiles, messages, () => 'User', guards);
  const votes = new ChatVoteService(
    voteRepo, rooms, messages, () => 'User', providerLookup,
    (provider) => provider, () => 'C:/consensus', INSTRUCTIONS_DIR, 5000,
    {
      append: (input) => messages.append(input),
      assertWritable: (id) => rooms.assertAppendAllowed(id),
      startVoteResultRound: () => undefined,
    },
    guards,
  );

  const room = rooms.create({
    name: 'Test Room',
    participants: [{ providerId: 'alice', personaSource: 'default' }],
    userSeat: initialSeat,
    progressionMode: 'manual',
    autoRoundLimit: null,
  });

  const registerGame = (): (() => void) => {
    const gameTrigger: GameRoundTrigger = {
      owner: { kind: 'game', game: 'mafia', gameId: 'g-1' },
      acceptUserMessage: () => { throw new Error('unused'); },
      endForArchive: () => undefined,
    };
    return trigger.registerGameTrigger(room.id, gameTrigger);
  };

  return {
    db, room, rooms, seats, messages, trigger, passes, whispers, invites, votes, voteRepo,
    setRoundActive: (v: boolean) => { roundActive = v; },
    registerGame,
    close: () => { db.close(); },
  };
}

let ctx: ReturnType<typeof setup> | null = null;
afterEach(() => {
  ctx?.close();
  ctx = null;
});

function expectControlReject(fn: () => unknown, code: string): void {
  try {
    fn();
    expect.unreachable(`Expected RoomControlRejectedError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(RoomControlRejectedError);
    expect((err as RoomControlRejectedError).code).toBe(code);
  }
}

describe('spectator rejections and game input guards (spec 2026-12-10 §1-5, §5-1, §5-2)', () => {
  it('rejects message:append from a spectator with spectator_cannot_send', () => {
    ctx = setup('spectator');
    const chatTrigger = ctx.trigger.getRoundTrigger(ctx.room.id);
    expectControlReject(
      () => chatTrigger.acceptUserMessage(ctx!.room.id, USER_SEAT_HOLDER, {
        channelId: ctx!.room.id, content: 'hello',
      }),
      'spectator_cannot_send',
    );
  });

  it('rejects chat:send-whisper and chat:pass-turn from a spectator with spectator_cannot_send', () => {
    ctx = setup('spectator');
    expectControlReject(() => ctx!.passes.pass(ctx!.room.id), 'spectator_cannot_send');
    expectControlReject(
      () => ctx!.whispers.send({ channelId: ctx!.room.id, recipientProviderId: 'alice', content: 'psst' }),
      'spectator_cannot_send',
    );
  });

  it('rejects vote:open with participate from a spectator and allows it without participate', () => {
    ctx = setup('spectator');
    expectControlReject(
      () => ctx!.votes.openVote({
        channelId: ctx!.room.id, question: 'Join?', participate: true, proposalId: null,
      }),
      'spectator_cannot_vote',
    );
    const watched = ctx.votes.openVote({
      channelId: ctx.room.id, question: 'Watch?', participate: false, proposalId: null,
    });
    expect(watched.status).toBe('running');
    expect(watched.userBallot).toBeNull();
  });

  it('rejects vote:submitBallot and vote:skipBallot from a spectator with spectator_cannot_vote', () => {
    ctx = setup('player');
    const vote = ctx.votes.openVote({
      channelId: ctx.room.id, question: 'Go?', participate: true, proposalId: null,
    });
    ctx.seats.writeSeat(ctx.room.id, USER_SEAT_HOLDER, 'spectator');
    expectControlReject(
      () => ctx!.votes.submitUserBallot({ questionId: vote.questionId, vote: 'agree', reason: null }),
      'spectator_cannot_vote',
    );
    expectControlReject(
      () => ctx!.votes.skipUserBallot({ questionId: vote.questionId }),
      'spectator_cannot_vote',
    );
  });

  it('rejects vote:restart of a user-ballot vote from a spectator with spectator_cannot_vote', () => {
    ctx = setup('player');
    const vote = ctx.votes.openVote({
      channelId: ctx.room.id, question: 'Restart me?', participate: true, proposalId: null,
    });
    ctx.votes.interruptChannel(ctx.room.id);
    ctx.seats.writeSeat(ctx.room.id, USER_SEAT_HOLDER, 'spectator');
    expectControlReject(
      () => ctx!.votes.restartVote(vote.questionId),
      'spectator_cannot_vote',
    );
  });

  it('rejects pass, whisper, the five vote channels and invite with game_in_progress while a game owns the room', async () => {
    ctx = setup('player');
    const completedVote = ctx.votes.openVote({
      channelId: ctx.room.id, question: 'Prior vote?', participate: false, proposalId: null,
    });
    // Wait for AI vote to finish so no vote is running when game registers.
    for (let i = 0; i < 100 && ctx.votes.getVote(completedVote.questionId)?.status === 'running'; i += 1) {
      await new Promise((r) => setImmediate(r));
    }
    expect(ctx.votes.getVote(completedVote.questionId)?.status).toBe('completed');

    ctx.registerGame();

    expectControlReject(() => ctx!.passes.pass(ctx!.room.id), 'game_in_progress');
    expectControlReject(
      () => ctx!.whispers.send({ channelId: ctx!.room.id, recipientProviderId: 'alice', content: 'psst' }),
      'game_in_progress',
    );
    expectControlReject(
      () => ctx!.invites.invite(ctx!.room.id, [{ providerId: 'bob', personaSource: 'default' }]),
      'game_in_progress',
    );
    expectControlReject(
      () => ctx!.votes.openVote({ channelId: ctx!.room.id, question: 'Q?', participate: false, proposalId: null }),
      'game_in_progress',
    );
    expectControlReject(
      () => ctx!.votes.restartVote(completedVote.questionId),
      'game_in_progress',
    );
    expectControlReject(
      () => ctx!.votes.submitUserBallot({ questionId: completedVote.questionId, vote: 'agree', reason: null }),
      'game_in_progress',
    );
    expectControlReject(
      () => ctx!.votes.skipUserBallot({ questionId: completedVote.questionId }),
      'game_in_progress',
    );
    expectControlReject(
      () => ctx!.votes.sendResult(completedVote.questionId),
      'game_in_progress',
    );
  });

  it('checks in the order of spec 1-5: room_archived -> game_in_progress -> seat -> activity', () => {
    ctx = setup('spectator');
    // Spectator pass while round is active -> seat check comes before round_running
    ctx.setRoundActive(true);
    expectControlReject(() => ctx!.passes.pass(ctx!.room.id), 'spectator_cannot_send');

    // Game + spectator pass -> game_in_progress comes before spectator_cannot_send
    ctx.setRoundActive(false);
    ctx.registerGame();
    expectControlReject(() => ctx!.passes.pass(ctx!.room.id), 'game_in_progress');

    // Archived + game -> room_archived comes before game_in_progress
    ctx.db.prepare('UPDATE chat_rooms SET archived_at = 999 WHERE channel_id = ?').run(ctx.room.id);
    expect(() => ctx!.passes.pass(ctx!.room.id)).toThrow(/room_archived/);
  });

  it('a player keeps every existing behavior (pass succeeds)', () => {
    ctx = setup('player');
    const passRow = ctx.passes.pass(ctx.room.id);
    expect(passRow.content).toBe('user_pass');
  });
});
