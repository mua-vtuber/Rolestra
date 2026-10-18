import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHAT_USER_MESSAGE_MAX_CHARS } from '../../../shared/chat-message-limits';
import type { Message } from '../../../shared/message-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import { ChannelRepository } from '../channel-repository';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { ChatUserWhisperReplyRepository } from '../chat-user-whisper-reply-repository';
import { MessageRepository } from '../message-repository';
import { type AppendUserWhisperInput, type AppendWhisperInput, MessageService } from '../message-service';

const input: AppendUserWhisperInput = { channelId: 'room', recipientId: 'x', recipientName: 'X', content: 'hi' };

/** Lookups the room guard never reaches: `assertAppendAllowed` reads the room row only. */
const unusedLookup = {
  get: (): never => { throw new Error('provider lookup is not used by the room guard'); },
  getProfile: (): never => { throw new Error('profile lookup is not used by the room guard'); },
};

describe('MessageService.appendUserWhisper (spec 2026-10-18 7-1, 7-4)', () => {
  let db: Database.Database;
  let service: MessageService;
  let replies: ChatUserWhisperReplyRepository;
  let publicSource: Message;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    for (const id of ['x', 'y']) insertProvider(db, id);
    insertChannel(db, 'room', null, 'user');
    insertChannel(db, 'archived', null, 'user');
    db.prepare(`INSERT INTO chat_rooms (channel_id, created_at, archived_at)
      VALUES ('room', 1, NULL), ('archived', 1, 5)`).run();
    const channels = new ChannelRepository(db);
    const rooms = new ChatRoomService(new ChatRoomRepository(db, channels), channels, unusedLookup, unusedLookup);
    service = new MessageService(new MessageRepository(db), rooms);
    replies = new ChatUserWhisperReplyRepository(db);
    publicSource = service.append({ channelId: 'room', authorId: 'user', authorKind: 'user', role: 'user',
      content: 'opening' });
  });
  afterEach(() => db.close());

  const replyTo = (root: Message, override: Partial<AppendWhisperInput> = {}): AppendWhisperInput => ({
    channelId: 'room', authorId: 'x', recipientId: 'user', recipientKind: 'user', senderName: 'X',
    recipientName: 'user', content: 'ok', sourceMessageId: root.id, replyToMessageId: root.id, threadSeq: 2,
    ...override,
  } as AppendWhisperInput);

  it('stores a user whisper as its own source at position 1 and emits it after the transaction', () => {
    const seen: string[] = [];
    service.on('message', (m) => seen.push(`${m.id}:${replies.status(m.id)}`));
    const message = service.appendUserWhisper(input, (m) => replies.start(m.id, 'room'));
    expect(message).toMatchObject({ authorId: 'user', authorKind: 'user', role: 'user', visibility: 'whisper',
      whisper: { recipientId: 'x', recipientKind: 'member', senderName: 'user', recipientName: 'X',
        sourceMessageId: message.id, replyToMessageId: null, threadSeq: 1 } });
    expect(seen).toEqual([`${message.id}:running`]);
    expect(service.listByChannel('room', {}, { kind: 'observer' }).find((m) => m.id === message.id))
      .toEqual(message);
  });

  it('stores neither the whisper nor its reply state when the second write fails', () => {
    const seen: string[] = [];
    service.on('message', (m) => seen.push(m.id));
    let started: string | null = null;
    expect(() => service.appendUserWhisper(input, (m) => {
      replies.start(m.id, 'room');
      started = m.id;
      throw new Error('state write failed');
    })).toThrow('state write failed');
    expect(service.listByChannel('room', {}, { kind: 'observer' }).filter((m) => m.visibility === 'whisper'))
      .toEqual([]);
    expect(started).not.toBeNull();
    expect(replies.status(started as unknown as string)).toBeNull();
    expect(seen).toEqual([]);
  });

  it.each([
    ['blank content', { content: '   ' }],
    ['content over CHAT_USER_MESSAGE_MAX_CHARS', { content: 'a'.repeat(CHAT_USER_MESSAGE_MAX_CHARS + 1) }],
    ['a blank recipient name', { recipientName: ' ' }],
    ['a blank recipient id', { recipientId: '' }],
    ['the user literal as recipient', { recipientId: 'user' }],
  ])('refuses %s before SQLite', (_label, override) => {
    // The trigger's own message is the lowercase `invalid user whisper`; the
    // service message is capitalised, so this proves the service refused first.
    expect(() => service.appendUserWhisper({ ...input, ...override })).toThrow('Invalid whisper');
  });

  it('accepts content of exactly CHAT_USER_MESSAGE_MAX_CHARS', () => {
    const message = service.appendUserWhisper({ ...input, content: 'a'.repeat(CHAT_USER_MESSAGE_MAX_CHARS) });
    expect(message.content).toHaveLength(CHAT_USER_MESSAGE_MAX_CHARS);
  });

  it('refuses a user whisper in an archived room through the room guard', () => {
    expect(() => service.appendUserWhisper({ ...input, channelId: 'archived' })).toThrow('Chat room archived');
  });

  it('stores an AI reply to a user whisper at position 2 with the root as its source (case D)', () => {
    const root = service.appendUserWhisper(input);
    const reply = service.appendWhisper(replyTo(root));
    expect(reply).toMatchObject({ authorId: 'x', authorKind: 'member', role: 'assistant' });
    expect(reply.whisper).toMatchObject({ recipientId: 'user', recipientKind: 'user', threadSeq: 2,
      replyToMessageId: root.id, sourceMessageId: root.id });
  });

  it('stores an AI first whisper to the user from a public user source (case C)', () => {
    const whisper = service.appendWhisper({ channelId: 'room', authorId: 'x', recipientId: 'user',
      recipientKind: 'user', senderName: 'X', recipientName: 'user', content: 'psst',
      sourceMessageId: publicSource.id });
    expect(whisper.whisper).toMatchObject({ recipientId: 'user', recipientKind: 'user', threadSeq: 1,
      replyToMessageId: null, sourceMessageId: publicSource.id });
  });

  it('refuses an AI first whisper to the user whose source is not a public user row', () => {
    const root = service.appendUserWhisper(input);
    expect(() => service.appendWhisper({ channelId: 'room', authorId: 'x', recipientId: 'user',
      recipientKind: 'user', senderName: 'X', recipientName: 'user', content: 'psst',
      sourceMessageId: root.id })).toThrow('Invalid whisper source');
  });

  it.each<[string, (root: Message) => AppendWhisperInput, string | RegExp]>([
    ['a second reply to the same user whisper', (root) => replyTo(root), /UNIQUE/],
    ['position 3 on a user thread', (root) => replyTo(root, { threadSeq: 3 } as Partial<AppendWhisperInput>),
      'Invalid whisper reply'],
    ['a reply from an AI that was not the recipient', (root) => replyTo(root, { authorId: 'y', senderName: 'Y' }),
      'Invalid whisper reply'],
    ['a reply whose source is not the user whisper', (root) => replyTo(root, { sourceMessageId: publicSource.id }),
      'Invalid whisper reply'],
    ['an AI-to-user whisper whose recipient id is not "user"', (root) => replyTo(root, { recipientId: 'y' }),
      'Invalid whisper'],
    ['an AI-to-AI reply whose root is a user whisper', (root) => replyTo(root, { recipientKind: 'member',
      sourceMessageId: publicSource.id }), 'Invalid whisper reply'],
  ])('refuses %s', (label, build, expected) => {
    const root = service.appendUserWhisper(input);
    if (label === 'a second reply to the same user whisper') service.appendWhisper(replyTo(root));
    expect(() => service.appendWhisper(build(root))).toThrow(expected);
  });

  it('refuses a reply to an AI-to-user whisper', () => {
    const aiRoot = service.appendWhisper({ channelId: 'room', authorId: 'x', recipientId: 'user',
      recipientKind: 'user', senderName: 'X', recipientName: 'user', content: 'psst',
      sourceMessageId: publicSource.id });
    expect(() => service.appendWhisper(replyTo(aiRoot))).toThrow('Invalid whisper reply');
    expect(() => service.appendWhisper(replyTo(aiRoot, { sourceMessageId: publicSource.id })))
      .toThrow('Invalid whisper reply');
  });

  it('refuses an AI-to-AI reply to a root that went to the user, even from an AI whose id is "user"', () => {
    // Only the recipient kind tells this AI apart from the human user: the
    // thread step (root recipient id "user" writes position 2) and the
    // source both match, so the kind check is the one that refuses it.
    insertProvider(db, 'user');
    const aiRoot = service.appendWhisper({ channelId: 'room', authorId: 'x', recipientId: 'user',
      recipientKind: 'user', senderName: 'X', recipientName: 'user', content: 'psst',
      sourceMessageId: publicSource.id });
    expect(() => service.appendWhisper({ channelId: 'room', authorId: 'user', recipientId: 'x',
      recipientKind: 'member', senderName: 'U', recipientName: 'X', content: 'hey',
      sourceMessageId: publicSource.id, replyToMessageId: aiRoot.id, threadSeq: 2 })).toThrow('Invalid whisper reply');
  });
});
