/**
 * DefaultRoomService (spec 2026-10-20 4-2, 4-3, 4-6) on a real migrated
 * database with the real ChatRoomService. Only the provider registry is a
 * plain object: it lists whichever AIs the test says are registered.
 */
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MemberProfile } from '../../../shared/member-profile-types';
import type { DefaultRoomResult } from '../default-room-service';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { __resetMainLocaleForTests, setMainLocale } from '../../i18n/main-locale';
import { clearLoggerAccessor, setLoggerAccessor } from '../../log/logger-accessor';
import { StructuredLogger } from '../../log/structured-logger';
import type { ProviderRestoreReport } from '../../providers/provider-restore';
import { ChannelRepository } from '../channel-repository';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { RoomSeatRepository } from '../room-seat-repository';
import { RoomSeatService } from '../room-seat-service';
import { DEFAULT_ROOM_NAMES } from '../default-room-labels';
import { DEFAULT_ROOM_PROVISIONED_MARKER, DefaultRoomService } from '../default-room-service';
import { InstallMarkerRepository } from '../install-marker-repository';

const cleanReport: ProviderRestoreReport = { restored: [], skipped: [], failed: [] };
const opened: Database.Database[] = [];

let db: Database.Database;
let markers: InstallMarkerRepository;
let rooms: ChatRoomService;
let logger: StructuredLogger;

function fresh(): Database.Database {
  const next = new Database(':memory:');
  opened.push(next);
  next.pragma('foreign_keys = ON');
  runMigrations(next, migrations);
  return next;
}

function roomServiceOn(target: Database.Database): ChatRoomService {
  const providers = { get: (id: string) => ({ displayName: `AI ${id}` }) };
  const profiles = { getProfile: (providerId: string): MemberProfile => ({
    providerId, characterSheet: `SHEET_${providerId}`,
    avatarKind: 'default', avatarData: null, statusOverride: null, updatedAt: 0,
  }) };
  const channels = new ChannelRepository(target);
  return new ChatRoomService(
    new ChatRoomRepository(target, channels), channels, providers, profiles,
    new RoomSeatService({ repo: new RoomSeatRepository(target), now: () => 1 }),
  );
}

function registry(ids: readonly string[]): { listAll(): ReadonlyArray<{ id: string }> } {
  return { listAll: () => ids.map((id) => ({ id })) };
}

function service(ids: readonly string[], target?: Database.Database): DefaultRoomService {
  if (target === undefined) return new DefaultRoomService(markers, rooms, registry(ids), cleanReport);
  return new DefaultRoomService(new InstallMarkerRepository(target), roomServiceOn(target), registry(ids), cleanReport);
}

function nameOf(result: DefaultRoomResult): string {
  if (result.status !== 'created') throw new Error(`expected created, got ${result.status}`);
  return result.room.name;
}

beforeEach(() => {
  db = fresh();
  markers = new InstallMarkerRepository(db);
  rooms = roomServiceOn(db);
  logger = new StructuredLogger({ console: false, level: 'debug' });
  setLoggerAccessor(() => logger);
});

afterEach(() => {
  clearLoggerAccessor();
  __resetMainLocaleForTests();
  for (const item of opened.splice(0)) item.close();
});

describe('DefaultRoomService.provisionIfDue', () => {
  it('creates nothing and records no marker with zero providers', () => {
    expect(service([]).provisionIfDue('ko')).toEqual({ status: 'no_providers' });
    expect(markers.hasMarker(DEFAULT_ROOM_PROVISIONED_MARKER)).toBe(false);
    expect(rooms.list()).toHaveLength(0);
  });

  it('creates one room with every registered AI as a default-persona snapshot, then reports already_provisioned', () => {
    const svc = service(['p1', 'p2']);
    const first = svc.provisionIfDue('ko');
    expect(first.status).toBe('created');
    expect(first.status === 'created' && first.room.name).toBe('일반 대화방');
    expect(markers.hasMarker(DEFAULT_ROOM_PROVISIONED_MARKER)).toBe(true);
    expect(rooms.listMembers(rooms.list()[0]!.id).map((m) => [m.providerId, m.personaSource]))
      .toEqual([['p1', 'default'], ['p2', 'default']]);
    expect(rooms.listMembers(rooms.list()[0]!.id).map((m) => m.invitedAt)).toEqual([null, null]);
    expect(svc.provisionIfDue('ko')).toEqual({ status: 'already_provisioned' });
    expect(rooms.list()).toHaveLength(1);
  });

  it('names the room from the request language, not the main locale', () => {
    setMainLocale('en');
    const created = service(['p1']).provisionIfDue('ko');
    expect(created.status === 'created' && created.room.name).toBe('일반 대화방');
    const db2 = fresh();
    expect(nameOf(service(['p1'], db2).provisionIfDue('en'))).toBe('General chat');
  });

  it('has a name for every app locale', () => {
    expect(DEFAULT_ROOM_NAMES).toEqual({ ko: '일반 대화방', en: 'General chat' });
  });

  it('does not create it again after the room was archived and deleted', () => {
    const svc = service(['p1']);
    const created = svc.provisionIfDue('ko');
    if (created.status !== 'created') throw new Error('not created');
    rooms.archive(created.room.id);
    rooms.delete(created.room.id);
    expect(svc.provisionIfDue('ko')).toEqual({ status: 'already_provisioned' });
    expect(rooms.list()).toHaveLength(0);
  });

  it('leaves no marker and rethrows when room creation throws', () => {
    const svc = new DefaultRoomService(markers, { create: () => { throw new Error('db down'); } }, registry(['p1']), cleanReport);
    expect(() => svc.provisionIfDue('ko')).toThrow('db down');
    expect(markers.hasMarker(DEFAULT_ROOM_PROVISIONED_MARKER)).toBe(false);
  });

  it('rolls the room back when recording the marker fails', () => {
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON app_install_markers
      BEGIN SELECT RAISE(ABORT, 'test: marker insert refused'); END`);
    expect(() => service(['p1']).provisionIfDue('ko')).toThrow('test: marker insert refused');
    expect(rooms.list()).toHaveLength(0);
    expect((db.prepare(`SELECT COUNT(*) AS n FROM channels WHERE kind = 'user'`).get() as { n: number }).n).toBe(0);
  });

  it('stops with restore_incomplete and a warning when any provider failed to restore', () => {
    const svc = new DefaultRoomService(markers, rooms, registry(['p1']), {
      restored: ['p1'], skipped: [], failed: [{ providerId: 'p2', cause: 'roles JSON is not an array' }],
    });
    expect(svc.provisionIfDue('ko')).toEqual({ status: 'restore_incomplete' });
    expect(rooms.list()).toHaveLength(0);
    expect(markers.hasMarker(DEFAULT_ROOM_PROVISIONED_MARKER)).toBe(false);
    const warnings = logger.getEntries({ level: 'warn' }).filter((e) => e.action === 'skip-restore-incomplete');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.component).toBe('default-room');
    expect(warnings[0]?.metadata).toEqual({ failedProviderIds: ['p2'] });
  });

  it('checks the marker before the restore report', () => {
    markers.recordMarker(DEFAULT_ROOM_PROVISIONED_MARKER, 1);
    const svc = new DefaultRoomService(markers, rooms, registry(['p1']), {
      restored: [], skipped: [], failed: [{ providerId: 'p2', cause: 'roles JSON is not an array' }],
    });
    expect(svc.provisionIfDue('ko')).toEqual({ status: 'already_provisioned' });
    expect(logger.getEntries({ level: 'warn' })).toHaveLength(0);
  });

  it('creates the room without a skipped unsupported CLI', () => {
    const svc = new DefaultRoomService(markers, rooms, registry(['p1']), {
      restored: ['p1'], skipped: [{ providerId: 'old', reason: 'unsupported_cli' }], failed: [],
    });
    const created = svc.provisionIfDue('ko');
    expect(created.status).toBe('created');
    if (created.status !== 'created') return;
    expect(rooms.listMembers(created.room.id).map((m) => m.providerId)).toEqual(['p1']);
  });
});

describe('migration 042 and the default-room marker', () => {
  it('writes the same marker name the service reads (an install whose general channel was already deleted)', () => {
    const legacy = new Database(':memory:');
    opened.push(legacy);
    legacy.pragma('foreign_keys = ON');
    runMigrations(legacy, migrations.filter((item) => item.id <= '041-user-whispers'));
    legacy.prepare(`INSERT INTO app_install_markers (marker, recorded_at) VALUES ('general_channel_provisioned', 5)`).run();
    runMigrations(legacy, migrations);
    expect(new InstallMarkerRepository(legacy).hasMarker(DEFAULT_ROOM_PROVISIONED_MARKER)).toBe(true);
    expect(service(['p1'], legacy).provisionIfDue('ko')).toEqual({ status: 'already_provisioned' });
  });
});
