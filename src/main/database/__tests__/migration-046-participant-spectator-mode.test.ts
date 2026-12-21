import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { isRoundSourceRow, roundSourceSql, type RoundSourceRowShape } from '../../channels/round-source-kinds';
import { runMigrations } from '../migrator';
import { migrations } from '../migrations';
import { indexExists, tableExists, triggerExists } from './_helpers';
import {
  AI_REPLY_REJECTION_CASES,
  AI_ROOT_REJECTION_OVERRIDES,
  AI_THREAD_ORDER_REJECTION_CASES,
  AI_WHISPER_ROW_DEFAULTS,
  type AiWhisperRow,
} from './ai-whisper-trigger-cases';

const MIGRATION_ID = '046-participant-spectator-mode';

const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });

function openThrough(lastId?: string): Database.Database {
  const db = new Database(':memory:');
  opened.push(db);
  db.pragma('foreign_keys = ON');
  runMigrations(db, lastId === undefined
    ? migrations
    : migrations.slice(0, migrations.findIndex((item) => item.id === lastId) + 1));
  return db;
}

function seedRoomsAndVotes(db: Database.Database): void {
  for (const id of ['alice', 'bob', 'carol']) {
    db.prepare(`INSERT INTO providers (id, display_name, kind, config_json, created_at, updated_at)
      VALUES (?, ?, 'api', '{}', 1, 1)`).run(id, id);
  }
  const ch = db.prepare(`INSERT INTO channels (id, project_id, name, kind, created_at) VALUES (?, NULL, ?, 'user', ?)`);
  ch.run('room', 'Room', 100);
  ch.run('room-2', 'Other', 200);
  ch.run('archived', 'Archived', 300);
  db.prepare(`INSERT INTO chat_rooms (channel_id, created_at, archived_at)
    VALUES ('room', 100, NULL), ('room-2', 200, NULL), ('archived', 300, 400)`).run();
  db.prepare(`INSERT INTO opinion (id, channel_id, kind, author_label, title, content, status, created_at, updated_at)
    VALUES ('q1', 'room', 'user-raised', 'vote-question', 'Q?', NULL, 'pending', 100, 100)`).run();
  db.prepare(`INSERT INTO chat_votes (id, opinion_id, channel_id, status, created_at)
    VALUES ('v1', 'q1', 'room', 'completed', 100)`).run();
}

function openMigrated(): Database.Database {
  const db = openThrough('045-remove-dm-channels');
  seedRoomsAndVotes(db);
  runMigrations(db, migrations);
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at)
    VALUES ('u1', 'room', 'user', 'user', 'user', 'hello', 1),
           ('u-other', 'room-2', 'user', 'user', 'user', 'other', 1),
           ('ai-line', 'room', 'alice', 'member', 'assistant', 'public line', 1)`).run();
  return db;
}

interface WhisperRow extends AiWhisperRow {
  channel: string;
  recipientKind: string | null;
}

function insertWhisper(db: Database.Database, row: WhisperRow): void {
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at,
      visibility, whisper_recipient_id, whisper_recipient_kind, whisper_sender_name, whisper_recipient_name,
      whisper_source_message_id, whisper_reply_to_message_id, whisper_thread_seq)
    VALUES (?, ?, ?, ?, ?, 'x', 2, 'whisper', ?, ?, ?, ?, ?, ?, ?)`)
    .run(row.id, row.channel, row.author, row.authorKind, row.role, row.recipient, row.recipientKind,
      row.senderName, row.recipientName, row.source, row.replyTo, row.seq);
}

function aiWhisper(db: Database.Database, overrides: Partial<WhisperRow> & { id: string }): void {
  insertWhisper(db, { ...AI_WHISPER_ROW_DEFAULTS, channel: 'room', recipientKind: 'member', ...overrides });
}

function aiToUser(db: Database.Database, overrides: Partial<WhisperRow> & { id: string; author: string }): void {
  insertWhisper(db, {
    channel: 'room', authorKind: 'member', role: 'assistant', recipient: 'user', recipientKind: 'user',
    senderName: overrides.author.toUpperCase(), recipientName: 'user', source: 'u1', replyTo: null, seq: 1,
    ...overrides,
  });
}

function userWhisper(db: Database.Database, overrides: Partial<WhisperRow> & { id: string; recipient: string }): void {
  insertWhisper(db, {
    channel: 'room', author: 'user', authorKind: 'user', role: 'user', recipientKind: 'member',
    senderName: 'user', recipientName: overrides.recipient.toUpperCase(), source: overrides.id, replyTo: null, seq: 1,
    ...overrides,
  });
}

function insertSystemRow(
  db: Database.Database,
  id: string,
  channelId: string,
  content: string,
  meta: Record<string, unknown> | null,
): void {
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, meta_json, created_at)
    VALUES (?, ?, 'system', 'system', 'system', ?, ?, 1)`)
    .run(id, channelId, content, meta === null ? null : JSON.stringify(meta));
}

describe('046 participant-spectator mode', () => {
  it('seeds one player seat per existing room including archived rooms', () => {
    const db = openThrough('045-remove-dm-channels');
    seedRoomsAndVotes(db);
    runMigrations(db, migrations);

    expect(tableExists(db, 'chat_room_seats')).toBe(true);
    const seats = db.prepare(`SELECT channel_id, seat_kind, seat_key, seat, updated_at
      FROM chat_room_seats ORDER BY updated_at ASC`).all();
    expect(seats).toEqual([
      { channel_id: 'room', seat_kind: 'user', seat_key: 'user', seat: 'player', updated_at: 100 },
      { channel_id: 'room-2', seat_kind: 'user', seat_key: 'user', seat: 'player', updated_at: 200 },
      { channel_id: 'archived', seat_kind: 'user', seat_key: 'user', seat: 'player', updated_at: 300 },
    ]);
  });

  it('defaults existing room options to visible, manual and no limit', () => {
    const db = openMigrated();
    const rooms = db.prepare(`SELECT channel_id, whisper_visibility, progression_mode, auto_round_limit
      FROM chat_rooms ORDER BY created_at ASC`).all();
    expect(rooms).toEqual([
      { channel_id: 'room', whisper_visibility: 'visible', progression_mode: 'manual', auto_round_limit: null },
      { channel_id: 'room-2', whisper_visibility: 'visible', progression_mode: 'manual', auto_round_limit: null },
      { channel_id: 'archived', whisper_visibility: 'visible', progression_mode: 'manual', auto_round_limit: null },
    ]);
  });

  it('defaults existing votes to opened_seat player', () => {
    const db = openMigrated();
    const row = db.prepare("SELECT opened_seat FROM chat_votes WHERE id = 'v1'").get();
    expect(row).toEqual({ opened_seat: 'player' });
  });

  it('rejects invalid values through CHECK', () => {
    const db = openMigrated();
    expect(() => db.prepare(`INSERT INTO chat_room_seats (channel_id, seat_kind, seat_key, seat, updated_at)
      VALUES ('room', 'guest', 'g1', 'host', 1)`).run()).toThrow(/CHECK constraint failed/);
    expect(() => db.prepare("UPDATE chat_rooms SET whisper_visibility = 'x' WHERE channel_id = 'room'").run())
      .toThrow(/CHECK constraint failed/);
    expect(() => db.prepare("UPDATE chat_rooms SET progression_mode = 'x' WHERE channel_id = 'room'").run())
      .toThrow(/CHECK constraint failed/);
    expect(() => db.prepare("UPDATE chat_rooms SET auto_round_limit = 0 WHERE channel_id = 'room'").run())
      .toThrow(/CHECK constraint failed/);
    expect(() => db.prepare("UPDATE chat_votes SET opened_seat = 'x' WHERE id = 'v1'").run())
      .toThrow(/CHECK constraint failed/);
  });

  it('accepts any seat_kind string', () => {
    const db = openMigrated();
    expect(() => db.prepare(`INSERT INTO chat_room_seats (channel_id, seat_kind, seat_key, seat, updated_at)
      VALUES ('room', 'guest', 'guest-1', 'spectator', 500)`).run()).not.toThrow();
    const row = db.prepare("SELECT seat FROM chat_room_seats WHERE seat_kind = 'guest' AND seat_key = 'guest-1'").get();
    expect(row).toEqual({ seat: 'spectator' });
  });

  it('deletes seats with their room', () => {
    const db = openMigrated();
    db.prepare("DELETE FROM chat_rooms WHERE channel_id = 'room'").run();
    const count = (db.prepare("SELECT COUNT(*) AS n FROM chat_room_seats WHERE channel_id = 'room'").get() as { n: number }).n;
    expect(count).toBe(0);
  });

  it('does not run 046 twice', () => {
    const db = openMigrated();
    expect(() => runMigrations(db, migrations)).not.toThrow();
    const count = (db.prepare('SELECT COUNT(*) AS n FROM migrations WHERE id = ?').get(MIGRATION_ID) as { n: number }).n;
    expect(count).toBe(1);
    expect(triggerExists(db, 'messages_whisper_insert_check')).toBe(true);
    expect(indexExists(db, 'idx_messages_whisper_root_source')).toBe(true);
    expect(indexExists(db, 'idx_messages_whisper_reply_root')).toBe(true);
  });

  it('accepts a system round source and rejects a failure notice as source', () => {
    const db = openMigrated();
    insertSystemRow(db, 'adv', 'room', 'round_advanced', { chatRoundAdvanced: {} });
    insertSystemRow(db, 'nar', 'room', 'narration', { chatNarration: { text: 't' } });
    insertSystemRow(db, 'vr', 'room', 'vote_result', {
      chatVoteResult: { voteId: 'v1', title: 'Q?', counts: { agree: 1, oppose: 0, abstain: 0, failed: 0 } },
    });
    insertSystemRow(db, 'fail', 'room', 'generate_failed', { chatError: 'generate_failed' });
    insertSystemRow(db, 'adv-no-meta', 'room', 'round_advanced', null);
    insertSystemRow(db, 'adv-other', 'room-2', 'round_advanced', { chatRoundAdvanced: {} });

    for (const [index, src] of ['adv', 'nar', 'vr'].entries()) {
      expect(() => aiWhisper(db, { id: `a-${index}`, source: src })).not.toThrow();
      expect(() => aiToUser(db, { id: `c-${index}`, author: 'alice', source: src })).not.toThrow();
    }

    for (const bad of ['fail', 'adv-no-meta', 'adv-other']) {
      expect(() => aiWhisper(db, { id: `bad-a-${bad}`, source: bad })).toThrow(/invalid whisper/);
      expect(() => aiToUser(db, { id: `bad-c-${bad}`, author: 'alice', source: bad }))
        .toThrow(/invalid user whisper reply/);
    }
  });

  it('keeps the 041 reply checks for a system-sourced thread', () => {
    const db = openMigrated();
    insertSystemRow(db, 'adv', 'room', 'round_advanced', { chatRoundAdvanced: {} });
    aiWhisper(db, { id: 'root', source: 'adv' });
    aiWhisper(db, { id: 'r2', author: 'bob', recipient: 'alice', source: 'adv', replyTo: 'root', seq: 2 });
    aiWhisper(db, { id: 'r3', author: 'alice', recipient: 'bob', source: 'adv', replyTo: 'root', seq: 3 });
    aiWhisper(db, { id: 'r4', author: 'bob', recipient: 'alice', source: 'adv', replyTo: 'root', seq: 4 });
    expect(() => aiWhisper(db, { id: 'r5', author: 'alice', recipient: 'bob', source: 'adv', replyTo: 'root', seq: 5 }))
      .toThrow(/invalid whisper reply/);

    // Direction check and missing previous seq on fresh system-sourced root.
    insertSystemRow(db, 'nar', 'room', 'narration', { chatNarration: { text: 'hi' } });
    aiWhisper(db, { id: 'root2', source: 'nar' });
    expect(() => aiWhisper(db, { id: 'wrong-dir', author: 'alice', recipient: 'bob', source: 'nar', replyTo: 'root2', seq: 2 }))
      .toThrow(/invalid whisper reply/);
    expect(() => aiWhisper(db, { id: 'skip-seq', author: 'alice', recipient: 'bob', source: 'nar', replyTo: 'root2', seq: 3 }))
      .toThrow(/invalid whisper reply/);
  });

  it('keeps user-sourced whispers exactly as before', () => {
    for (const [_label, author, recipient, seq] of AI_REPLY_REJECTION_CASES) {
      const db = openMigrated();
      aiWhisper(db, { id: 'root', source: 'u1' });
      expect(() => aiWhisper(db, { id: 'bad', author, recipient, source: 'u1', replyTo: 'root', seq }))
        .toThrow(/invalid (user )?whisper/);
    }
    for (const override of AI_ROOT_REJECTION_OVERRIDES) {
      const db = openMigrated();
      aiWhisper(db, { id: 'root', source: 'u1' });
      const pattern = override.id === 'by-user' ? /invalid (user )?whisper/ : /invalid whisper/;
      expect(() => aiWhisper(db, override)).toThrow(pattern);
    }
    for (const [_label, earlier, bad, error] of AI_THREAD_ORDER_REJECTION_CASES) {
      const db = openMigrated();
      aiWhisper(db, { id: 'root', source: 'u1' });
      const reply = ([id, author, recipient, replyTo, seq]: readonly [string, string, string, string, number]): void =>
        aiWhisper(db, {
          id, author, recipient, senderName: author.toUpperCase(), recipientName: recipient.toUpperCase(),
          source: 'u1', replyTo, seq,
        });
      for (const earlierRow of earlier) reply(earlierRow);
      expect(() => reply(bad)).toThrow(error);
    }
    const db = openMigrated();
    userWhisper(db, { id: 'uw1', recipient: 'bob', source: 'uw1' });
    aiToUser(db, { id: 'c1', author: 'alice', source: 'u1' });
    expect(() => insertWhisper(db, {
      id: 'd1', channel: 'room', author: 'bob', authorKind: 'member', role: 'assistant', recipient: 'user',
      recipientKind: 'user', senderName: 'BOB', recipientName: 'user', source: 'uw1', replyTo: 'uw1', seq: 2,
    })).not.toThrow();
  });

  it('trigger and runtime agree on every source row', () => {
    const db = openMigrated();
    db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, meta_json, created_at)
      VALUES ('pass', 'room', 'user', 'user', 'user', 'user_pass', '{"chatPass":"user_pass"}', 1)`).run();
    userWhisper(db, { id: 'uw1', recipient: 'bob', source: 'uw1' });
    insertSystemRow(db, 'adv', 'room', 'round_advanced', { chatRoundAdvanced: {} });
    insertSystemRow(db, 'nar', 'room', 'narration', { chatNarration: { text: 'scene' } });
    insertSystemRow(db, 'vr', 'room', 'vote_result', {
      chatVoteResult: { voteId: 'v1', title: 'Q?', counts: { agree: 1, oppose: 0, abstain: 0, failed: 0 } },
    });
    insertSystemRow(db, 'adv-no-meta', 'room', 'round_advanced', null);
    insertSystemRow(db, 'fail', 'room', 'timeout', { chatError: 'timeout' });
    insertSystemRow(db, 'adv-other', 'room-2', 'round_advanced', { chatRoundAdvanced: {} });

    const cases: Array<{ id: string; channelId: string; shape: RoundSourceRowShape }> = [
      { id: 'u1', channelId: 'room', shape: { role: 'user', authorKind: 'user', authorId: 'user', visibility: 'public', content: 'hello', meta: null } },
      { id: 'pass', channelId: 'room', shape: { role: 'user', authorKind: 'user', authorId: 'user', visibility: 'public', content: 'user_pass', meta: { chatPass: 'user_pass' } } },
      { id: 'uw1', channelId: 'room', shape: { role: 'user', authorKind: 'user', authorId: 'user', visibility: 'whisper', content: 'x', meta: null } },
      { id: 'adv', channelId: 'room', shape: { role: 'system', authorKind: 'system', authorId: 'system', visibility: 'public', content: 'round_advanced', meta: { chatRoundAdvanced: {} } } },
      { id: 'nar', channelId: 'room', shape: { role: 'system', authorKind: 'system', authorId: 'system', visibility: 'public', content: 'narration', meta: { chatNarration: { text: 'scene' } } } },
      { id: 'vr', channelId: 'room', shape: { role: 'system', authorKind: 'system', authorId: 'system', visibility: 'public', content: 'vote_result', meta: { chatVoteResult: { voteId: 'v1' } } } },
      { id: 'adv-no-meta', channelId: 'room', shape: { role: 'system', authorKind: 'system', authorId: 'system', visibility: 'public', content: 'round_advanced', meta: null } },
      { id: 'fail', channelId: 'room', shape: { role: 'system', authorKind: 'system', authorId: 'system', visibility: 'public', content: 'timeout', meta: { chatError: 'timeout' } } },
      { id: 'ai-line', channelId: 'room', shape: { role: 'assistant', authorKind: 'member', authorId: 'alice', visibility: 'public', content: 'public line', meta: null } },
      { id: 'adv-other', channelId: 'room-2', shape: { role: 'system', authorKind: 'system', authorId: 'system', visibility: 'public', content: 'round_advanced', meta: { chatRoundAdvanced: {} } } },
    ];

    for (const [idx, item] of cases.entries()) {
      const sameRoom = item.channelId === 'room';
      const runtimeAllowed = isRoundSourceRow(item.shape) && sameRoom;
      const sqlAllowed = Boolean((db.prepare(
        `SELECT EXISTS(SELECT 1 FROM messages m WHERE m.id = ? AND m.channel_id = 'room' AND ${roundSourceSql('m')}) AS ok`,
      ).get(item.id) as { ok: number }).ok);
      let triggerAllowed = true;
      try {
        aiWhisper(db, { id: `probe-${idx}`, source: item.id });
      } catch {
        triggerAllowed = false;
      }
      expect(sqlAllowed, `SQL mismatch on ${item.id}`).toBe(runtimeAllowed);
      expect(triggerAllowed, `Trigger mismatch on ${item.id}`).toBe(runtimeAllowed);
    }
  });

  it('matches the 041 user source text', () => {
    const db = openMigrated();
    userWhisper(db, { id: 'uw1', recipient: 'bob', source: 'uw1' });
    const check = (id: string): boolean => Boolean((db.prepare(
      `SELECT EXISTS(SELECT 1 FROM messages m WHERE m.id = ? AND ${roundSourceSql('m')}) AS ok`,
    ).get(id) as { ok: number }).ok);
    expect(check('u1')).toBe(true);
    expect(check('uw1')).toBe(false);
    expect(check('ai-line')).toBe(false);
  });
});
