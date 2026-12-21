import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { roomControlRejectionOf } from '../../../shared/room-control-types';
import { USER_SEAT_HOLDER, type RoomSeat } from '../../../shared/room-seat-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { RoomSeatError } from '../room-control-errors';
import { RoomSeatRepository } from '../room-seat-repository';
import { RoomSeatService } from '../room-seat-service';

const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });

function openRoomDb(): Database.Database {
  const db = new Database(':memory:');
  opened.push(db);
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations);
  db.prepare(`INSERT INTO channels (id, project_id, name, kind, created_at) VALUES ('room-1', NULL, 'Room', 'user', 100)`).run();
  db.prepare(`INSERT INTO chat_rooms (channel_id, created_at) VALUES ('room-1', 100)`).run();
  return db;
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === '__tests__') continue;
      out.push(...collectSourceFiles(full));
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.type-test.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('RoomSeatService', () => {
  it('throws room_seat_missing when the seat row is absent', () => {
    const db = openRoomDb();
    const svc = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 500 });
    let caught: unknown;
    try {
      svc.getEffectiveSeat('room-1', USER_SEAT_HOLDER);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RoomSeatError);
    expect(roomControlRejectionOf(caught)).toBe('room_seat_missing');
    expect((caught as Error).message).toContain('room-1');
  });

  it('throws room_seat_invalid when the stored seat is not a RoomSeat', () => {
    const fakeRepo = {
      get: () => 'host' as RoomSeat,
      insert: () => undefined,
      update: () => 0,
      listByHolder: () => new Map<string, string>(),
    };
    const svc = new RoomSeatService({ repo: fakeRepo as unknown as RoomSeatRepository, now: () => 500 });
    let caught: unknown;
    try {
      svc.getEffectiveSeat('room-1', USER_SEAT_HOLDER);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RoomSeatError);
    expect(roomControlRejectionOf(caught)).toBe('room_seat_invalid');
    expect((caught as Error).message).toContain('room-1');
  });

  it('returns changed false for the same seat and changed true with updated_at otherwise', () => {
    const db = openRoomDb();
    let clock = 200;
    const svc = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => clock });
    svc.insertInitialSeat('room-1', USER_SEAT_HOLDER, 'player');

    clock = 300;
    expect(svc.writeSeat('room-1', USER_SEAT_HOLDER, 'player')).toEqual({ seat: 'player', changed: false });
    const unchanged = db.prepare(`SELECT seat, updated_at FROM chat_room_seats WHERE channel_id = 'room-1'`).get();
    expect(unchanged).toEqual({ seat: 'player', updated_at: 200 });

    clock = 400;
    expect(svc.writeSeat('room-1', USER_SEAT_HOLDER, 'spectator')).toEqual({ seat: 'spectator', changed: true });
    const updated = db.prepare(`SELECT seat, updated_at FROM chat_room_seats WHERE channel_id = 'room-1'`).get();
    expect(updated).toEqual({ seat: 'spectator', updated_at: 400 });
  });

  it('getEffectiveSeat and getStoredSeat read the same stored row today', () => {
    const db = openRoomDb();
    const svc = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 100 });
    svc.insertInitialSeat('room-1', USER_SEAT_HOLDER, 'spectator');
    expect(svc.getEffectiveSeat('room-1', USER_SEAT_HOLDER)).toBe('spectator');
    expect(svc.getStoredSeat('room-1')).toBe('spectator');
  });

  it('assertUserCanSpeak rejects a spectator with spectator_cannot_send and allows a player', () => {
    const db = openRoomDb();
    const svc = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 100 });
    svc.insertInitialSeat('room-1', USER_SEAT_HOLDER, 'player');
    expect(() => svc.assertUserCanSpeak('room-1')).not.toThrow();

    svc.writeSeat('room-1', USER_SEAT_HOLDER, 'spectator');
    let caught: unknown;
    try {
      svc.assertUserCanSpeak('room-1');
    } catch (err) {
      caught = err;
    }
    expect(roomControlRejectionOf(caught)).toBe('spectator_cannot_send');
  });

  it('assertUserCanVote rejects a spectator with spectator_cannot_vote and allows a player', () => {
    const db = openRoomDb();
    const svc = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 100 });
    svc.insertInitialSeat('room-1', USER_SEAT_HOLDER, 'player');
    expect(() => svc.assertUserCanVote('room-1')).not.toThrow();

    svc.writeSeat('room-1', USER_SEAT_HOLDER, 'spectator');
    let caught: unknown;
    try {
      svc.assertUserCanVote('room-1');
    } catch (err) {
      caught = err;
    }
    expect(roomControlRejectionOf(caught)).toBe('spectator_cannot_vote');
  });

  it('getSeat is called only inside room-seat-service', () => {
    const mainDir = join(__dirname, '..', '..');
    const callers = collectSourceFiles(mainDir)
      .filter((file) => /\.getSeat\(/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(mainDir, file).replace(/\\/g, '/'));
    expect(callers).toEqual(['channels/room-seat-service.ts']);
  });
});
