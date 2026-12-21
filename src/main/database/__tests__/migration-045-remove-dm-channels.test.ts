import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../migrator';
import { migrations } from '../migrations';
import {
  DETACH_DM_OPINION_PARENTS_SQL,
  PURGE_DM_CHANNELS_SQL,
} from '../migrations/045-remove-dm-channels';

const MIGRATION_ID = '045-remove-dm-channels';
const PREVIOUS_ID = '044-cli-session-user-name';

/** Tables whose rows the purge may touch, dumped whole for the rerun and no-DM checks. */
const DUMPED_TABLES = [
  'channels', 'channel_members', 'messages', 'opinion', 'opinion_vote', 'chat_votes', 'chat_vote_participants',
  'chat_vote_result_deliveries', 'chat_vote_user_ballots', 'chat_vote_proposals', 'chat_whisper_rounds',
  'chat_user_whisper_replies', 'cli_chat_sessions', 'channel_read_state', 'notification_log', 'chat_rooms',
  'chat_room_members', 'app_install_markers',
] as const;

const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });

function openAt(lastAppliedId: string): Database.Database {
  const db = new Database(':memory:');
  opened.push(db);
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations.filter((item) => item.id <= lastAppliedId));
  return db;
}

function count(db: Database.Database, sql: string): number {
  return (db.prepare(sql).get() as { n: number }).n;
}

function insertProviders(db: Database.Database, ids: readonly string[]): void {
  const insert = db.prepare(`INSERT INTO providers (id, display_name, kind, config_json, created_at, updated_at)
    VALUES (?, ?, 'api', '{}', 1, 1)`);
  for (const id of ids) insert.run(id, id.toUpperCase());
}

function insertChannel(db: Database.Database, id: string, kind: string, name: string): void {
  db.prepare(`INSERT INTO channels (id, project_id, name, kind, created_at) VALUES (?, NULL, ?, ?, 1)`)
    .run(id, name, kind);
}

function insertPublic(db: Database.Database, id: string, channelId: string, author: string, content: string): void {
  const isUser = author === 'user';
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1)`)
    .run(id, channelId, author, isUser ? 'user' : 'member', isUser ? 'user' : 'assistant', content);
}

function insertOpinion(db: Database.Database, id: string, channelId: string, parentId: string | null): void {
  db.prepare(`INSERT INTO opinion (id, parent_id, channel_id, kind, author_label, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'user', 'pending', 1, 1)`).run(id, parentId, channelId, parentId ? 'revise' : 'root');
}

function insertCliSession(db: Database.Database, channelId: string, providerId: string): void {
  db.prepare(`INSERT INTO cli_chat_sessions (channel_id, provider_id, session_id, context_fingerprint, updated_at)
    VALUES (?, ?, ?, 'fp', 1)`).run(channelId, providerId, `${channelId}-${providerId}`);
}

function insertReadState(db: Database.Database, channelId: string): void {
  db.prepare('INSERT INTO channel_read_state (channel_id, last_read_rowid) VALUES (?, 1)').run(channelId);
}

/** A chat room that must come through the migration untouched. */
function seedRoom(db: Database.Database): void {
  insertChannel(db, 'room', 'user', 'room');
  db.prepare("INSERT INTO chat_rooms (channel_id, created_at, archived_at) VALUES ('room', 1, NULL)").run();
  db.prepare(`INSERT INTO chat_room_members (channel_id, provider_id, sort_order, display_name, persona_source,
      role, personality, expertise, legacy_persona, effective_persona)
    VALUES ('room', 'p1', 0, 'P1', 'default', '', '', '', '', '')`).run();
  insertPublic(db, 'r-u1', 'room', 'user', 'ROOM_KEEP_TEXT');
  insertPublic(db, 'r-a1', 'room', 'p1', 'room answer');
  insertCliSession(db, 'room', 'p1');
  insertReadState(db, 'room');
  insertOpinion(db, 'op-room', 'room', null);
}

/** Two old DMs (one per provider, as 003's unique index allows) with every kind of tied row. */
function seedDms(db: Database.Database): void {
  for (const [channelId, providerId] of [['dm-1', 'p1'], ['dm-2', 'p2']] as const) {
    insertChannel(db, channelId, 'dm', `dm:${providerId}`);
    db.prepare('INSERT INTO channel_members (channel_id, project_id, provider_id) VALUES (?, NULL, ?)')
      .run(channelId, providerId);
    insertCliSession(db, channelId, providerId);
    insertReadState(db, channelId);
  }
  insertPublic(db, 'd-u1', 'dm-1', 'user', 'PURGED_DM_TEXT hello');
  insertPublic(db, 'd-a1', 'dm-1', 'p1', 'dm answer');
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, meta_json, created_at)
    VALUES ('d-e1', 'dm-1', 'p1', 'member', 'system', 'provider_error',
      '{"chatError":"provider_error","chatErrorDetail":"masked line"}', 2)`).run();
  insertPublic(db, 'd2-u1', 'dm-2', 'user', 'PURGED_DM_TEXT second');
  insertOpinion(db, 'op-dm-p', 'dm-1', null);
  insertOpinion(db, 'op-dm-c', 'dm-1', 'op-dm-p');
  db.prepare(`INSERT INTO opinion_vote (id, target_id, voter_provider_id, vote, round_kind, created_at)
    VALUES ('ov1', 'op-dm-c', 'p1', 'agree', 'light', 1)`).run();
  db.prepare(`INSERT INTO notification_log (id, kind, title, body, channel_id, created_at)
    VALUES ('n1', 'new_message', 't', 'b', 'dm-1', 1)`).run();
}

function seedWithDms(db: Database.Database): void {
  insertProviders(db, ['p1', 'p2']);
  seedRoom(db);
  seedDms(db);
}

function seedWithoutDms(db: Database.Database): void {
  insertProviders(db, ['p1', 'p2']);
  seedRoom(db);
}

function countRoomRows(db: Database.Database, channelId: string): Record<string, number> {
  const tables = ['messages', 'opinion', 'cli_chat_sessions', 'channel_read_state', 'chat_room_members'];
  return Object.fromEntries(tables.map((table) =>
    [table, count(db, `SELECT COUNT(*) AS n FROM ${table} WHERE channel_id = '${channelId}'`)]));
}

function dumpAll(db: Database.Database): Record<string, string[]> {
  return Object.fromEntries(DUMPED_TABLES.map((table) => [table,
    (db.prepare(`SELECT * FROM ${table}`).all() as unknown[]).map((row) => JSON.stringify(row)).sort()]));
}

describe('045 remove DM channels', () => {
  it('deletes every DM row and keeps the chat room as it was', () => {
    const db = openAt(PREVIOUS_ID);
    seedWithDms(db);
    const roomBefore = countRoomRows(db, 'room');
    runMigrations(db, migrations);
    expect(count(db, "SELECT COUNT(*) AS n FROM channels WHERE kind = 'dm'")).toBe(0);
    for (const table of ['channel_members', 'messages', 'opinion', 'cli_chat_sessions', 'channel_read_state']) {
      expect(count(db, `SELECT COUNT(*) AS n FROM ${table} WHERE channel_id IN ('dm-1', 'dm-2')`)).toBe(0);
    }
    expect(count(db, "SELECT COUNT(*) AS n FROM opinion_vote WHERE target_id = 'op-dm-c'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH 'PURGED_DM_TEXT'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH 'ROOM_KEEP_TEXT'")).toBe(1);
    expect(db.prepare("SELECT channel_id FROM notification_log WHERE id = 'n1'").get()).toEqual({ channel_id: null });
    expect(countRoomRows(db, 'room')).toEqual(roomBefore);
    expect(count(db, "SELECT COUNT(*) AS n FROM channels WHERE id = 'room'")).toBe(1);
  });

  it('fails on the RESTRICT parent link without the detach step and succeeds with it', () => {
    const without = openAt(PREVIOUS_ID);
    seedWithDms(without);
    expect(() => without.exec(PURGE_DM_CHANNELS_SQL)).toThrow(/FOREIGN KEY constraint failed/);
    const withDetach = openAt(PREVIOUS_ID);
    seedWithDms(withDetach);
    expect(() => runMigrations(withDetach, migrations)).not.toThrow();
  });

  it('changes nothing in a database without DMs', () => {
    const db = openAt(PREVIOUS_ID);
    seedWithoutDms(db);
    const before = dumpAll(db);
    runMigrations(db, migrations.filter((item) => item.id <= MIGRATION_ID));
    expect(dumpAll(db)).toEqual(before);
    expect(count(db, `SELECT COUNT(*) AS n FROM migrations WHERE id = '${MIGRATION_ID}'`)).toBe(1);
  });

  it.each([
    ['fresh DB', () => undefined],
    ['DMs present', seedWithDms],
    ['no DMs', seedWithoutDms],
  ] as const)('gives the same result when the delete SQL runs again (%s), and the migrator skips 045',
    (_name, seed) => {
      const db = openAt(PREVIOUS_ID);
      seed(db);
      runMigrations(db, migrations);
      const snapshot = dumpAll(db);
      for (let run = 0; run < 2; run += 1) {
        db.exec(DETACH_DM_OPINION_PARENTS_SQL + PURGE_DM_CHANNELS_SQL);
        expect(dumpAll(db)).toEqual(snapshot);
      }
      runMigrations(db, migrations);
      expect(dumpAll(db)).toEqual(snapshot);
      expect(count(db, `SELECT COUNT(*) AS n FROM migrations WHERE id = '${MIGRATION_ID}'`)).toBe(1);
    });

  it('keeps the kind CHECK and the old DM index (no table rebuild)', () => {
    const db = openAt(MIGRATION_ID);
    const channelsSql = (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'channels'").get() as { sql: string }).sql;
    expect(channelsSql).toContain("'dm'");
    expect(count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'idx_dm_unique_per_provider'")).toBe(1);
  });
});
