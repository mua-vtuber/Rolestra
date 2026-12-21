import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { roomControlRejectionOf } from '../../../shared/room-control-types';
import { AUTO_ROUND_LIMIT_MAX } from '../../../shared/room-options-types';
import type { AutoRunState } from '../../../shared/auto-run-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { ChannelRepository } from '../channel-repository';
import { ChatRoomRepository } from '../chat-room-repository';
import type { RoomActivityProbe } from '../room-activity-probe';
import { RoomControlRejectedError, RoomOptionsError } from '../room-control-errors';
import { RoomOptionsService } from '../room-options-service';

const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });

function setup(overrides?: {
  probe?: Partial<RoomActivityProbe>;
  gameOwned?: boolean;
}) {
  const db = new Database(':memory:');
  opened.push(db);
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations);
  const insertRoom = (id: string, archivedAt: number | null = null) => {
    db.prepare(`INSERT INTO channels (id, project_id, name, kind, read_only, created_at)
      VALUES (?, NULL, ?, 'user', ?, 100)`).run(id, id, archivedAt === null ? 0 : 1);
    db.prepare(`INSERT INTO chat_rooms (channel_id, created_at, archived_at) VALUES (?, 100, ?)`).run(id, archivedAt);
  };
  insertRoom('room-1');
  insertRoom('room-2');
  insertRoom('archived', 200);

  const probe: RoomActivityProbe = {
    isRoundActive: () => false,
    hasUserWhisperReplyRunning: () => false,
    autoRunState: (): AutoRunState['kind'] => 'idle',
    hasRunningVote: () => false,
    hasPendingUserBallot: () => false,
    ...overrides?.probe,
  };
  const repo = new ChatRoomRepository(db, new ChannelRepository(db));
  const svc = new RoomOptionsService({
    repo,
    probe,
    guards: {
      assertNoGameOwner: (channelId) => {
        if (overrides?.gameOwned) throw new RoomControlRejectedError('game_in_progress', channelId);
      },
    },
  });
  return { db, repo, svc };
}

describe('RoomOptionsService', () => {
  it('rejects auto without a limit and manual with a limit on read', () => {
    const { db, svc } = setup();
    db.prepare(`UPDATE chat_rooms SET progression_mode = 'auto', auto_round_limit = NULL WHERE channel_id = 'room-1'`).run();
    let caughtAuto: unknown;
    try { svc.getOptions('room-1'); } catch (err) { caughtAuto = err; }
    expect(caughtAuto).toBeInstanceOf(RoomOptionsError);
    expect(roomControlRejectionOf(caughtAuto)).toBe('room_options_invalid');

    db.prepare(`UPDATE chat_rooms SET progression_mode = 'manual', auto_round_limit = 5 WHERE channel_id = 'room-2'`).run();
    let caughtManual: unknown;
    try { svc.getOptions('room-2'); } catch (err) { caughtManual = err; }
    expect(caughtManual).toBeInstanceOf(RoomOptionsError);
    expect(roomControlRejectionOf(caughtManual)).toBe('room_options_invalid');
  });

  it('rejects auto without a limit, limit above max, and limit of 0 on write', () => {
    const { svc } = setup();
    const expectInvalid = (fn: () => void) => {
      let caught: unknown;
      try { fn(); } catch (err) { caught = err; }
      expect(caught).toBeInstanceOf(RoomOptionsError);
      expect(roomControlRejectionOf(caught)).toBe('room_options_invalid');
    };
    expectInvalid(() => svc.updateOptions('room-1', { progressionMode: 'auto' }));
    expectInvalid(() => svc.updateOptions('room-1', { progressionMode: 'auto', autoRoundLimit: AUTO_ROUND_LIMIT_MAX + 1 }));
    expectInvalid(() => svc.updateOptions('room-1', { progressionMode: 'auto', autoRoundLimit: 0 }));
  });

  it('stores NULL limit when switching to manual', () => {
    const { db, svc } = setup();
    svc.updateOptions('room-1', { progressionMode: 'auto', autoRoundLimit: 5 });
    expect(svc.getOptions('room-1')).toEqual({ whisperVisibility: 'visible', progressionMode: 'auto', autoRoundLimit: 5 });

    svc.updateOptions('room-1', { progressionMode: 'manual' });
    const row = db.prepare(`SELECT progression_mode, auto_round_limit FROM chat_rooms WHERE channel_id = 'room-1'`).get();
    expect(row).toEqual({ progression_mode: 'manual', auto_round_limit: null });
    expect(svc.getOptions('room-1')).toEqual({ whisperVisibility: 'visible', progressionMode: 'manual' });
  });

  it('rejects whisper toggle while a round is active', () => {
    const { svc } = setup({ probe: { isRoundActive: () => true } });
    let caught: unknown;
    try { svc.updateOptions('room-1', { whisperVisibility: 'hidden' }); } catch (err) { caught = err; }
    expect(roomControlRejectionOf(caught)).toBe('room_options_round_running');
  });

  it('allows whisper toggle while auto run is paused and reports viewerChanged', () => {
    const { svc } = setup({ probe: { autoRunState: () => 'paused' } });
    const events: string[] = [];
    svc.on('options-changed', () => events.push('options'));
    svc.on('viewer-changed', () => events.push('viewer'));

    const res = svc.updateOptions('room-1', { whisperVisibility: 'hidden' });
    expect(res).toEqual({
      options: { whisperVisibility: 'hidden', progressionMode: 'manual' },
      viewerChanged: true,
    });
    expect(events).toEqual(['options', 'viewer']);
  });

  it('rejects progression change while auto run is running or pausing', () => {
    for (const state of ['running', 'pausing'] as const) {
      const { svc } = setup({ probe: { autoRunState: () => state } });
      let caught: unknown;
      try { svc.updateOptions('room-1', { progressionMode: 'auto', autoRoundLimit: 3 }); } catch (err) { caught = err; }
      expect(roomControlRejectionOf(caught)).toBe('room_options_round_running');
    }
  });

  it('rejects every change while a game owns the room', () => {
    const { svc } = setup({ gameOwned: true });
    for (const patch of [
      { whisperVisibility: 'hidden' as const },
      { progressionMode: 'auto' as const, autoRoundLimit: 3 },
    ]) {
      let caught: unknown;
      try { svc.updateOptions('room-1', patch); } catch (err) { caught = err; }
      expect(roomControlRejectionOf(caught)).toBe('game_in_progress');
    }
  });

  it('rejects an archived room with room_archived and an unknown room with room_not_found', () => {
    const { svc } = setup();
    let caughtArchived: unknown;
    try { svc.updateOptions('archived', { whisperVisibility: 'hidden' }); } catch (err) { caughtArchived = err; }
    expect(roomControlRejectionOf(caughtArchived)).toBe('room_archived');

    let caughtUnknown: unknown;
    try { svc.updateOptions('missing', { whisperVisibility: 'hidden' }); } catch (err) { caughtUnknown = err; }
    expect(roomControlRejectionOf(caughtUnknown)).toBe('room_not_found');
  });

  it('listOptions reads many rooms in one query', () => {
    const { svc } = setup();
    svc.updateOptions('room-1', { whisperVisibility: 'hidden', progressionMode: 'auto', autoRoundLimit: 7 });
    const map = svc.listOptions(['room-1', 'room-2', 'missing']);
    expect(map.size).toBe(2);
    expect(map.get('room-1')).toEqual({ whisperVisibility: 'hidden', progressionMode: 'auto', autoRoundLimit: 7 });
    expect(map.get('room-2')).toEqual({ whisperVisibility: 'visible', progressionMode: 'manual' });
    expect(map.has('missing')).toBe(false);
  });
});
