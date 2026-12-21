import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { roomControlRejectionOf } from '../../../shared/room-control-types';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel } from '../../database/__tests__/_helpers';
import { ChannelRepository } from '../channel-repository';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { RoomOptionsService } from '../room-options-service';
import { RoomSeatRepository } from '../room-seat-repository';
import { RoomSeatService } from '../room-seat-service';
import { decideScreenViewer, ScreenViewerResolver } from '../screen-viewer';
import type { RoomActivityProbe } from '../room-activity-probe';

const IDLE_PROBE: RoomActivityProbe = {
  isRoundActive: () => false,
  hasUserWhisperReplyRunning: () => false,
  autoRunState: () => 'idle',
  hasRunningVote: () => false,
  hasPendingUserBallot: () => false,
};

describe('screen-viewer (spec 2026-12-10 §3-2)', () => {
  let db: Database.Database;
  let roomRepo: ChatRoomRepository;
  let roomService: ChatRoomService;
  let optionsService: RoomOptionsService;
  let seatService: RoomSeatService;
  let resolver: ScreenViewerResolver;

  function seedRoom(id: string, opts: { whisperVisibility?: 'visible' | 'hidden'; archivedAt?: number | null } = {}): void {
    insertChannel(db, id, null, 'user');
    db.prepare(`INSERT INTO chat_rooms (channel_id, created_at, archived_at, whisper_visibility)
      VALUES (?, 10, ?, ?)`).run(id, opts.archivedAt ?? null, opts.whisperVisibility ?? 'visible');
    seatService.insertInitialSeat(id, USER_SEAT_HOLDER, 'player');
  }

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    const channelRepo = new ChannelRepository(db);
    roomRepo = new ChatRoomRepository(db, channelRepo);
    roomService = new ChatRoomService(roomRepo, channelRepo, { get: () => undefined }, {
      getProfile: () => { throw new Error('unused'); },
    });
    optionsService = new RoomOptionsService({
      repo: roomRepo,
      probe: IDLE_PROBE,
      guards: { assertNoGameOwner: () => undefined },
    });
    seatService = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 100 });
    resolver = new ScreenViewerResolver({ options: optionsService, rooms: roomService });
  });

  afterEach(() => db.close());

  it('decideScreenViewer covers every cell of the table', () => {
    expect(decideScreenViewer({ archived: false, whisperVisibility: 'visible' })).toEqual({ kind: 'observer' });
    expect(decideScreenViewer({ archived: false, whisperVisibility: 'hidden' })).toEqual({ kind: 'user-player' });
    expect(decideScreenViewer({ archived: true, whisperVisibility: 'hidden' })).toEqual({ kind: 'observer' });
    expect(decideScreenViewer({ archived: true, whisperVisibility: 'visible' })).toEqual({ kind: 'observer' });
  });

  it('resolveScreenViewer returns observer for an archived hidden room', () => {
    seedRoom('open-hidden', { whisperVisibility: 'hidden', archivedAt: null });
    seedRoom('arch-hidden', { whisperVisibility: 'hidden', archivedAt: 500 });
    expect(resolver.resolveScreenViewer('open-hidden')).toEqual({ kind: 'user-player' });
    expect(resolver.resolveScreenViewer('arch-hidden')).toEqual({ kind: 'observer' });
  });

  it('resolveScreenViewer and resolveScreenViewers agree on the same rooms', () => {
    seedRoom('r-vis', { whisperVisibility: 'visible' });
    seedRoom('r-hid', { whisperVisibility: 'hidden' });
    seedRoom('r-arch', { whisperVisibility: 'hidden', archivedAt: 999 });
    const ids = ['r-vis', 'r-hid', 'r-arch'];
    const batch = resolver.resolveScreenViewers(ids);
    for (const id of ids) {
      expect(batch.get(id)).toEqual(resolver.resolveScreenViewer(id));
    }
  });

  it('seat changes do not change the screen viewer', () => {
    seedRoom('r-hid', { whisperVisibility: 'hidden' });
    seedRoom('r-vis', { whisperVisibility: 'visible' });
    expect(resolver.resolveScreenViewer('r-hid')).toEqual({ kind: 'user-player' });
    expect(resolver.resolveScreenViewer('r-vis')).toEqual({ kind: 'observer' });

    seatService.writeSeat('r-hid', USER_SEAT_HOLDER, 'spectator');
    seatService.writeSeat('r-vis', USER_SEAT_HOLDER, 'spectator');

    expect(resolver.resolveScreenViewer('r-hid')).toEqual({ kind: 'user-player' });
    expect(resolver.resolveScreenViewer('r-vis')).toEqual({ kind: 'observer' });
  });

  it('throws room_not_found for an unknown channel', () => {
    let singleErr: unknown;
    try { resolver.resolveScreenViewer('missing'); } catch (err) { singleErr = err; }
    expect(roomControlRejectionOf(singleErr)).toBe('room_not_found');

    seedRoom('known');
    let batchErr: unknown;
    try { resolver.resolveScreenViewers(['known', 'missing']); } catch (err) { batchErr = err; }
    expect(roomControlRejectionOf(batchErr)).toBe('room_not_found');
  });
});
