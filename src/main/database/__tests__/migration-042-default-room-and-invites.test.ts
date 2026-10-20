import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../migrator';
import { migrations } from '../migrations';
import {
  DEFAULT_ROOM_MARKER_SQL,
  DETACH_GENERAL_OPINION_PARENTS_SQL,
  PURGE_GENERAL_CHANNEL_SQL,
} from '../migrations/042-default-room-and-invites';

const MIGRATION_ID = '042-default-room-and-invites';

/** Tables whose rows the purge may touch, dumped whole for the rerun check. */
const DUMPED_TABLES = [
  'channels', 'messages', 'opinion', 'opinion_vote', 'chat_votes', 'chat_vote_participants',
  'chat_vote_result_deliveries', 'chat_whisper_rounds', 'chat_user_whisper_replies', 'cli_chat_sessions',
  'channel_read_state', 'notification_log', 'chat_rooms', 'chat_room_members', 'app_install_markers',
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

function markers(db: Database.Database): Array<{ marker: string; recorded_at: number }> {
  return db.prepare('SELECT marker, recorded_at FROM app_install_markers ORDER BY marker')
    .all() as Array<{ marker: string; recorded_at: number }>;
}

function insertProviders(db: Database.Database, ids: readonly string[]): void {
  const insert = db.prepare(`INSERT INTO providers (id, display_name, kind, config_json, created_at, updated_at)
    VALUES (?, ?, 'api', '{}', 1, 1)`);
  for (const id of ids) insert.run(id, id.toUpperCase());
}

function insertChannel(db: Database.Database, id: string, kind: string, createdAt: number): void {
  db.prepare(`INSERT INTO channels (id, project_id, name, kind, created_at) VALUES (?, NULL, ?, ?, ?)`)
    .run(id, id, kind, createdAt);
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

function insertMember(db: Database.Database, providerId: string, joinedAfter: number | null,
  invitedAt: number | null, channelId = 'room'): void {
  const sortOrder = count(db, `SELECT COUNT(*) AS n FROM chat_room_members WHERE channel_id = '${channelId}'`);
  db.prepare(`INSERT INTO chat_room_members (channel_id, provider_id, sort_order, display_name, persona_source,
      role, personality, expertise, legacy_persona, effective_persona, joined_after_message_rowid, invited_at)
    VALUES (?, ?, ?, ?, 'default', '', '', '', '', '', ?, ?)`)
    .run(channelId, providerId, sortOrder, providerId.toUpperCase(), joinedAfter, invitedAt);
}

/** A 041 member row: the boundary columns do not exist yet. */
function insertMember041(db: Database.Database, channelId: string, providerId: string): void {
  db.prepare(`INSERT INTO chat_room_members (channel_id, provider_id, sort_order, display_name, persona_source,
      role, personality, expertise, legacy_persona, effective_persona)
    VALUES (?, ?, 0, ?, 'default', '', '', '', '', '')`).run(channelId, providerId, providerId.toUpperCase());
}

function seedMarkerOnly(db: Database.Database): void {
  db.prepare("INSERT INTO app_install_markers (marker, recorded_at) VALUES ('general_channel_provisioned', 111)")
    .run();
}

/** The user's real install shape (spec 5-1) on a 041 DB, plus a chat room that must survive. */
function seedUserLikeInstall(db: Database.Database): void {
  insertProviders(db, ['p1', 'p2']);
  insertChannel(db, 'general', 'system_general', 100);
  seedMarkerOnly(db);
  insertPublic(db, 'g-u1', 'general', 'user', 'PURGED_GENERAL_TEXT one');
  insertPublic(db, 'g-u2', 'general', 'user', 'second general line');
  insertPublic(db, 'g-a1', 'general', 'p1', 'general ai line');
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at,
      visibility, whisper_recipient_id, whisper_recipient_kind, whisper_sender_name, whisper_recipient_name,
      whisper_source_message_id, whisper_reply_to_message_id, whisper_thread_seq)
    VALUES ('g-w1', 'general', 'p1', 'member', 'assistant', 'general whisper', 2, 'whisper', 'p2', 'member',
      'P1', 'P2', 'g-u1', NULL, 1)`).run();
  db.prepare(`INSERT INTO chat_whisper_rounds (channel_id, user_message_id, status, created_at, updated_at)
    VALUES ('general', 'g-u1', 'finished', 1, 1)`).run();
  // A user whisper cannot exist in the general channel (041 case B needs a chat room); the
  // state row is inserted directly to show it goes with its message.
  db.prepare(`INSERT INTO chat_user_whisper_replies (whisper_message_id, channel_id, status, created_at, updated_at)
    VALUES ('g-u2', 'general', 'finished', 1, 1)`).run();
  insertOpinion(db, 'op-p', 'general', null);
  insertOpinion(db, 'op-c', 'general', 'op-p');
  db.prepare(`INSERT INTO opinion_vote (id, target_id, voter_provider_id, vote, round_kind, created_at)
    VALUES ('ov1', 'op-c', 'p1', 'agree', 'light', 1)`).run();
  db.prepare(`INSERT INTO chat_votes (id, opinion_id, channel_id, status, created_at, completed_at)
    VALUES ('v1', 'op-p', 'general', 'completed', 1, 2)`).run();
  db.prepare(`INSERT INTO chat_vote_participants (vote_id, provider_id, display_name, persona, sort_order, status,
      opinion, vote) VALUES ('v1', 'p1', 'P1', '', 0, 'submitted', 'yes', 'agree')`).run();
  db.prepare("INSERT INTO chat_vote_result_deliveries (vote_id, message_id) VALUES ('v1', 'g-a1')").run();
  insertCliSession(db, 'general', 'p1');
  insertCliSession(db, 'general', 'p2');
  insertReadState(db, 'general');
  db.prepare(`INSERT INTO notification_log (id, kind, title, body, channel_id, created_at)
    VALUES ('n1', 'new_message', 't', 'b', 'general', 1)`).run();

  insertChannel(db, 'room', 'user', 200);
  db.prepare("INSERT INTO chat_rooms (channel_id, created_at, archived_at) VALUES ('room', 200, NULL)").run();
  insertMember041(db, 'room', 'p1');
  insertPublic(db, 'r-u1', 'room', 'user', 'ROOM_KEEP_TEXT');
  insertCliSession(db, 'room', 'p1');
  insertReadState(db, 'room');
  insertOpinion(db, 'op-room', 'room', null);
}

/** A 038 install with a general channel (the user's real starting point, spec 5-1). */
function insertGeneralWithPublicMessage(db: Database.Database): void {
  insertChannel(db, 'general', 'system_general', 222);
  insertPublic(db, 'g-u1', 'general', 'user', 'old general line');
  insertCliSession(db, 'general', 'p1');
  insertReadState(db, 'general');
}

function seedRoomWithMember(db: Database.Database): void {
  insertProviders(db, ['p1', 'p2', 'p3']);
  insertChannel(db, 'room', 'user', 1);
  db.prepare("INSERT INTO chat_rooms (channel_id, created_at, archived_at) VALUES ('room', 1, NULL)").run();
  insertMember(db, 'p1', null, null);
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

describe('042 default room and invites', () => {
  it('deletes every general-channel row and keeps the other room as it was', () => {
    const db = openAt('041-user-whispers');
    seedUserLikeInstall(db);
    const roomBefore = countRoomRows(db, 'room');
    runMigrations(db, migrations);
    for (const table of ['messages', 'opinion', 'chat_votes', 'chat_whisper_rounds',
      'chat_user_whisper_replies', 'cli_chat_sessions', 'channel_read_state']) {
      expect(count(db, `SELECT COUNT(*) AS n FROM ${table} WHERE channel_id = 'general'`)).toBe(0);
    }
    expect(count(db, "SELECT COUNT(*) AS n FROM channels WHERE kind = 'system_general'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM opinion_vote WHERE target_id = 'op-c'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM chat_vote_participants WHERE vote_id = 'v1'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM chat_vote_result_deliveries WHERE vote_id = 'v1'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH 'PURGED_GENERAL_TEXT'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH 'ROOM_KEEP_TEXT'")).toBe(1);
    expect(db.prepare("SELECT channel_id FROM notification_log WHERE id = 'n1'").get()).toEqual({ channel_id: null });
    expect(countRoomRows(db, 'room')).toEqual(roomBefore);
  });

  it('fails on the RESTRICT parent link without the detach step and succeeds with it', () => {
    const without = openAt('041-user-whispers');
    seedUserLikeInstall(without);
    expect(() => without.exec(DEFAULT_ROOM_MARKER_SQL + PURGE_GENERAL_CHANNEL_SQL))
      .toThrow(/FOREIGN KEY constraint failed/);
    const withDetach = openAt('041-user-whispers');
    seedUserLikeInstall(withDetach);
    expect(() => runMigrations(withDetach, migrations)).not.toThrow();
  });

  it.each([
    ['fresh DB', () => undefined, []],
    ['general row present', seedUserLikeInstall, ['general_channel_provisioned', 'general_channel_removed_by_042']],
    ['marker without a row (user already deleted it)', seedMarkerOnly,
      ['default_room_provisioned', 'general_channel_provisioned']],
  ] as const)('records the default-room marker only for %s as spec 4-4 says', (_name, seed, expected) => {
    const db = openAt('041-user-whispers');
    seed(db);
    runMigrations(db, migrations);
    expect(markers(db).map((row) => row.marker)).toEqual(expected);
  });

  it('dates the default-room marker from the general marker', () => {
    const db = openAt('041-user-whispers');
    seedMarkerOnly(db); // recorded_at 111
    runMigrations(db, migrations);
    expect(markers(db)).toContainEqual({ marker: 'default_room_provisioned', recorded_at: 111 });
  });

  it('dates the removal marker from the deleted channel creation time', () => {
    const db = openAt('041-user-whispers');
    seedUserLikeInstall(db); // general created_at 100
    runMigrations(db, migrations);
    expect(markers(db)).toContainEqual({ marker: 'general_channel_removed_by_042', recorded_at: 100 });
  });

  it('runs 039 through 042 in one boot from a 038 database with a general channel', () => {
    const db = openAt('038-cli-command-name');
    insertGeneralWithPublicMessage(db); // channel + 1 public user row + cli session + read state
    runMigrations(db, migrations);
    expect(markers(db)).toEqual([
      { marker: 'general_channel_provisioned', recorded_at: 222 },
      { marker: 'general_channel_removed_by_042', recorded_at: 222 },
    ]);
    expect(count(db, "SELECT COUNT(*) AS n FROM channels WHERE kind = 'system_general'")).toBe(0);
    expect(count(db, 'SELECT COUNT(*) AS n FROM messages')).toBe(0);
    expect(count(db, 'SELECT COUNT(*) AS n FROM cli_chat_sessions')).toBe(0);
    expect(count(db, 'SELECT COUNT(*) AS n FROM channel_read_state')).toBe(0);
  });

  it.each([
    ['fresh DB', () => undefined],
    ['general row present', seedUserLikeInstall],
    ['marker without a row', seedMarkerOnly],
  ] as const)('gives the same result when the delete and marker SQL run again (%s), and the migrator skips 042',
    (_name, seed) => {
      const db = openAt('041-user-whispers');
      seed(db);
      runMigrations(db, migrations);
      const snapshot = dumpAll(db);
      for (let run = 0; run < 2; run += 1) {
        db.exec(DEFAULT_ROOM_MARKER_SQL + DETACH_GENERAL_OPINION_PARENTS_SQL + PURGE_GENERAL_CHANNEL_SQL);
        expect(dumpAll(db)).toEqual(snapshot);
      }
      runMigrations(db, migrations);
      expect(dumpAll(db)).toEqual(snapshot);
      expect(count(db, `SELECT COUNT(*) AS n FROM migrations WHERE id = '${MIGRATION_ID}'`)).toBe(1);
    });

  it('adds both boundary columns as NULL for existing members', () => {
    const db = openAt('041-user-whispers');
    seedUserLikeInstall(db);
    runMigrations(db, migrations);
    expect(db.prepare(`SELECT joined_after_message_rowid, invited_at FROM chat_room_members
      WHERE channel_id = 'room'`).all()).toEqual([{ joined_after_message_rowid: null, invited_at: null }]);
  });

  it.each([
    ['INSERT with only the rowid', 'insert', 5, null],
    ['INSERT with only invited_at', 'insert', null, 9],
    ['INSERT with a negative boundary', 'insert', -1, 9],
    ['UPDATE of one column', 'update', 5, null],
    ['UPDATE to a negative boundary', 'update', -1, 9],
  ] as const)('rejects a half-set boundary row: %s', (_name, kind, rowid, invitedAt) => {
    const db = openAt(MIGRATION_ID);
    seedRoomWithMember(db);
    const run = kind === 'insert'
      ? () => insertMember(db, 'p2', rowid, invitedAt)
      : () => db.prepare(`UPDATE chat_room_members SET joined_after_message_rowid = ?, invited_at = ?
          WHERE provider_id = 'p1'`).run(rowid, invitedAt);
    expect(run).toThrow('chat_room_members join boundary half set');
  });

  it('accepts a boundary row with both columns set or both NULL', () => {
    const db = openAt(MIGRATION_ID);
    seedRoomWithMember(db);
    expect(() => insertMember(db, 'p2', 0, 9)).not.toThrow();
    expect(() => insertMember(db, 'p3', null, null)).not.toThrow();
    expect(() => db.prepare(`UPDATE chat_room_members SET joined_after_message_rowid = 3, invited_at = 4
      WHERE provider_id = 'p1'`).run()).not.toThrow();
  });
});
