import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MessageViewer } from '../../../shared/message-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';
import { messageVisibilitySql } from '../message-visibility';
import { JOIN_ROOM_ID, seedJoinBoundaryRoom, type JoinBoundaryRoom } from './room-join-fixtures';

const PROVIDER: MessageViewer = { kind: 'provider', providerId: 'carol' };
const PUBLIC: MessageViewer = { kind: 'public' };
const OBSERVER: MessageViewer = { kind: 'observer' };

describe('observer-only chat failure notices (A4)', () => {
  let db: Database.Database;
  let service: MessageService;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    for (const id of ['bob', 'carol']) insertProvider(db, id);
    insertChannel(db, 'room', null, 'user');
    service = new MessageService(new MessageRepository(db));
    const user = (content: string) => service.append({ channelId: 'room', meetingId: null,
      authorId: 'user', authorKind: 'user', role: 'user', content });
    const failure = (content: string) => service.append({ channelId: 'room', meetingId: null,
      authorId: 'bob', authorKind: 'member', role: 'system', content,
      meta: { chatError: 'invalid_response' } });
    user('first question');
    failure('invalid_response');
    user('second question');
    service.append({ channelId: 'room', meetingId: null, authorId: 'bob',
      authorKind: 'member', role: 'system', content: 'legacy system row' });
    failure('invalid_response');
    failure('invalid_response');
  });
  afterEach(() => db.close());

  it('lists notices for the observer only, filtering before LIMIT for model viewers', () => {
    expect(service.listByChannel('room', { limit: 3 }, OBSERVER).map((m) => m.content))
      .toEqual(['invalid_response', 'invalid_response', 'legacy system row']);
    for (const viewer of [PROVIDER, PUBLIC]) {
      // Legacy system rows are observer-only too (spec 2026-09-29 §C): old
      // failure lines carry provider error text that names the CLI or model.
      expect(service.listByChannel('room', { limit: 3 }, viewer).map((m) => m.content))
        .toEqual(['second question', 'first question']);
      expect(service.search('legacy', { channelId: 'room' }, viewer)).toEqual([]);
    }
    expect(service.searchWithContext('legacy', { channelId: 'room' }, OBSERVER)).toHaveLength(1);
  });

  it('finds notices through observer search only', () => {
    expect(service.searchWithContext('invalid_response', { channelId: 'room' }, OBSERVER)).toHaveLength(3);
    for (const viewer of [PROVIDER, PUBLIC]) {
      expect(service.search('invalid_response', { channelId: 'room' }, viewer)).toEqual([]);
      expect(service.searchWithContext('invalid_response', { channelId: 'room' }, viewer)).toEqual([]);
    }
  });

  it('treats silence notices as observer-only too, before LIMIT and in search (W4)', () => {
    for (const code of ['turn_passed', 'reply_passed'] as const) {
      service.append({ channelId: 'room', meetingId: null, authorId: 'bob', authorKind: 'member',
        role: 'system', content: code, meta: { chatSilence: { code, speakerName: 'Bob' } } });
    }
    expect(service.listByChannel('room', { limit: 2 }, OBSERVER).map((m) => m.content))
      .toEqual(['reply_passed', 'turn_passed']);
    for (const viewer of [PROVIDER, PUBLIC]) {
      expect(service.listByChannel('room', { limit: 2 }, viewer).map((m) => m.content))
        .toEqual(['second question', 'first question']);
      expect(service.search('passed', { channelId: 'room' }, viewer)).toEqual([]);
    }
    expect(service.searchWithContext('passed', { channelId: 'room' }, OBSERVER)).toHaveLength(2);
  });
});

describe('user whispers (spec 2026-10-18 §12)', () => {
  let db: Database.Database;
  let service: MessageService;
  const labels = new Map<string, string>();
  const provider = (providerId: string): MessageViewer => ({ kind: 'provider', providerId });
  const ids = (messages: Array<{ id: string }>) => messages.map((m) => labels.get(m.id) ?? m.id);

  beforeEach(() => {
    labels.clear();
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    // `user` is an AI registered under the id "user" (spec 7-2): it must never
    // see whispers addressed to the human user.
    for (const id of ['x', 'y', 'user']) insertProvider(db, id);
    insertChannel(db, 'room', null, 'user');
    db.prepare("INSERT INTO chat_rooms (channel_id, created_at, archived_at) VALUES ('room', 1, NULL)").run();
    service = new MessageService(new MessageRepository(db));
    const user = (content: string) => service.append({ channelId: 'room', meetingId: null,
      authorId: 'user', authorKind: 'user', role: 'user', content });
    const first = user('first public');
    labels.set(first.id, 'p1');
    const second = user('second public');
    labels.set(second.id, 'p2');
    // Whisper rows are the newest rows (F14), so a filter applied after LIMIT fails.
    const uw = service.appendUserWhisper({ channelId: 'room', recipientId: 'x', recipientName: 'X',
      content: 'secret from the user' });
    labels.set(uw.id, 'uw');
    const d = service.appendWhisper({ channelId: 'room', authorId: 'x', recipientId: 'user', recipientKind: 'user',
      senderName: 'X', recipientName: 'user', content: 'secret reply to the user',
      sourceMessageId: uw.id, replyToMessageId: uw.id, threadSeq: 2 });
    labels.set(d.id, 'd');
    const c = service.appendWhisper({ channelId: 'room', authorId: 'x', recipientId: 'user', recipientKind: 'user',
      senderName: 'X', recipientName: 'user', content: 'secret first whisper to the user',
      sourceMessageId: second.id });
    labels.set(c.id, 'c');
  });
  afterEach(() => db.close());

  const WHISPERS = ['uw', 'd', 'c'];

  it('shows a user whisper, its reply and an AI whisper to the user only to that AI and the observer', () => {
    expect(ids(service.listByChannel('room', {}, provider('x')))).toEqual(expect.arrayContaining(WHISPERS));
    expect(ids(service.listByChannel('room', {}, provider('y'))).filter((id) => WHISPERS.includes(id))).toEqual([]);
    expect(ids(service.listByChannel('room', {}, PUBLIC)).filter((id) => WHISPERS.includes(id))).toEqual([]);
    expect(ids(service.listByChannel('room', {}, OBSERVER))).toEqual(expect.arrayContaining(WHISPERS));
  });

  it('never shows whispers addressed to the human user to an AI registered with the id "user"', () => {
    expect(ids(service.listByChannel('room', {}, provider('user'))).filter((id) => WHISPERS.includes(id)))
      .toEqual([]);
    expect(service.search('secret', { channelId: 'room' }, provider('user'))).toEqual([]);
  });

  it('filters user whispers before LIMIT for the third AI', () => {
    expect(ids(service.listByChannel('room', { limit: 2 }, provider('y')))).toEqual(['p2', 'p1']);
    expect(ids(service.listByChannel('room', { limit: 2 }, provider('user')))).toEqual(['p2', 'p1']);
    expect(ids(service.listByChannel('room', { limit: 3 }, provider('x')))).toEqual(['c', 'd', 'uw']);
  });

  it('leaves user whispers out of model search for the third AI', () => {
    expect(service.search('secret', { channelId: 'room' }, provider('y'))).toEqual([]);
    expect(service.searchWithContext('secret', { channelId: 'room' }, provider('y'))).toEqual([]);
    expect(ids(service.search('secret', { channelId: 'room' }, provider('x'))).sort()).toEqual([...WHISPERS].sort());
  });
});

describe('room join boundary (spec 2026-10-20 7-3, 7-4)', () => {
  let room: JoinBoundaryRoom;
  const contents = (rows: Array<{ content: string }>) => rows.map((m) => m.content).sort();

  beforeEach(() => { room = seedJoinBoundaryRoom(); });
  afterEach(() => room.db.close());

  function appendSystemNotice(channelId: string): void {
    room.messages.append({ channelId, meetingId: null, authorId: 'p1', authorKind: 'member',
      role: 'system', content: 'POST_NOTICE', meta: { chatError: 'invalid_response' } });
  }
  function appendWhisperAfterBoundaryTo(recipientId: string): void {
    room.messages.appendWhisper({ channelId: JOIN_ROOM_ID, authorId: 'p1', recipientId,
      recipientKind: 'member', senderName: 'P1', recipientName: recipientId.toUpperCase(),
      content: 'POST_WHISPER', sourceMessageId: room.preJoinRowId });
  }

  it('filters pre-join rows for the provider viewer before LIMIT', () => {
    // The fixture's clock skew puts only pre-join rows among the 50 newest by
    // created_at, so a boundary filter applied after LIMIT would return none.
    expect(contents(room.repo.listByChannel('room', { limit: 50 }, PUBLIC))
      .filter((c) => c.startsWith('POST_'))).toEqual([]);
    const rows = room.repo.listByChannel('room', { limit: 50 }, { kind: 'provider', providerId: 'late' });
    expect(contents(rows)).toEqual(['POST_0', 'POST_1', 'POST_2']);
  });

  it('keeps the full history for a member without a boundary', () => {
    expect(room.repo.listByChannel('room', { limit: 200 }, { kind: 'provider', providerId: 'p1' }))
      .toHaveLength(64);
  });

  it('shows the invited member a whisper sent to it after the boundary', () => {
    appendWhisperAfterBoundaryTo('late');
    expect(contents(room.repo.listByChannel('room', { limit: 50 }, { kind: 'provider', providerId: 'late' })))
      .toEqual(['POST_0', 'POST_1', 'POST_2', 'POST_WHISPER']);
  });

  it('member-public sees post-join public rows only, never a whisper, never a system row', () => {
    appendSystemNotice('room'); appendWhisperAfterBoundaryTo('late');
    const rows = room.repo.listByChannel('room', { limit: 50 }, { kind: 'member-public', providerId: 'late' });
    expect(rows.every((m) => m.visibility === 'public' && m.role !== 'system')).toBe(true);
    expect(contents(rows)).toEqual(['POST_0', 'POST_1', 'POST_2']);
  });

  it('treats a provider who is no member of the channel as having no boundary', () => {
    expect(room.repo.listByChannel('room', { limit: 200 }, { kind: 'member-public', providerId: 'outsider' }))
      .toHaveLength(63);
  });

  it('keeps pre-join rows out of model search for the invited member', () => {
    expect(room.repo.search('PRE_JOIN_0', { channelId: 'room' }, { kind: 'provider', providerId: 'late' }))
      .toEqual([]);
    expect(room.repo.search('PRE_JOIN_0', { channelId: 'room' }, { kind: 'provider', providerId: 'p1' }))
      .toHaveLength(1);
  });

  it('rejects a member-public viewer without a provider id', () => {
    expect(() => messageVisibilitySql('m', { kind: 'member-public', providerId: '' })).toThrow('requires an id');
  });
});
