import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { CHAT_WHISPER_THREAD_MAX_MESSAGES } from '../../channels/chat-limits';
import { runMigrations } from '../migrator';
import { migrations } from '../migrations';
import { WHISPER_RECIPIENT_KIND_BACKFILL_SQL } from '../migrations/041-user-whispers';
import { indexExists, tableExists, triggerExists } from './_helpers';
import {
  AI_REPLY_REJECTION_CASES,
  AI_ROOT_REJECTION_OVERRIDES,
  AI_THREAD_ORDER_REJECTION_CASES,
  AI_WHISPER_ROW_DEFAULTS,
  type AiWhisperRow,
} from './ai-whisper-trigger-cases';

const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });

/** Full chain by default; `lastId` stops the chain there (for backfill tests). */
function openThrough(lastId?: string): Database.Database {
  const db = new Database(':memory:');
  opened.push(db);
  db.pragma('foreign_keys = ON');
  runMigrations(db, lastId === undefined
    ? migrations
    : migrations.slice(0, migrations.findIndex((item) => item.id === lastId) + 1));
  for (const id of ['alice', 'bob', 'carol']) {
    db.prepare(`INSERT INTO providers (id, display_name, kind, config_json, created_at, updated_at)
      VALUES (?, ?, 'api', '{}', 1, 1)`).run(id, id);
  }
  const channel = db.prepare(`INSERT INTO channels (id, project_id, name, kind, created_at)
    VALUES (?, NULL, ?, ?, 1)`);
  channel.run('room', 'Room', 'user');
  channel.run('room-2', 'Other', 'user');
  channel.run('archived', 'Archived', 'user');
  channel.run('general', 'General', 'system_general');
  channel.run('dm', 'Dm', 'dm');
  db.prepare(`INSERT INTO chat_rooms (channel_id, created_at, archived_at)
    VALUES ('room', 1, NULL), ('room-2', 1, NULL), ('archived', 1, 5)`).run();
  const publicUser = db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at)
    VALUES (?, ?, 'user', 'user', 'user', 'hello', 1)`);
  for (const [id, channelId] of [['u1', 'room'], ['u2', 'room'], ['u-other', 'room-2'], ['ua', 'archived'],
    ['ug', 'general'], ['ud', 'dm']]) {
    publicUser.run(id, channelId);
  }
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at)
    VALUES ('ai-line', 'room', 'alice', 'member', 'assistant', 'public line', 1)`).run();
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

/** An AI → AI row: the shared 035 case defaults plus the given recipient kind. */
function aiWhisper(db: Database.Database, recipientKind: string | null,
  overrides: Partial<WhisperRow> & { id: string }): void {
  insertWhisper(db, { ...AI_WHISPER_ROW_DEFAULTS, channel: 'room', recipientKind, ...overrides });
}

/** Case B: the user → an AI, source = the row itself. */
function userWhisper(db: Database.Database, row: Partial<WhisperRow> & { id: string; recipient: string }): void {
  insertWhisper(db, {
    channel: 'room', author: 'user', authorKind: 'user', role: 'user', recipientKind: 'member',
    senderName: 'user', recipientName: row.recipient.toUpperCase(), source: row.id, replyTo: null, seq: 1, ...row,
  });
}

/** Case C: an AI → the user from a round's public user source. */
function aiToUser(db: Database.Database, row: Partial<WhisperRow> & { id: string; author: string }): void {
  insertWhisper(db, {
    channel: 'room', authorKind: 'member', role: 'assistant', recipient: 'user', recipientKind: 'user',
    senderName: row.author.toUpperCase(), recipientName: 'user', source: 'u1', replyTo: null, seq: 1, ...row,
  });
}

/** Case D: the recipient AI answers a user whisper. */
function aiReplyToUser(db: Database.Database,
  row: Partial<WhisperRow> & { id: string; author: string; replyTo: string }): void {
  insertWhisper(db, {
    channel: 'room', authorKind: 'member', role: 'assistant', recipient: 'user', recipientKind: 'user',
    senderName: row.author.toUpperCase(), recipientName: 'user', source: row.replyTo, seq: 2, ...row,
  });
}

function publicRow(db: Database.Database, row: { kind: string | null }): void {
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at,
      whisper_recipient_kind) VALUES ('pub', 'room', 'alice', 'member', 'assistant', 'x', 3, ?)`).run(row.kind);
}

function row(db: Database.Database, id: string): Record<string, unknown> | undefined {
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Record<string, unknown> | undefined;
}

function kinds(db: Database.Database): Array<Record<string, unknown>> {
  return db.prepare(`SELECT id, whisper_recipient_kind FROM messages WHERE visibility = 'whisper'
    ORDER BY rowid`).all() as Array<Record<string, unknown>>;
}

function replyState(db: Database.Database, id: string): unknown {
  return db.prepare('SELECT status FROM chat_user_whisper_replies WHERE whisper_message_id = ?').get(id);
}

function insertReplyState(db: Database.Database, id: string, channelId: string): void {
  db.prepare(`INSERT INTO chat_user_whisper_replies (whisper_message_id, channel_id, status, created_at, updated_at)
    VALUES (?, ?, 'running', 1, 1)`).run(id, channelId);
}

describe('041 user whispers', () => {
  it('backfills every existing whisper row as member-to-member and gives the same result when run again', () => {
    const db = openThrough('040-chat-vote-error-cause');
    const legacy = db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content,
        created_at, visibility, whisper_recipient_id, whisper_sender_name, whisper_recipient_name,
        whisper_source_message_id, whisper_reply_to_message_id, whisper_thread_seq)
      VALUES (?, 'room', ?, 'member', 'assistant', 'x', 2, 'whisper', ?, ?, ?, 'u1', ?, ?)`);
    legacy.run('root-ab', 'alice', 'bob', 'ALICE', 'BOB', null, 1);
    legacy.run('reply-ba', 'bob', 'alice', 'BOB', 'ALICE', 'root-ab', 2);

    runMigrations(db, migrations);
    runMigrations(db, migrations);

    const before = kinds(db);
    expect(before).toEqual([
      { id: 'root-ab', whisper_recipient_kind: 'member' },
      { id: 'reply-ba', whisper_recipient_kind: 'member' },
    ]);
    expect(row(db, 'u1')?.whisper_recipient_kind).toBeNull();
    expect(row(db, 'ai-line')?.whisper_recipient_kind).toBeNull();
    expect((db.prepare("SELECT count(*) AS n FROM migrations WHERE id = '041-user-whispers'").get() as { n: number }).n)
      .toBe(1);
    db.exec(WHISPER_RECIPIENT_KIND_BACKFILL_SQL);
    expect(kinds(db)).toEqual(before);
  });

  it('keeps the insert trigger and both whisper indexes under their old names', () => {
    const db = openThrough();
    expect(triggerExists(db, 'messages_whisper_insert_check')).toBe(true);
    expect(indexExists(db, 'idx_messages_whisper_root_source')).toBe(true);
    expect(indexExists(db, 'idx_messages_whisper_reply_root')).toBe(true);
    expect(tableExists(db, 'chat_user_whisper_replies')).toBe(true);
  });

  it('pins the trigger thread cap to CHAT_WHISPER_THREAD_MAX_MESSAGES', () => {
    // The trigger writes the cap as the literal 4 (an applied migration never
    // follows a later edit of the app constant); this binds the two together.
    expect(CHAT_WHISPER_THREAD_MAX_MESSAGES).toBe(4);
    const db = openThrough();
    aiWhisper(db, 'member', { id: 'root' });
    aiWhisper(db, 'member', { id: 'r2', author: 'bob', recipient: 'alice', replyTo: 'root', seq: 2 });
    aiWhisper(db, 'member', { id: 'r3', replyTo: 'root', seq: 3 });
    aiWhisper(db, 'member', { id: 'r4', author: 'bob', recipient: 'alice', replyTo: 'root', seq: 4 });
    expect(row(db, 'r4')?.whisper_thread_seq).toBe(4);
    expect(() => aiWhisper(db, 'member', { id: 'r5', replyTo: 'root', seq: 5 })).toThrow(/invalid whisper reply/);
    expect(row(db, 'r5')).toBeUndefined();
  });

  it.each(AI_REPLY_REJECTION_CASES)('still rejects an AI reply with %s after 041', (_label, author, recipient, seq) => {
    const db = openThrough();
    aiWhisper(db, 'member', { id: 'root' });
    expect(() => aiWhisper(db, 'member', { id: 'bad', author, recipient, replyTo: 'root', seq }))
      .toThrow(/invalid (user )?whisper/);
    expect(row(db, 'bad')).toBeUndefined();
  });

  it.each(AI_ROOT_REJECTION_OVERRIDES)('still rejects the AI whisper override $id after 041', (override) => {
    const db = openThrough();
    aiWhisper(db, 'member', { id: 'root' });
    const pattern = override.id === 'by-user' ? /invalid (user )?whisper/ : /invalid whisper/;
    expect(() => aiWhisper(db, 'member', override)).toThrow(pattern);
    expect(row(db, override.id)).toBeUndefined();
  });

  it.each(AI_THREAD_ORDER_REJECTION_CASES)('still rejects an AI reply with %s after 041', (_label, earlier, bad,
    error) => {
    const db = openThrough();
    aiWhisper(db, 'member', { id: 'root' });
    const reply = ([id, author, recipient, replyTo, seq]: readonly [string, string, string, string, number]): void =>
      aiWhisper(db, 'member', { id, author, recipient, senderName: author.toUpperCase(),
        recipientName: recipient.toUpperCase(), replyTo, seq });
    for (const earlierRow of earlier) reply(earlierRow);
    expect(() => reply(bad)).toThrow(error);
    expect(kinds(db).map((item) => item.id)).toEqual(['root', ...earlier.map(([id]) => id)]);
  });

  it('accepts a user whisper whose source is itself, sent to a registered AI in an open room (case B)', () => {
    const db = openThrough();
    userWhisper(db, { id: 'uw1', recipient: 'bob', source: 'uw1' });
    userWhisper(db, { id: 'uw2', recipient: 'bob', source: 'uw2' });
    expect(row(db, 'uw1')).toMatchObject({ author_kind: 'user', whisper_recipient_kind: 'member', whisper_thread_seq: 1 });
    expect(row(db, 'uw2')).toMatchObject({ whisper_source_message_id: 'uw2' });
  });

  it('accepts an AI first whisper to the user from a public user source (case C) and one per round per AI', () => {
    const db = openThrough();
    aiToUser(db, { id: 'c1', author: 'alice', source: 'u1' });
    expect(row(db, 'c1')).toMatchObject({ whisper_recipient_id: 'user', whisper_recipient_kind: 'user' });
    expect(() => aiToUser(db, { id: 'c2', author: 'alice', source: 'u1' })).toThrow(/UNIQUE/);
    aiToUser(db, { id: 'c3', author: 'bob', source: 'u1' });
    aiToUser(db, { id: 'c4', author: 'alice', source: 'u2' });
    expect(kinds(db).map((item) => item.id)).toEqual(['c1', 'c3', 'c4']);
  });

  it('accepts exactly one AI reply at position 2 to a user whisper (case D)', () => {
    const db = openThrough();
    userWhisper(db, { id: 'uw1', recipient: 'bob', source: 'uw1' });
    aiReplyToUser(db, { id: 'd1', author: 'bob', replyTo: 'uw1', source: 'uw1', seq: 2 });
    expect(row(db, 'd1')).toMatchObject({ whisper_recipient_kind: 'user', whisper_reply_to_message_id: 'uw1' });
    expect(() => aiReplyToUser(db, { id: 'd2', author: 'bob', replyTo: 'uw1', source: 'uw1', seq: 2 }))
      .toThrow(/UNIQUE/);
  });

  it.each<[string, (db: Database.Database) => void, RegExp]>([
    ['a reply written by the user', (db) => userWhisper(db, { id: 'bad', recipient: 'bob', replyTo: 'uw1',
      seq: 2 }), /invalid user whisper/],
    ['a reply to an AI-to-user whisper (case C row)', (db) => aiReplyToUser(db, { id: 'bad', author: 'alice',
      replyTo: 'c1' }), /invalid user whisper reply/],
    ['position 3 in a user thread', (db) => aiReplyToUser(db, { id: 'bad', author: 'bob', replyTo: 'uw1',
      seq: 3 }), /invalid user whisper reply/],
    ['a reply from an AI other than the recipient', (db) => aiReplyToUser(db, { id: 'bad', author: 'alice',
      replyTo: 'uw1' }), /invalid user whisper reply/],
    ['a reply whose source is not its root', (db) => aiReplyToUser(db, { id: 'bad', author: 'bob',
      replyTo: 'uw1', source: 'u1' }), /invalid user whisper reply/],
    ['a user whisper whose source is another row', (db) => userWhisper(db, { id: 'bad', recipient: 'bob',
      source: 'u1' }), /invalid user whisper/],
    ['a user whisper in the general channel', (db) => userWhisper(db, { id: 'bad', recipient: 'bob',
      channel: 'general' }), /invalid user whisper/],
    ['a user whisper in a DM', (db) => userWhisper(db, { id: 'bad', recipient: 'bob', channel: 'dm' }),
      /invalid user whisper/],
    ['a user whisper in an archived room', (db) => userWhisper(db, { id: 'bad', recipient: 'bob',
      channel: 'archived' }), /invalid user whisper/],
    ['a user whisper to an unregistered AI', (db) => userWhisper(db, { id: 'bad', recipient: 'ghost' }),
      /invalid user whisper/],
    ['a user whisper to the user', (db) => userWhisper(db, { id: 'bad', recipient: 'user',
      recipientKind: 'user' }), /invalid whisper/],
    ['an AI whisper to the user in the general channel', (db) => aiToUser(db, { id: 'bad', author: 'alice',
      channel: 'general', source: 'ug' }), /invalid user whisper reply/],
    ['an AI whisper to the user in a DM', (db) => aiToUser(db, { id: 'bad', author: 'alice', channel: 'dm',
      source: 'ud' }), /invalid user whisper reply/],
    ['an AI whisper to the user in an archived room', (db) => aiToUser(db, { id: 'bad', author: 'alice',
      channel: 'archived', source: 'ua' }), /invalid user whisper reply/],
    ['an AI whisper to the user from an AI source', (db) => aiToUser(db, { id: 'bad', author: 'alice',
      source: 'ai-line' }), /invalid user whisper reply/],
    ['an AI whisper to the user whose recipient id is not "user"', (db) => aiToUser(db, { id: 'bad',
      author: 'alice', recipient: 'bob' }), /invalid user whisper reply/],
    ['an AI reply to a user whisper once the room is archived', (db) => {
      db.prepare("UPDATE chat_rooms SET archived_at = 9 WHERE channel_id = 'room'").run();
      aiReplyToUser(db, { id: 'bad', author: 'bob', replyTo: 'uw1' });
    }, /invalid user whisper reply/],
    // An AI registered under the id `user` lines the pair up with an AI -> user root: only the
    // root's kind columns tell the two apart (case A reply check).
    ['an AI-to-AI reply whose root is an AI-to-user whisper', (db) => {
      db.prepare(`INSERT INTO providers (id, display_name, kind, config_json, created_at, updated_at)
        VALUES ('user', 'user', 'api', '{}', 1, 1)`).run();
      aiWhisper(db, 'member', { id: 'bad', author: 'user', recipient: 'alice', senderName: 'USER',
        recipientName: 'ALICE', replyTo: 'c1', seq: 2 });
    }, /invalid whisper reply/],
    ['a user whisper whose role is not user', (db) => userWhisper(db, { id: 'bad', recipient: 'bob',
      role: 'assistant' }), /invalid user whisper/],
    ['an AI whisper to the user whose role is not assistant', (db) => aiToUser(db, { id: 'bad', author: 'alice',
      role: 'user' }), /invalid user whisper reply/],
    ['an AI reply to a user whisper whose role is not assistant', (db) => aiReplyToUser(db, { id: 'bad',
      author: 'bob', replyTo: 'uw1', role: 'user' }), /invalid user whisper reply/],
    ['an AI reply to a user whisper of another room', (db) => {
      userWhisper(db, { id: 'uw-room-2', recipient: 'bob', channel: 'room-2' });
      aiReplyToUser(db, { id: 'bad', author: 'bob', replyTo: 'uw-room-2' });
    }, /invalid user whisper reply/],
    ['a whisper with no recipient kind', (db) => aiWhisper(db, null, { id: 'bad' }), /invalid whisper/],
    ['a whisper with an unknown recipient kind', (db) => aiWhisper(db, 'system', { id: 'bad' }),
      /CHECK constraint|invalid whisper/],
  ])('rejects %s', (_label, insert, pattern) => {
    const db = openThrough();
    userWhisper(db, { id: 'uw1', recipient: 'bob', source: 'uw1' });
    aiToUser(db, { id: 'c1', author: 'alice', source: 'u1' });
    expect(() => insert(db)).toThrow(pattern);
    expect(row(db, 'bad')).toBeUndefined();
  });

  it('rejects a public row that carries a recipient kind', () => {
    const db = openThrough();
    expect(() => publicRow(db, { kind: 'member' })).toThrow(/public message has whisper metadata/);
    expect(() => publicRow(db, { kind: 'user' })).toThrow(/public message has whisper metadata/);
    publicRow(db, { kind: null });
    expect(row(db, 'pub')?.whisper_recipient_kind).toBeNull();
  });

  it('drops the reply state row with its whisper and with its channel', () => {
    const db = openThrough();
    userWhisper(db, { id: 'uw1', recipient: 'bob', source: 'uw1' });
    insertReplyState(db, 'uw1', 'room');
    expect(replyState(db, 'uw1')).toEqual({ status: 'running' });
    expect(() => db.prepare(`INSERT INTO chat_user_whisper_replies
      (whisper_message_id, channel_id, status, created_at, updated_at) VALUES ('uw1', 'room', 'lost', 1, 1)`).run())
      .toThrow(/constraint/i);
    db.prepare("DELETE FROM messages WHERE id = 'uw1'").run();
    expect(replyState(db, 'uw1')).toBeUndefined();

    userWhisper(db, { id: 'uw2', recipient: 'bob', source: 'uw2' });
    insertReplyState(db, 'uw2', 'room');
    db.prepare("DELETE FROM channels WHERE id = 'room'").run();
    expect(replyState(db, 'uw2')).toBeUndefined();
  });
});
