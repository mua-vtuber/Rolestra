import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_ROUND_ADVANCED_CODE } from '../../../shared/message-types';
import { roomControlRejectionOf } from '../../../shared/room-control-types';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import { ChannelRepository } from '../channel-repository';
import { ChannelService } from '../channel-service';
import { ChatAdvanceRoundService } from '../chat-advance-round-service';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { ChatWhisperRoundRepository } from '../chat-whisper-round-repository';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';
import type { RoomActivityProbe } from '../room-activity-probe';
import type { RoundEnqueuer } from '../room-auto-responder';
import { RoomContextQueries } from '../room-context-queries';
import { RoomOptionsService } from '../room-options-service';
import { RoomSeatRepository } from '../room-seat-repository';
import { RoomSeatService } from '../room-seat-service';
import { RoundTriggerRegistry, type GameRoundTrigger } from '../round-trigger';

describe('ChatAdvanceRoundService (spec 2026-12-10 §1-3, §1-5)', () => {
  let db: Database.Database;
  let rooms: ChatRoomService;
  let messages: MessageService;
  let seats: RoomSeatService;
  let options: RoomOptionsService;
  let trigger: RoundTriggerRegistry;
  let enqueuer: {
    enqueueRound: ReturnType<typeof vi.fn<RoundEnqueuer['enqueueRound']>>;
    isRoundActive: ReturnType<typeof vi.fn<RoundEnqueuer['isRoundActive']>>;
  };
  let roundActive = false;
  let service: ChatAdvanceRoundService;

  function seedRoom(
    id: string,
    opts: {
      seat?: 'player' | 'spectator';
      progressionMode?: 'manual' | 'auto';
      autoRoundLimit?: number | null;
      archivedAt?: number | null;
      withMember?: boolean;
    } = {},
  ): void {
    insertChannel(db, id, null, 'user');
    db.prepare(`INSERT INTO chat_rooms (channel_id, created_at, archived_at, progression_mode, auto_round_limit)
      VALUES (?, 1, ?, ?, ?)`).run(
      id,
      opts.archivedAt ?? null,
      opts.progressionMode ?? 'manual',
      opts.autoRoundLimit ?? null,
    );
    seats.insertInitialSeat(id, USER_SEAT_HOLDER, opts.seat ?? 'spectator');
    if (opts.withMember !== false) {
      db.prepare(`INSERT INTO chat_room_members (channel_id, provider_id, sort_order, display_name, persona_source,
        role, personality, expertise, legacy_persona, effective_persona)
        VALUES (?, 'alice', 0, 'Alice', 'default', '', '', '', '', '')`).run(id);
    }
  }

  function addPublicContext(channelId: string): void {
    messages.append({
      channelId, meetingId: null, authorId: 'alice', authorKind: 'member', role: 'assistant', content: 'hello',
    });
  }

  function rejectionOf(fn: () => unknown): string | null {
    try {
      fn();
      return null;
    } catch (err) {
      return roomControlRejectionOf(err);
    }
  }

  beforeEach(() => {
    roundActive = false;
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    insertProvider(db, 'alice');
    const channelRepo = new ChannelRepository(db);
    const channels = new ChannelService(channelRepo);
    const roomRepo = new ChatRoomRepository(db, channelRepo);
    rooms = new ChatRoomService(roomRepo, channelRepo, { get: () => undefined }, {
      getProfile: () => { throw new Error('unused'); },
    });
    messages = new MessageService(new MessageRepository(db));
    seats = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 100 });
    enqueuer = {
      enqueueRound: vi.fn(() => Promise.resolve()),
      isRoundActive: vi.fn(() => roundActive),
    };
    const probe: RoomActivityProbe = {
      isRoundActive: () => roundActive,
      hasUserWhisperReplyRunning: () => false,
      autoRunState: () => 'idle',
      hasRunningVote: () => false,
      hasPendingUserBallot: () => false,
    };
    trigger = new RoundTriggerRegistry({
      seats, messages, channels, rooms,
      claims: new ChatWhisperRoundRepository(db),
      enqueuer, probe, now: () => 100,
    });
    options = new RoomOptionsService({
      repo: roomRepo,
      probe,
      guards: { assertNoGameOwner: (id) => trigger.assertNoGameOwner(id) },
    });
    service = new ChatAdvanceRoundService({
      rooms,
      seats,
      options,
      trigger,
      probe,
      context: new RoomContextQueries(db),
      roundMembers: (id) => rooms.listMembers(id).length,
    });
  });

  afterEach(() => db.close());

  it('rejects every invalid state with its named code', () => {
    expect(rejectionOf(() => service.advance('missing'))).toBe('room_not_found');

    seedRoom('r-arch', { archivedAt: 100 });
    expect(rejectionOf(() => service.advance('r-arch'))).toBe('room_archived');

    seedRoom('r-game');
    addPublicContext('r-game');
    const fakeGame: GameRoundTrigger = {
      owner: { kind: 'game', game: 'mafia', gameId: 'g1' },
      acceptUserMessage: () => { throw new Error('unused'); },
      endForArchive: () => undefined,
    };
    trigger.registerGameTrigger('r-game', fakeGame);
    expect(rejectionOf(() => service.advance('r-game'))).toBe('game_in_progress');

    seedRoom('r-player', { seat: 'player' });
    addPublicContext('r-player');
    expect(rejectionOf(() => service.advance('r-player'))).toBe('seat_not_allowed');

    seedRoom('r-auto', { progressionMode: 'auto', autoRoundLimit: 5 });
    addPublicContext('r-auto');
    expect(rejectionOf(() => service.advance('r-auto'))).toBe('progression_is_auto');

    seedRoom('r-running');
    addPublicContext('r-running');
    roundActive = true;
    expect(rejectionOf(() => service.advance('r-running'))).toBe('round_running');
    roundActive = false;

    seedRoom('r-empty');
    expect(rejectionOf(() => service.advance('r-empty'))).toBe('round_no_context');

    seedRoom('r-no-ai', { withMember: false });
    addPublicContext('r-no-ai');
    expect(rejectionOf(() => service.advance('r-no-ai'))).toBe('no_participants');
  });

  it('checks in the order of spec 1-5', () => {
    seedRoom('r-both-arch-game', { seat: 'player' });
    const fakeGame: GameRoundTrigger = {
      owner: { kind: 'game', game: 'mafia', gameId: 'g1' },
      acceptUserMessage: () => { throw new Error('unused'); },
      endForArchive: () => undefined,
    };
    trigger.registerGameTrigger('r-both-arch-game', fakeGame);
    // Game + player -> game_in_progress before seat_not_allowed
    expect(rejectionOf(() => service.advance('r-both-arch-game'))).toBe('game_in_progress');

    // Archived + game -> room_archived before game_in_progress
    db.prepare("UPDATE chat_rooms SET archived_at = 500 WHERE channel_id = 'r-both-arch-game'").run();
    expect(rejectionOf(() => service.advance('r-both-arch-game'))).toBe('room_archived');
  });

  it('stores a round_advanced row and returns its id after public context exists', () => {
    seedRoom('r-ok');
    addPublicContext('r-ok');
    const result = service.advance('r-ok');
    const stored = messages.get(result.sourceMessageId);
    expect(stored?.content).toBe(CHAT_ROUND_ADVANCED_CODE);
    expect(stored?.meta).toEqual({ chatRoundAdvanced: {} });
    expect(enqueuer.enqueueRound).toHaveBeenCalledOnce();
  });
});
