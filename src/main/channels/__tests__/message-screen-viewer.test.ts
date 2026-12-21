import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHAT_ROUND_ADVANCED_CODE,
  CHAT_TURN_FAILED_NEUTRAL_CODE,
  USER_AUTHOR_LITERAL,
} from '../../../shared/message-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import {
  handleMessageListByChannel,
  handleMessageSearch,
  setMessageServiceAccessor,
  setScreenViewerResolverAccessor,
} from '../../ipc/handlers/message-handler';
import { ChannelRepository } from '../channel-repository';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';
import type { RoomActivityProbe } from '../room-activity-probe';
import { RoomOptionsService } from '../room-options-service';
import { ScreenViewerResolver } from '../screen-viewer';

const IDLE_PROBE: RoomActivityProbe = {
  isRoundActive: () => false,
  hasUserWhisperReplyRunning: () => false,
  autoRunState: () => 'idle',
  hasRunningVote: () => false,
  hasPendingUserBallot: () => false,
};

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      out.push(...walkTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('message list, search and integrity lookup with screen viewer (spec 2026-12-10 §3-3)', () => {
  let db: Database.Database;
  let messageService: MessageService;
  let resolver: ScreenViewerResolver;
  let clock = 1_000;

  function seedRoom(id: string, opts: { whisperVisibility?: 'visible' | 'hidden'; archivedAt?: number | null } = {}): void {
    insertChannel(db, id, null, 'user');
    db.prepare(`INSERT INTO chat_rooms (channel_id, created_at, archived_at, whisper_visibility)
      VALUES (?, 10, ?, ?)`).run(id, opts.archivedAt ?? null, opts.whisperVisibility ?? 'visible');
  }

  function insertPublic(channelId: string, id: string, content: string): string {
    clock += 1;
    db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at)
      VALUES (?, ?, 'user', 'user', 'user', ?, ?)`).run(id, channelId, content, clock);
    return id;
  }

  function insertAiWhisper(channelId: string, id: string, content: string, sourceId: string): void {
    clock += 1;
    db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at,
        visibility, whisper_recipient_id, whisper_recipient_kind, whisper_sender_name, whisper_recipient_name,
        whisper_source_message_id, whisper_reply_to_message_id, whisper_thread_seq)
      VALUES (?, ?, 'alice', 'member', 'assistant', ?, ?, 'whisper', 'bob', 'member', 'Alice', 'Bob', ?, NULL, 1)`)
      .run(id, channelId, content, clock, sourceId);
  }

  function insertSystemRow(
    channelId: string,
    id: string,
    content: string,
    meta: Record<string, unknown> | null,
    authorId = 'system',
    authorKind: 'system' | 'member' = 'system',
  ): void {
    clock += 1;
    db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, meta_json, created_at)
      VALUES (?, ?, ?, ?, 'system', ?, ?, ?)`)
      .run(id, channelId, authorId, authorKind, content, meta ? JSON.stringify(meta) : null, clock);
  }

  beforeEach(() => {
    clock = 1_000;
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    insertProvider(db, 'alice');
    insertProvider(db, 'bob');
    const channelRepo = new ChannelRepository(db);
    const roomRepo = new ChatRoomRepository(db, channelRepo);
    const roomService = new ChatRoomService(roomRepo, channelRepo, { get: () => undefined }, {
      getProfile: () => { throw new Error('unused'); },
    });
    const optionsService = new RoomOptionsService({
      repo: roomRepo,
      probe: IDLE_PROBE,
      guards: { assertNoGameOwner: () => undefined },
    });
    resolver = new ScreenViewerResolver({ options: optionsService, rooms: roomService });
    messageService = new MessageService(new MessageRepository(db));
    setMessageServiceAccessor(() => messageService);
    setScreenViewerResolverAccessor(() => resolver);
  });

  afterEach(() => db.close());

  it('returns 50 public rows when 60 AI-to-AI whispers are newer', () => {
    seedRoom('hidden-room', { whisperVisibility: 'hidden' });
    const sources: string[] = [];
    for (let i = 0; i < 70; i += 1) {
      sources.push(insertPublic('hidden-room', `pub-${i}`, `public msg ${i}`));
    }
    for (let i = 0; i < 60; i += 1) {
      insertAiWhisper('hidden-room', `w-${i}`, `secret ${i}`, sources[i]!);
    }

    const { messages } = handleMessageListByChannel({ channelId: 'hidden-room', limit: 50 });
    expect(messages).toHaveLength(50);
    expect(messages.every((m) => m.visibility === 'public' && m.id.startsWith('pub-'))).toBe(true);
    expect(messages[0]?.id).toBe('pub-69');
    expect(messages[49]?.id).toBe('pub-20');
  });

  it('neutralises ai_whisper and scope-less failure rows in user-player list output', () => {
    seedRoom('hidden-room', { whisperVisibility: 'hidden' });
    insertSystemRow('hidden-room', 'err-ai', 'timeout',
      { chatError: 'timeout', chatErrorScope: 'ai_whisper' }, 'alice', 'member');
    insertSystemRow('hidden-room', 'err-pub', 'timeout',
      { chatError: 'timeout', chatErrorScope: 'public_turn' }, 'alice', 'member');

    const { messages } = handleMessageListByChannel({ channelId: 'hidden-room', limit: 10 });
    const byId = new Map(messages.map((m) => [m.id, m]));
    expect(byId.get('err-ai')?.content).toBe(CHAT_TURN_FAILED_NEUTRAL_CODE);
    expect(byId.get('err-ai')?.meta).toEqual({ chatErrorNeutral: true });
    expect(byId.get('err-pub')?.content).toBe('timeout');
    expect(byId.get('err-pub')?.meta).toEqual({ chatError: 'timeout', chatErrorScope: 'public_turn' });
  });

  it('does not let round_advanced rows take list slots', () => {
    seedRoom('vis-room', { whisperVisibility: 'visible' });
    for (let i = 0; i < 50; i += 1) {
      insertPublic('vis-room', `pub-${i}`, `public ${i}`);
    }
    for (let i = 0; i < 10; i += 1) {
      insertSystemRow('vis-room', `adv-${i}`, CHAT_ROUND_ADVANCED_CODE, { chatRoundAdvanced: {} });
    }

    const { messages } = handleMessageListByChannel({ channelId: 'vis-room', limit: 50 });
    expect(messages).toHaveLength(50);
    expect(messages.every((m) => m.id.startsWith('pub-'))).toBe(true);
  });

  it('paginates upward with the same viewer', () => {
    seedRoom('hidden-room', { whisperVisibility: 'hidden' });
    const sources: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      sources.push(insertPublic('hidden-room', `pub-${i}`, `public ${i}`));
    }
    insertAiWhisper('hidden-room', 'w-1', 'secret', sources[9]!);

    const firstPage = handleMessageListByChannel({ channelId: 'hidden-room', limit: 4 }).messages;
    expect(firstPage.map((m) => m.id)).toEqual(['pub-9', 'pub-8', 'pub-7', 'pub-6']);

    const secondPage = handleMessageListByChannel({
      channelId: 'hidden-room',
      limit: 4,
      beforeMessageId: firstPage.at(-1)!.id,
    }).messages;
    expect(secondPage.map((m) => m.id)).toEqual(['pub-5', 'pub-4', 'pub-3', 'pub-2']);
  });

  it('mixes observer, user-player and archived-hidden rooms in one chats search', () => {
    seedRoom('room-vis', { whisperVisibility: 'visible' });
    seedRoom('room-hid', { whisperVisibility: 'hidden' });
    seedRoom('room-arch-hid', { whisperVisibility: 'hidden', archivedAt: null });

    const sVis = insertPublic('room-vis', 'vis-pub', 'plain');
    const sHid = insertPublic('room-hid', 'hid-pub', 'starlight public');
    const sArch = insertPublic('room-arch-hid', 'arch-pub', 'plain');

    insertAiWhisper('room-vis', 'vis-w', 'starlight secret visible', sVis);
    insertAiWhisper('room-hid', 'hid-w', 'starlight secret hidden', sHid);
    insertAiWhisper('room-arch-hid', 'arch-w', 'starlight secret archived', sArch);
    db.prepare("UPDATE chat_rooms SET archived_at = 500 WHERE channel_id = 'room-arch-hid'").run();

    const { hits } = handleMessageSearch({ query: 'starlight', scope: { kind: 'chats' }, limit: 20 });
    const ids = hits.map((h) => h.id).sort();
    expect(ids).toEqual(['arch-w', 'hid-pub', 'vis-w']);
  });

  it('drops ai_whisper failures from a user-player search before the limit', () => {
    seedRoom('hidden-room', { whisperVisibility: 'hidden' });
    insertSystemRow('hidden-room', 'err-pub', 'timeout',
      { chatError: 'timeout', chatErrorScope: 'public_turn' }, 'alice', 'member');
    for (let i = 0; i < 5; i += 1) {
      insertSystemRow('hidden-room', `err-ai-${i}`, 'timeout',
        { chatError: 'timeout', chatErrorScope: 'ai_whisper' }, 'alice', 'member');
    }
    insertSystemRow('hidden-room', 'err-noscope', 'timeout',
      { chatError: 'timeout' }, 'alice', 'member');

    const { hits } = handleMessageSearch({
      query: 'timeout',
      scope: { kind: 'channel', channelId: 'hidden-room' },
      limit: 1,
    });
    expect(hits.map((h) => h.id)).toEqual(['err-pub']);
  });

  it('get by id still finds a round_advanced source row (D-1)', () => {
    seedRoom('vis-room', { whisperVisibility: 'visible' });
    insertSystemRow('vis-room', 'adv-1', CHAT_ROUND_ADVANCED_CODE, { chatRoundAdvanced: {} });
    const found = messageService.get('adv-1');
    expect(found).not.toBeNull();
    expect(found?.id).toBe('adv-1');
    expect(found?.content).toBe(CHAT_ROUND_ADVANCED_CODE);
    expect(found?.authorId).toBe('system');
    // Still absent from screen list:
    expect(handleMessageListByChannel({ channelId: 'vis-room', limit: 10 }).messages).toEqual([]);
    void USER_AUTHOR_LITERAL;
  });

  it('only INTERNAL_INTEGRITY_VIEWER and screen-viewer construct an observer viewer in main', () => {
    const mainDir = join(__dirname, '..', '..');
    const hits: string[] = [];
    for (const file of walkTsFiles(mainDir)) {
      const text = readFileSync(file, 'utf8');
      for (const [idx, line] of text.split('\n').entries()) {
        if (/OBSERVER_VIEWER|kind:\s*'observer'/.test(line)) {
          const rel = relative(mainDir, file).replace(/\\/g, '/');
          hits.push(`${rel}:${idx + 1}:${line.trim()}`);
        }
      }
    }
    expect(hits.every((h) =>
      h.startsWith('channels/message-service.ts:') || h.startsWith('channels/screen-viewer.ts:'),
    )).toBe(true);
    expect(hits.filter((h) => h.startsWith('channels/message-service.ts:'))).toHaveLength(1);
    expect(hits.some((h) => h.includes('INTERNAL_INTEGRITY_VIEWER'))).toBe(true);
  });
});
