import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations/index';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';
import { storedWhisperRecipientKind } from '../whisper-row';

const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });

describe('stored whisper rows', () => {
  it('reads the recipient kind of a stored whisper', () => {
    expect(storedWhisperRecipientKind('w1', 'user')).toBe('user');
    expect(storedWhisperRecipientKind('w1', 'member')).toBe('member');
  });

  it('reports a whisper row without a recipient kind as damaged data', () => {
    expect(() => storedWhisperRecipientKind('w1', null))
      .toThrow('Whisper w1 has no valid recipient kind (whisper_recipient_kind)');
    expect(() => storedWhisperRecipientKind('w1', undefined)).toThrow(/w1/);
    expect(() => storedWhisperRecipientKind('w1', 'system')).toThrow(/w1/);
  });

  it('round-trips recipientKind through MessageService.appendWhisper and listByChannel', () => {
    const db = new Database(':memory:');
    opened.push(db);
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    insertProvider(db, 'alice');
    insertProvider(db, 'bob');
    insertChannel(db, 'room', null, 'user', 'Room');
    const service = new MessageService(new MessageRepository(db));
    const source = service.append({ channelId: 'room', authorId: 'user', authorKind: 'user', role: 'user',
      content: 'u1' });
    service.appendWhisper({ channelId: 'room', authorId: 'alice', recipientId: 'bob', recipientKind: 'member',
      senderName: 'Alice', recipientName: 'Bob', sourceMessageId: source.id, content: 'secret' });

    const listed = service.listByChannel('room', {}, { kind: 'observer' });
    expect(listed[0]?.whisper?.recipientKind).toBe('member');
    expect((db.prepare("SELECT whisper_recipient_kind AS kind FROM messages WHERE visibility = 'whisper'")
      .get() as { kind: string }).kind).toBe('member');
  });
});
