import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { v3ChannelSchemas } from '../../../shared/ipc-schemas';
import { roomControlRejectionOf } from '../../../shared/room-control-types';
import { AUTO_ROUND_LIMIT_MAX } from '../../../shared/room-options-types';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertProvider } from '../../database/__tests__/_helpers';
import {
  handleRoomCreate,
  handleRoomList,
  setChatRoomServiceAccessor,
} from '../../ipc/handlers/room-handler';
import {
  handleRoomUpdateOptions,
  setRoomOptionsServiceAccessor,
  setRoomViewDepsAccessor,
} from '../../ipc/handlers/room-control-handler';
import { ChannelRepository } from '../channel-repository';
import { ChannelService } from '../channel-service';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { ChatWhisperRoundRepository } from '../chat-whisper-round-repository';
import { DefaultRoomService } from '../default-room-service';
import { InstallMarkerRepository } from '../install-marker-repository';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';
import type { RoomActivityProbe } from '../room-activity-probe';
import { RoomOptionsService } from '../room-options-service';
import { RoomSeatRepository } from '../room-seat-repository';
import { RoomSeatService } from '../room-seat-service';
import { RoundTriggerRegistry, type GameRoundTrigger } from '../round-trigger';

const IDLE_PROBE: RoomActivityProbe = {
  isRoundActive: () => false,
  hasUserWhisperReplyRunning: () => false,
  autoRunState: () => 'idle',
  hasRunningVote: () => false,
  hasPendingUserBallot: () => false,
};

describe('room creation, room:list and room:update-options (spec 2026-12-10 §2-1, §6-1)', () => {
  let db: Database.Database;
  let roomRepo: ChatRoomRepository;
  let rooms: ChatRoomService;
  let seats: RoomSeatService;
  let options: RoomOptionsService;
  let registry: RoundTriggerRegistry;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    insertProvider(db, 'alice');

    const channelRepo = new ChannelRepository(db);
    const channels = new ChannelService(channelRepo);
    roomRepo = new ChatRoomRepository(db, channelRepo);
    seats = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 100 });
    const providers = {
      get: (id: string) => (id === 'alice' ? { displayName: 'Alice' } : undefined),
      listAll: () => [{ id: 'alice' }],
    };
    const profiles = {
      getProfile: (providerId: string) => ({
        providerId, characterSheet: '', avatarKind: 'default' as const,
        avatarData: null, statusOverride: null, updatedAt: 0,
      }),
    };
    rooms = new ChatRoomService(roomRepo, channelRepo, providers, profiles, seats);
    const messages = new MessageService(new MessageRepository(db));
    registry = new RoundTriggerRegistry({
      seats, messages, channels, rooms,
      claims: new ChatWhisperRoundRepository(db),
      enqueuer: { enqueueRound: vi.fn(() => Promise.resolve()), isRoundActive: () => false },
      probe: IDLE_PROBE,
      now: () => 100,
    });
    options = new RoomOptionsService({
      repo: roomRepo,
      probe: IDLE_PROBE,
      guards: { assertNoGameOwner: (id) => registry.assertNoGameOwner(id) },
    });

    setChatRoomServiceAccessor(() => rooms);
    setRoomOptionsServiceAccessor(() => options);
    setRoomViewDepsAccessor(() => ({ seats, options, roundTrigger: registry }));
  });

  afterEach(() => db.close());

  it('creates a room with the seat row and the three option columns in one transaction', () => {
    const parsed = v3ChannelSchemas['room:create'].parse({
      name: 'Auto Spectator Room',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
      userSeat: 'spectator',
      progressionMode: 'auto',
      autoRoundLimit: 3,
    });
    const { room } = handleRoomCreate(parsed);
    expect(room.userSeat).toBe('spectator');
    expect(room.seatError).toBeNull();
    expect(room.options).toEqual({
      whisperVisibility: 'visible',
      progressionMode: 'auto',
      autoRoundLimit: 3,
    });
    expect(room.gameOwner).toBeNull();
    expect(seats.getStoredSeat(room.id)).toBe('spectator');
    expect(roomRepo.getOptionColumns(room.id)).toEqual({
      whisperVisibility: 'visible',
      progressionMode: 'auto',
      autoRoundLimit: 3,
    });
  });

  it('rolls back the room when the seat insert fails', () => {
    const failingSeats = {
      insertInitialSeat: () => { throw new Error('seat write failed'); },
    };
    const channelRepo = new ChannelRepository(db);
    const failingRooms = new ChatRoomService(
      roomRepo,
      channelRepo,
      { get: () => ({ displayName: 'Alice' }) },
      { getProfile: (providerId) => ({ providerId, characterSheet: '', avatarKind: 'default', avatarData: null, statusOverride: null, updatedAt: 0 }) },
      failingSeats,
    );

    expect(() => failingRooms.create({
      name: 'Rollback',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
      userSeat: 'player',
      progressionMode: 'manual',
      autoRoundLimit: null,
    })).toThrow('seat write failed');

    expect(rooms.list()).toEqual([]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM channels').get() as { n: number }).n).toBe(0);
  });

  it('the default room is player, visible and manual', () => {
    const defaultService = new DefaultRoomService(
      new InstallMarkerRepository(db),
      rooms,
      { listAll: () => [{ id: 'alice' }] },
      { restored: ['alice'], skipped: [], failed: [] },
    );
    const result = defaultService.provisionIfDue('ko');
    expect(result.status).toBe('created');
    if (result.status !== 'created') throw new Error('expected created');
    expect(seats.getStoredSeat(result.room.id)).toBe('player');
    expect(options.getOptions(result.room.id)).toEqual({
      whisperVisibility: 'visible',
      progressionMode: 'manual',
    });
  });

  it('room:create rejects a whisper field through strict zod', () => {
    expect(() => v3ChannelSchemas['room:create'].parse({
      name: 'Bad',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
      whisperVisibility: 'hidden',
    })).toThrow();
  });

  it('room:create rejects auto without a limit and manual with a limit', () => {
    expect(() => v3ChannelSchemas['room:create'].parse({
      name: 'No Limit',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
      progressionMode: 'auto',
    })).toThrow();
    expect(() => v3ChannelSchemas['room:create'].parse({
      name: 'Extra Limit',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
      progressionMode: 'manual',
      autoRoundLimit: 5,
    })).toThrow();
  });

  it('room:create rejects a limit above AUTO_ROUND_LIMIT_MAX', () => {
    expect(() => v3ChannelSchemas['room:create'].parse({
      name: 'Too High',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
      progressionMode: 'auto',
      autoRoundLimit: AUTO_ROUND_LIMIT_MAX + 1,
    })).toThrow();
  });

  it('room:list returns userSeat, options and gameOwner', () => {
    const { room } = handleRoomCreate(v3ChannelSchemas['room:create'].parse({
      name: 'Game Room',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
    }));
    const game: GameRoundTrigger = {
      owner: { kind: 'game', game: 'mafia', gameId: 'g-1' },
      acceptUserMessage: () => { throw new Error('unused'); },
      endForArchive: () => undefined,
    };
    registry.registerGameTrigger(room.id, game);

    const list = handleRoomList().rooms;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: room.id,
      userSeat: 'player',
      seatError: null,
      options: { whisperVisibility: 'visible', progressionMode: 'manual' },
      gameOwner: { game: 'mafia', gameId: 'g-1' },
    });
  });

  it('room:list keeps going and marks seatError when one room has no seat row', () => {
    const r1 = handleRoomCreate(v3ChannelSchemas['room:create'].parse({
      name: 'Healthy',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
    })).room;
    const r2 = handleRoomCreate(v3ChannelSchemas['room:create'].parse({
      name: 'Broken Seat',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
    })).room;
    db.prepare('DELETE FROM chat_room_seats WHERE channel_id = ?').run(r2.id);

    const list = handleRoomList().rooms;
    expect(list).toHaveLength(2);
    const healthy = list.find((item) => item.id === r1.id)!;
    const broken = list.find((item) => item.id === r2.id)!;
    expect(healthy.userSeat).toBe('player');
    expect(healthy.seatError).toBeNull();
    expect(broken.userSeat).toBeNull();
    expect(broken.seatError).toBe('room_seat_missing');

    // Must not silently recreate the missing seat row.
    const count = (db.prepare('SELECT COUNT(*) AS n FROM chat_room_seats WHERE channel_id = ?').get(r2.id) as { n: number }).n;
    expect(count).toBe(0);
  });

  it('room:update-options toggles whisper visibility and emits options-changed and viewer-changed', () => {
    const { room } = handleRoomCreate(v3ChannelSchemas['room:create'].parse({
      name: 'Toggle Room',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
    }));
    const onOptions = vi.fn();
    const onViewer = vi.fn();
    options.on('options-changed', onOptions);
    options.on('viewer-changed', onViewer);

    const updated = handleRoomUpdateOptions({ channelId: room.id, whisperVisibility: 'hidden' });
    expect(updated.options).toEqual({ whisperVisibility: 'hidden', progressionMode: 'manual' });
    expect(onOptions).toHaveBeenCalledOnce();
    expect(onViewer).toHaveBeenCalledWith({ channelId: room.id });
  });

  it('room:update-options switches to manual and stores a NULL limit', () => {
    const { room } = handleRoomCreate(v3ChannelSchemas['room:create'].parse({
      name: 'Auto Room',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
      progressionMode: 'auto',
      autoRoundLimit: 4,
    }));
    const updated = handleRoomUpdateOptions({ channelId: room.id, progressionMode: 'manual' });
    expect(updated.options).toEqual({ whisperVisibility: 'visible', progressionMode: 'manual' });
    expect(roomRepo.getOptionColumns(room.id)?.autoRoundLimit).toBeNull();
  });

  it('room:update-options rejects while a game owns the room with game_in_progress', () => {
    const { room } = handleRoomCreate(v3ChannelSchemas['room:create'].parse({
      name: 'Owned Room',
      participants: [{ providerId: 'alice', personaSource: 'default' }],
    }));
    const game: GameRoundTrigger = {
      owner: { kind: 'game', game: 'mafia', gameId: 'g-1' },
      acceptUserMessage: () => { throw new Error('unused'); },
      endForArchive: () => undefined,
    };
    registry.registerGameTrigger(room.id, game);

    let caught: unknown;
    try {
      handleRoomUpdateOptions({ channelId: room.id, whisperVisibility: 'hidden' });
    } catch (err) {
      caught = err;
    }
    expect(roomControlRejectionOf(caught)).toBe('game_in_progress');
    void USER_SEAT_HOLDER;
  });
});
