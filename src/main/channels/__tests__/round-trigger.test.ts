import { EventEmitter } from 'node:events';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutoRunState } from '../../../shared/auto-run-types';
import { CHAT_ROUND_ADVANCED_CODE, type Message } from '../../../shared/message-types';
import { roomControlRejectionOf } from '../../../shared/room-control-types';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import {
  handleMessageAppend,
  setMessageServiceAccessor,
  setRoundTriggerRegistryAccessor,
} from '../../ipc/handlers/message-handler';
import {
  handleRoomArchive,
  setChatRoomServiceAccessor,
  setRoomArchiveRoundTriggerAccessor,
} from '../../ipc/handlers/room-handler';
import { setRoomViewDepsAccessor } from '../../ipc/handlers/room-control-handler';
import { ChannelRepository } from '../channel-repository';
import { ChannelService } from '../channel-service';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { ChatWhisperRoundRepository } from '../chat-whisper-round-repository';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';
import type { RoomActivityProbe } from '../room-activity-probe';
import type { RoundEnqueuer } from '../room-auto-responder';
import { RoomSeatRepository } from '../room-seat-repository';
import { RoomSeatService } from '../room-seat-service';
import {
  GAME_OWNER_CHANGED_EVENT,
  RoundTriggerRegistry,
  type GameRoundTrigger,
} from '../round-trigger';
import {
  GameNotReleasedError,
  RoundClaimLostError,
  RoundSourceInvalidError,
  RoundTriggerConflictError,
} from '../round-trigger-errors';

describe('RoundTriggerRegistry and game ownership contract (spec 2026-12-10 §1-5)', () => {
  let db: Database.Database;
  let channels: ChannelService;
  let rooms: ChatRoomService;
  let messages: MessageService;
  let seats: RoomSeatService;
  let claims: ChatWhisperRoundRepository;
  let enqueuer: {
    enqueueRound: ReturnType<typeof vi.fn<RoundEnqueuer['enqueueRound']>>;
    isRoundActive: ReturnType<typeof vi.fn<RoundEnqueuer['isRoundActive']>>;
  };
  let probeState: {
    roundActive: boolean;
    userWhisperRunning: boolean;
    autoRun: AutoRunState['kind'];
    runningVote: boolean;
    pendingBallot: boolean;
  };
  let probe: RoomActivityProbe;
  let registry: RoundTriggerRegistry;

  function seedRoom(id = 'room-1', seat: 'player' | 'spectator' = 'player'): void {
    insertChannel(db, id, null, 'user');
    db.prepare('INSERT INTO chat_rooms (channel_id, created_at) VALUES (?, 1)').run(id);
    seats.insertInitialSeat(id, USER_SEAT_HOLDER, seat);
  }

  function makeGameTrigger(
    gameId = 'g1',
    overrides: Partial<GameRoundTrigger> = {},
  ): GameRoundTrigger {
    return {
      owner: { kind: 'game', game: 'mafia', gameId },
      acceptUserMessage: vi.fn<GameRoundTrigger['acceptUserMessage']>((channelId, _holder, input) => ({
        id: 'game-msg', channelId, meetingId: null, authorId: 'user', authorKind: 'user' as const,
        role: 'user' as const, content: input.content, meta: null, createdAt: 1, visibility: 'public' as const,
      })),
      endForArchive: vi.fn(),
      ...overrides,
    };
  }

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    insertProvider(db, 'alice');
    const channelRepo = new ChannelRepository(db);
    channels = new ChannelService(channelRepo);
    const roomRepo = new ChatRoomRepository(db, channelRepo);
    rooms = new ChatRoomService(roomRepo, channelRepo, { get: () => undefined }, {
      getProfile: () => { throw new Error('unused'); },
    });
    messages = new MessageService(new MessageRepository(db), {
      assertAppendAllowed: (channelId) => rooms.assertAppendAllowed(channelId),
    });
    seats = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 100 });
    claims = new ChatWhisperRoundRepository(db);
    enqueuer = {
      enqueueRound: vi.fn(() => Promise.resolve()),
      isRoundActive: vi.fn(() => false),
    };
    probeState = {
      roundActive: false,
      userWhisperRunning: false,
      autoRun: 'idle',
      runningVote: false,
      pendingBallot: false,
    };
    probe = {
      isRoundActive: () => probeState.roundActive,
      hasUserWhisperReplyRunning: () => probeState.userWhisperRunning,
      autoRunState: () => probeState.autoRun,
      hasRunningVote: () => probeState.runningVote,
      hasPendingUserBallot: () => probeState.pendingBallot,
    };
    registry = new RoundTriggerRegistry({
      seats, messages, channels, rooms, claims, enqueuer, probe, now: () => 100,
    });
    setRoomViewDepsAccessor(() => ({
      seats,
      options: { getOptions: () => ({ whisperVisibility: 'visible', progressionMode: 'manual' }) },
      roundTrigger: registry,
    }));
    seedRoom('room-1');
  });

  afterEach(() => db.close());

  it('returns the default chat trigger when nothing is registered', () => {
    expect(registry.getRoundTrigger('room-1').owner).toEqual({ kind: 'chat' });
    expect(registry.gameOwnerOf('room-1')).toBeNull();
  });

  it('rejects a second game with RoundTriggerConflictError game_in_progress', () => {
    registry.registerGameTrigger('room-1', makeGameTrigger('g1'));
    let caught: unknown;
    try {
      registry.registerGameTrigger('room-1', makeGameTrigger('g2'));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RoundTriggerConflictError);
    expect((caught as RoundTriggerConflictError).reason).toBe('game_in_progress');
  });

  it('rejects registration while a round runs or a user whisper reply runs with round_running', () => {
    probeState.roundActive = true;
    expect(() => registry.registerGameTrigger('room-1', makeGameTrigger())).toThrow(RoundTriggerConflictError);
    try { registry.registerGameTrigger('room-1', makeGameTrigger()); } catch (err) {
      expect((err as RoundTriggerConflictError).reason).toBe('round_running');
    }

    probeState.roundActive = false;
    probeState.userWhisperRunning = true;
    try { registry.registerGameTrigger('room-1', makeGameTrigger()); } catch (err) {
      expect((err as RoundTriggerConflictError).reason).toBe('round_running');
    }
  });

  it('rejects registration while auto run is running or pausing with auto_run_running', () => {
    for (const state of ['running', 'pausing'] as const) {
      probeState.autoRun = state;
      let caught: unknown;
      try { registry.registerGameTrigger('room-1', makeGameTrigger()); } catch (err) { caught = err; }
      expect(caught).toBeInstanceOf(RoundTriggerConflictError);
      expect((caught as RoundTriggerConflictError).reason).toBe('auto_run_running');
    }
  });

  it('rejects registration while a vote runs with vote_in_progress', () => {
    probeState.runningVote = true;
    let caught: unknown;
    try { registry.registerGameTrigger('room-1', makeGameTrigger()); } catch (err) { caught = err; }
    expect(caught).toBeInstanceOf(RoundTriggerConflictError);
    expect((caught as RoundTriggerConflictError).reason).toBe('vote_in_progress');
  });

  it('emits game-owner-changed on register and on release, and startRound works after release', () => {
    const events: unknown[] = [];
    registry.on(GAME_OWNER_CHANGED_EVENT, (ev) => events.push(ev));

    const release = registry.registerGameTrigger('room-1', makeGameTrigger('g1'));
    expect(registry.gameOwnerOf('room-1')).toEqual({ game: 'mafia', gameId: 'g1' });
    expect(events).toEqual([{ channelId: 'room-1', gameOwner: { game: 'mafia', gameId: 'g1' } }]);

    release();
    expect(registry.gameOwnerOf('room-1')).toBeNull();
    expect(events).toEqual([
      { channelId: 'room-1', gameOwner: { game: 'mafia', gameId: 'g1' } },
      { channelId: 'room-1', gameOwner: null },
    ]);
    expect(() => release()).toThrow('Game trigger already released');

    const { sourceMessageId } = registry.startRound('room-1', { kind: 'advance' });
    expect(sourceMessageId).toBeTruthy();
    expect(enqueuer.enqueueRound).toHaveBeenCalledOnce();
  });

  it('startRound calls assertNoGameOwner first and writes no advance row', () => {
    registry.registerGameTrigger('room-1', makeGameTrigger('g1'));
    let caught: unknown;
    try { registry.startRound('room-1', { kind: 'advance' }); } catch (err) { caught = err; }
    expect(roomControlRejectionOf(caught)).toBe('game_in_progress');
    const count = (db.prepare('SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?').get('room-1') as { n: number }).n;
    expect(count).toBe(0);
    expect(enqueuer.enqueueRound).not.toHaveBeenCalled();
  });

  it('throws RoundSourceInvalidError for a failure notice source', () => {
    const notice = messages.append({
      channelId: 'room-1', meetingId: null, authorId: 'alice', authorKind: 'member', role: 'system',
      content: 'timeout', meta: { chatError: 'timeout', chatErrorScope: 'public_turn' },
    });
    expect(() => registry.startRound('room-1', { kind: 'user_message', messageId: notice.id }))
      .toThrow(RoundSourceInvalidError);
    expect(enqueuer.enqueueRound).not.toHaveBeenCalled();
  });

  it('warns and enqueues nothing when the same user source is started twice', () => {
    const userRow = messages.append({
      channelId: 'room-1', meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: 'hi',
    });
    const first = registry.startRound('room-1', { kind: 'user_message', messageId: userRow.id });
    const second = registry.startRound('room-1', { kind: 'user_message', messageId: userRow.id });
    expect(first.sourceMessageId).toBe(userRow.id);
    expect(second.sourceMessageId).toBe(userRow.id);
    expect(enqueuer.enqueueRound).toHaveBeenCalledTimes(1);
  });

  it('throws RoundClaimLostError when an advance claim returns false', () => {
    const losingRegistry = new RoundTriggerRegistry({
      seats, messages, channels, rooms,
      claims: { claim: () => false },
      enqueuer, probe, now: () => 100,
    });
    expect(() => losingRegistry.startRound('room-1', { kind: 'advance' })).toThrow(RoundClaimLostError);
    expect(enqueuer.enqueueRound).not.toHaveBeenCalled();
  });

  it('claims before enqueueing so a queued round is already running and interruptRunning marks it interrupted', () => {
    const { sourceMessageId } = registry.startRound('room-1', { kind: 'advance' });
    expect(claims.status('room-1', sourceMessageId)).toBe('running');
    expect(messages.get(sourceMessageId)?.content).toBe(CHAT_ROUND_ADVANCED_CODE);

    claims.interruptRunning();
    expect(claims.status('room-1', sourceMessageId)).toBe('interrupted');
  });

  it('room:archive calls endForArchive before the archive transaction', () => {
    setChatRoomServiceAccessor(() => rooms);
    setRoomArchiveRoundTriggerAccessor(() => registry);

    const handle: { release: (() => void) | null } = { release: null };
    const endForArchive = vi.fn(() => {
      // Room must still be open here so appending a closing game message succeeds.
      messages.append({
        channelId: 'room-1', meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
        content: 'game_ended',
      });
      handle.release?.();
    });
    handle.release = registry.registerGameTrigger('room-1', makeGameTrigger('g1', { endForArchive }));

    const res = handleRoomArchive({ channelId: 'room-1' });
    expect(endForArchive).toHaveBeenCalledOnce();
    expect(res.room.archivedAt).not.toBeNull();
    expect(registry.gameOwnerOf('room-1')).toBeNull();
  });

  it('does not archive when endForArchive throws or when the game stays registered', () => {
    setChatRoomServiceAccessor(() => rooms);
    setRoomArchiveRoundTriggerAccessor(() => registry);

    const release1 = registry.registerGameTrigger('room-1', makeGameTrigger('g1', {
      endForArchive: () => { throw new Error('save failed'); },
    }));
    expect(() => handleRoomArchive({ channelId: 'room-1' })).toThrow('save failed');
    expect(rooms.get('room-1')?.archivedAt).toBeNull();
    release1();

    registry.registerGameTrigger('room-1', makeGameTrigger('g2', {
      endForArchive: () => { /* forgot to call release */ },
    }));
    expect(() => handleRoomArchive({ channelId: 'room-1' })).toThrow(GameNotReleasedError);
    expect(rooms.get('room-1')?.archivedAt).toBeNull();
  });

  it('archives a room without a game as before', () => {
    setChatRoomServiceAccessor(() => rooms);
    setRoomArchiveRoundTriggerAccessor(() => registry);

    const res = handleRoomArchive({ channelId: 'room-1' });
    expect(res.room.archivedAt).not.toBeNull();
  });

  it('message:append goes to the game trigger while a game owns the room', () => {
    setMessageServiceAccessor(() => messages);
    setRoundTriggerRegistryAccessor(() => registry);

    const gameTrigger = makeGameTrigger('g1');
    registry.registerGameTrigger('room-1', gameTrigger);

    const result = handleMessageAppend({ channelId: 'room-1', content: 'vote bob' });
    expect(gameTrigger.acceptUserMessage).toHaveBeenCalledWith(
      'room-1',
      USER_SEAT_HOLDER,
      { channelId: 'room-1', content: 'vote bob' },
    );
    expect(result.message.id).toBe('game-msg');
  });

  it('chat trigger accepts player speech and refuses spectator speech', () => {
    setMessageServiceAccessor(() => messages);
    setRoundTriggerRegistryAccessor(() => registry);

    const saved = handleMessageAppend({ channelId: 'room-1', content: 'hello' });
    expect(saved.message.content).toBe('hello');

    seats.writeSeat('room-1', USER_SEAT_HOLDER, 'spectator');
    let caught: unknown;
    try {
      handleMessageAppend({ channelId: 'room-1', content: 'blocked' });
    } catch (err) {
      caught = err;
    }
    expect(roomControlRejectionOf(caught)).toBe('spectator_cannot_send');
    void EventEmitter;
    void (null as Message | null);
  });
});
