import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import { ChatUserWhisperReplyRepository } from '../chat-user-whisper-reply-repository';

describe('ChatUserWhisperReplyRepository (spec 2026-10-18 7-4, 8-6)', () => {
  let db: Database.Database;
  let repo: ChatUserWhisperReplyRepository;

  /** A user whisper row (case B); the room must be open when it is stored. */
  function userWhisper(id: string, channelId: string, recipientId: string): void {
    db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at,
        visibility, whisper_recipient_id, whisper_recipient_kind, whisper_sender_name, whisper_recipient_name,
        whisper_source_message_id, whisper_reply_to_message_id, whisper_thread_seq)
      VALUES (?, ?, 'user', 'user', 'user', 'hi', 1, 'whisper', ?, 'member', 'user', ?, ?, NULL, 1)`)
      .run(id, channelId, recipientId, recipientId.toUpperCase(), id);
  }

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    for (const id of ['x', 'gone']) insertProvider(db, id);
    for (const id of ['room', 'room-b', 'archived']) insertChannel(db, id, null, 'user');
    db.prepare(`INSERT INTO chat_rooms (channel_id, created_at, archived_at)
      VALUES ('room', 1, NULL), ('room-b', 1, NULL), ('archived', 1, NULL)`).run();
    repo = new ChatUserWhisperReplyRepository(db);
  });
  afterEach(() => db.close());

  it('moves a reply from running to finished once', () => {
    userWhisper('uw', 'room', 'x');
    expect(repo.status('uw')).toBeNull();
    repo.start('uw', 'room');
    expect(repo.status('uw')).toBe('running');
    repo.finish('uw');
    repo.finish('uw');
    expect(repo.status('uw')).toBe('finished');
  });

  it('does not turn an interrupted reply into a finished one', () => {
    userWhisper('uw', 'room', 'x');
    repo.start('uw', 'room');
    repo.interruptChannel('room');
    repo.finish('uw');
    expect(repo.status('uw')).toBe('interrupted');
  });

  it('interrupts only the running replies of one room', () => {
    userWhisper('uw-a', 'room', 'x');
    userWhisper('uw-a-done', 'room', 'x');
    userWhisper('uw-b', 'room-b', 'x');
    repo.start('uw-a', 'room');
    repo.start('uw-a-done', 'room');
    repo.finish('uw-a-done');
    repo.start('uw-b', 'room-b');
    repo.interruptChannel('room');
    expect(repo.status('uw-a')).toBe('interrupted');
    expect(repo.status('uw-a-done')).toBe('finished');
    expect(repo.status('uw-b')).toBe('running');
  });

  it('lists every running reply at startup, oldest first, with whether its room is open', () => {
    userWhisper('uw-open', 'room', 'x');
    userWhisper('uw-archived', 'archived', 'x');
    userWhisper('uw-removed-ai', 'room', 'gone');
    userWhisper('uw-done', 'room', 'x');
    repo.start('uw-open', 'room');
    repo.start('uw-archived', 'archived');
    repo.start('uw-removed-ai', 'room');
    repo.start('uw-done', 'room');
    repo.finish('uw-done');
    db.prepare("UPDATE chat_rooms SET archived_at = 9 WHERE channel_id = 'archived'").run();
    // The AI was removed after the whisper was stored; `messages` has no FK to `providers`.
    db.prepare("DELETE FROM providers WHERE id = 'gone'").run();

    expect(repo.listRunningAtStartup()).toEqual([
      { whisperMessageId: 'uw-open', channelId: 'room', recipientProviderId: 'x', roomOpen: true },
      { whisperMessageId: 'uw-archived', channelId: 'archived', recipientProviderId: 'x', roomOpen: false },
      { whisperMessageId: 'uw-removed-ai', channelId: 'room', recipientProviderId: null, roomOpen: true },
    ]);
    // Listing changes nothing.
    expect(repo.status('uw-open')).toBe('running');
  });

  it('marks one running reply interrupted and refuses a reply that is not running', () => {
    userWhisper('uw', 'room', 'x');
    userWhisper('uw-other', 'room', 'x');
    repo.start('uw', 'room');
    repo.start('uw-other', 'room');

    repo.markInterrupted('uw');

    expect(repo.status('uw')).toBe('interrupted');
    expect(repo.status('uw-other')).toBe('running');
    expect(() => repo.markInterrupted('uw')).toThrow('User whisper reply uw is not running');
    repo.finish('uw-other');
    expect(() => repo.markInterrupted('uw-other')).toThrow('is not running');
    expect(() => repo.markInterrupted('missing')).toThrow('is not running');
    expect(repo.status('uw-other')).toBe('finished');
    expect(repo.listRunningAtStartup()).toEqual([]);
  });

  it('removes reply state with its room', () => {
    userWhisper('uw', 'room', 'x');
    repo.start('uw', 'room');
    db.prepare("DELETE FROM channels WHERE id = 'room'").run();
    expect(repo.status('uw')).toBeNull();
  });
});
