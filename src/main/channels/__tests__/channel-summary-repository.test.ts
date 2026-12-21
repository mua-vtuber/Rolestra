import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { ChannelRepository } from '../channel-repository';
import { ChannelSummaryRepository } from '../channel-summary-repository';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import type { RoomActivityProbe } from '../room-activity-probe';
import { RoomOptionsService } from '../room-options-service';
import { ScreenViewerResolver } from '../screen-viewer';
import { CHANNEL_PREVIEW_MAX_CHARS } from '../../../shared/channel-summary-types';
import type { ChannelSummary } from '../../../shared/channel-summary-types';

const IDLE_PROBE: RoomActivityProbe = {
  isRoundActive: () => false,
  hasUserWhisperReplyRunning: () => false,
  autoRunState: () => 'idle',
  hasRunningVote: () => false,
  hasPendingUserBallot: () => false,
};

function makeSummaryRepo(database: Database.Database): ChannelSummaryRepository {
  const channelRepo = new ChannelRepository(database);
  const roomRepo = new ChatRoomRepository(database, channelRepo);
  const roomService = new ChatRoomService(roomRepo, channelRepo, { get: () => undefined }, {
    getProfile: () => { throw new Error('unused'); },
  });
  const optionsService = new RoomOptionsService({
    repo: roomRepo,
    probe: IDLE_PROBE,
    guards: { assertNoGameOwner: () => undefined },
  });
  return new ChannelSummaryRepository(database, new ScreenViewerResolver({ options: optionsService, rooms: roomService }));
}

let db: Database.Database;
let clock = 1_000;

function provider(id: string, name: string): void {
  db.prepare(`INSERT INTO providers (id, display_name, kind, config_json, created_at, updated_at)
    VALUES (?, ?, 'api', '{}', 1, 1)`).run(id, name);
}

function channel(id: string, kind: string, name = id, projectId: string | null = null, createdAt = 10): void {
  db.prepare('INSERT INTO channels (id, project_id, name, kind, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, projectId, name, kind, createdAt);
}

function room(id: string, name: string, members: Array<[string, string]>, archivedAt: number | null = null): void {
  channel(id, 'user', name);
  db.prepare('INSERT INTO chat_rooms (channel_id, created_at, archived_at) VALUES (?, 10, ?)').run(id, archivedAt);
  members.forEach(([providerId, displayName], index) => {
    db.prepare(`INSERT INTO chat_room_members (channel_id, provider_id, sort_order, display_name, persona_source,
      role, personality, expertise, legacy_persona, effective_persona)
      VALUES (?, ?, ?, ?, 'default', '', '', '', '', '')`).run(id, providerId, index, displayName);
  });
}

/** A leftover DM row as an old install had it (migration 045 deletes these). */
function leftoverDm(id: string, providerId: string): void {
  channel(id, 'dm', `dm:${providerId}`);
  db.prepare('INSERT INTO channel_members (channel_id, project_id, provider_id) VALUES (?, NULL, ?)').run(id, providerId);
}

interface Row {
  id: string; author: string; kind: 'user' | 'member' | 'system'; role: 'user' | 'assistant' | 'system';
  content: string; meta?: unknown; at?: number;
}

function message(channelId: string, row: Row): void {
  clock += 1;
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, meta_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(row.id, channelId, row.author, row.kind, row.role, row.content,
    row.meta === undefined ? null : JSON.stringify(row.meta), row.at ?? clock);
}

function whisper(channelId: string, id: string, author: string, recipient: string, source: string): void {
  clock += 1;
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at,
      visibility, whisper_recipient_id, whisper_recipient_kind, whisper_sender_name, whisper_recipient_name,
      whisper_source_message_id, whisper_reply_to_message_id, whisper_thread_seq)
    VALUES (?, ?, ?, 'member', 'assistant', 'secret whisper text', ?, 'whisper', ?, 'member', ?, ?, ?, NULL, 1)`)
    .run(id, channelId, author, clock, recipient, author.toUpperCase(), recipient.toUpperCase(), source);
}

function byId(list: ChannelSummary[], id: string): ChannelSummary {
  const found = list.find((item) => item.channelId === id);
  if (!found) throw new Error(`summary missing: ${id}`);
  return found;
}

beforeEach(() => {
  clock = 1_000;
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations);
  provider('ai-a', 'Alice');
  provider('ai-b', 'Bob');
  room('lobby', 'Lobby', [['ai-a', 'Alice'], ['ai-b', 'Bob']]);
});

afterEach(() => db.close());

describe('ChannelSummaryRepository.listSummaries — which channels', () => {
  it('lists every chat room (archived flagged), and leaves a system_general row and a leftover DM row out', () => {
    // Only the rooms below: drop the shared lobby room from beforeEach.
    for (const table of ['chat_room_members', 'chat_rooms']) {
      db.prepare(`DELETE FROM ${table} WHERE channel_id = 'lobby'`).run();
    }
    db.prepare("DELETE FROM channels WHERE id = 'lobby'").run();
    channel('general', 'system_general', 'general');
    room('room-1', 'Night talk', [['ai-b', 'Bob in room'], ['ai-a', 'Alice in room']]);
    room('room-old', 'Old room', [['ai-a', 'Alice']], 500);
    leftoverDm('dm-a', 'ai-a');
    db.prepare("INSERT INTO projects (id, slug, name, kind, permission_mode, created_at) VALUES ('p', 'p', 'P', 'new', 'auto', 1)").run();
    channel('legacy-project', 'user', 'legacy', 'p');
    channel('stray-user-channel', 'user', 'not a room');

    const repo = makeSummaryRepo(db);
    const list = repo.listSummaries();

    expect(repo.listSummaries().map((s) => s.kind).sort()).toEqual(['room', 'room']);
    expect(list.map((item) => item.channelId).sort()).toEqual(['room-1', 'room-old']);
    expect(byId(list, 'room-1')).toMatchObject({
      kind: 'room', name: 'Night talk', archivedAt: null,
      participants: [{ providerId: 'ai-b', displayName: 'Bob in room' }, { providerId: 'ai-a', displayName: 'Alice in room' }],
    });
    expect(byId(list, 'room-old').archivedAt).toBe(500);
  });
});

describe('ChannelSummaryRepository.listSummaries — last message and activity', () => {
  it('uses the newest row, breaking same-millisecond ties by insertion order', () => {
    message('lobby', { id: 'u1', author: 'user', kind: 'user', role: 'user', content: 'first', at: 50 });
    message('lobby', { id: 'a1', author: 'ai-a', kind: 'member', role: 'assistant', content: 'second', at: 50 });
    const summary = byId(makeSummaryRepo(db).listSummaries(), 'lobby');
    expect(summary.lastMessage).toMatchObject({ id: 'a1', authorId: 'ai-a', content: 'second', visibility: 'public' });
    expect(summary.lastActivityAt).toBe(50);
  });

  it('falls back to the channel creation time for an empty channel', () => {
    const summary = byId(makeSummaryRepo(db).listSummaries(), 'lobby');
    expect(summary.lastMessage).toBeNull();
    expect(summary.lastActivityAt).toBe(10);
  });

  it('shows a whisper as its route only — never its text', () => {
    room('room-1', 'Room', [['ai-a', 'Alice'], ['ai-b', 'Bob']]);
    message('room-1', { id: 'src', author: 'user', kind: 'user', role: 'user', content: 'hi' });
    whisper('room-1', 'w1', 'ai-a', 'ai-b', 'src');
    const last = byId(makeSummaryRepo(db).listSummaries(), 'room-1').lastMessage;
    expect(last).toMatchObject({
      id: 'w1', visibility: 'whisper', content: null,
      whisper: { senderName: 'AI-A', recipientName: 'AI-B', recipientKind: 'member', threadSeq: 1, isReply: false },
    });
    expect(JSON.stringify(last)).not.toContain('secret whisper text');
  });

  it('carries the recipient kind of a whisper last message', () => {
    room('room-1', 'Room', [['ai-a', 'Alice']]);
    clock += 1;
    db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at,
        visibility, whisper_recipient_id, whisper_recipient_kind, whisper_sender_name, whisper_recipient_name,
        whisper_source_message_id, whisper_reply_to_message_id, whisper_thread_seq)
      VALUES ('uw1', 'room-1', 'user', 'user', 'user', 'psst', ?, 'whisper', 'ai-a', 'member', 'user', 'AI-A', 'uw1', NULL, 1)`)
      .run(clock);
    const last = byId(makeSummaryRepo(db).listSummaries(), 'room-1').lastMessage;
    expect(last).toMatchObject({ authorKind: 'user', whisper: { recipientKind: 'member' } });
  });

  it('keeps notice and pass rows as codes', () => {
    message('lobby', { id: 'n1', author: 'ai-a', kind: 'member', role: 'system', content: 'turn_passed',
      meta: { chatSilence: { code: 'turn_passed', speakerName: 'Alice' }, opinion: { ignored: true } } });
    let last = byId(makeSummaryRepo(db).listSummaries(), 'lobby').lastMessage;
    expect(last).toMatchObject({ content: 'turn_passed', notice: { chatSilence: { code: 'turn_passed', speakerName: 'Alice' } } });
    expect(last?.notice).not.toHaveProperty('opinion');

    message('lobby', { id: 'p1', author: 'user', kind: 'user', role: 'user', content: 'user_pass', meta: { chatPass: 'user_pass' } });
    last = byId(makeSummaryRepo(db).listSummaries(), 'lobby').lastMessage;
    expect(last).toMatchObject({ id: 'p1', notice: { chatPass: 'user_pass' } });
  });

  it('cuts the preview text in SQL', () => {
    message('lobby', { id: 'long', author: 'ai-a', kind: 'member', role: 'assistant', content: '가'.repeat(500) });
    const last = byId(makeSummaryRepo(db).listSummaries(), 'lobby').lastMessage;
    expect(last?.content).toBe('가'.repeat(CHANNEL_PREVIEW_MAX_CHARS));
    expect(last?.notice).toBeNull();
  });

  it('preserves the exhausted AI name in the initial chat list summary', () => {
    message('lobby', { id: 'quota', author: 'ai-a', kind: 'member', role: 'system', content: 'usage_limit',
      meta: { chatError: 'usage_limit', chatErrorSpeakerName: 'Alice', unrelated: 'not for previews' } });
    const last = byId(makeSummaryRepo(db).listSummaries(), 'lobby').lastMessage;
    expect(last?.notice).toEqual({ chatError: 'usage_limit', chatErrorSpeakerName: 'Alice' });
  });

  it('carries the failure cause code and marker into the preview (spec 2026-10-08 F3)', () => {
    message('lobby', { id: 'busy', author: 'ai-a', kind: 'member', role: 'system', content: 'provider_error',
      meta: { chatError: 'provider_error', chatErrorCause: 'service-busy', chatErrorCauseDetail: 'HTTP 503' } });
    const last = byId(makeSummaryRepo(db).listSummaries(), 'lobby').lastMessage;
    expect(last?.notice).toEqual({
      chatError: 'provider_error', chatErrorCause: 'service-busy', chatErrorCauseDetail: 'HTTP 503',
    });
  });
});

describe('ChannelSummaryRepository — unread count and read marker', () => {
  function seedRoom(): void {
    room('room-1', 'Room', [['ai-a', 'Alice'], ['ai-b', 'Bob']]);
    message('room-1', { id: 'u1', author: 'user', kind: 'user', role: 'user', content: 'hello' });
    message('room-1', { id: 'a1', author: 'ai-a', kind: 'member', role: 'assistant', content: 'public reply' });
    whisper('room-1', 'w1', 'ai-b', 'ai-a', 'u1');
    message('room-1', { id: 'n1', author: 'ai-a', kind: 'member', role: 'system', content: 'turn_passed',
      meta: { chatSilence: { code: 'turn_passed', speakerName: 'Alice' } } });
    message('room-1', { id: 'e1', author: 'system', kind: 'system', role: 'system', content: 'timeout', meta: { chatError: 'timeout' } });
    message('room-1', { id: 'p1', author: 'user', kind: 'user', role: 'user', content: 'user_pass', meta: { chatPass: 'user_pass' } });
  }

  it('counts AI public messages and whispers only — not notices, the user or pass rows', () => {
    seedRoom();
    expect(byId(makeSummaryRepo(db).listSummaries(), 'room-1').unreadCount).toBe(2);
  });

  it('does not count an invite notice as unread and carries it as a notice (spec 2026-10-20 7-9)', () => {
    seedRoom();
    const repo = makeSummaryRepo(db);
    const unreadBefore = byId(repo.listSummaries(), 'room-1').unreadCount;
    message('room-1', { id: 'inv', author: 'system', kind: 'system', role: 'system', content: 'member_invited',
      meta: { chatMemberInvited: { providerId: 'p9', displayName: 'Nine' } } });
    const summary = byId(repo.listSummaries(), 'room-1');
    expect(summary.unreadCount).toBe(unreadBefore);
    expect(summary.lastMessage).toMatchObject({ id: 'inv', content: 'member_invited' });
    expect(summary.lastMessage?.notice).toEqual({ chatMemberInvited: { providerId: 'p9', displayName: 'Nine' } });
  });

  it('marks read up to a message, and only messages after it count again', () => {
    seedRoom();
    const repo = makeSummaryRepo(db);
    repo.markRead('room-1', 'p1');
    expect(byId(repo.listSummaries(), 'room-1').unreadCount).toBe(0);
    message('room-1', { id: 'a2', author: 'ai-b', kind: 'member', role: 'assistant', content: 'new' });
    expect(byId(repo.listSummaries(), 'room-1').unreadCount).toBe(1);
  });

  it('never moves the marker back when an older message is marked', () => {
    seedRoom();
    const repo = makeSummaryRepo(db);
    repo.markRead('room-1', 'p1');
    repo.markRead('room-1', 'a1');
    expect(byId(repo.listSummaries(), 'room-1').unreadCount).toBe(0);
  });

  it('marking an earlier message leaves later AI messages unread', () => {
    seedRoom();
    const repo = makeSummaryRepo(db);
    repo.markRead('room-1', 'a1');
    expect(byId(repo.listSummaries(), 'room-1').unreadCount).toBe(1);
  });

  it('keeps the marker across a restart (new repository on the same database)', () => {
    seedRoom();
    makeSummaryRepo(db).markRead('room-1', 'p1');
    expect(byId(makeSummaryRepo(db).listSummaries(), 'room-1').unreadCount).toBe(0);
  });

  it('refuses a message that is unknown or belongs to another channel', () => {
    seedRoom();
    message('lobby', { id: 'g1', author: 'ai-a', kind: 'member', role: 'assistant', content: 'other' });
    const repo = makeSummaryRepo(db);
    expect(() => repo.markRead('room-1', 'g1')).toThrow('Message g1 not found in channel room-1');
    expect(() => repo.markRead('room-1', 'missing')).toThrow('Message missing not found in channel room-1');
  });
});

describe('ChannelSummaryRepository — query cost', () => {
  /** Statement methods that run SQL against the database. */
  const EXECUTING = new Set(['all', 'get', 'run', 'iterate']);

  /**
   * Counts SQL executions, not prepares (QA Medium-3): a statement prepared
   * once and run per channel would pass a prepare count. The repository is
   * built inside `run`, so statements it prepares up front are counted too.
   */
  function countExecutions(run: () => void): number {
    const original = db.prepare.bind(db);
    let count = 0;
    db.prepare = ((sql: string) => {
      const statement = original(sql);
      return new Proxy(statement, {
        get(target, property) {
          const value: unknown = Reflect.get(target, property);
          if (typeof value !== 'function') return value;
          const method = value as (...args: unknown[]) => unknown;
          if (!EXECUTING.has(String(property))) return method.bind(target);
          return (...args: unknown[]) => {
            count += 1;
            return method.apply(target, args);
          };
        },
      });
    }) as typeof db.prepare;
    try { run(); } finally { db.prepare = original; }
    return count;
  }

  it('runs the same number of SQL statements for 1 and for 30 channels', () => {
    const few = countExecutions(() => makeSummaryRepo(db).listSummaries());
    for (let index = 0; index < 30; index += 1) {
      room(`room-${index}`, `Room ${index}`, [['ai-a', 'Alice'], ['ai-b', 'Bob']]);
      message(`room-${index}`, { id: `m-${index}`, author: 'ai-a', kind: 'member', role: 'assistant', content: 'x' });
    }
    const many = countExecutions(() => makeSummaryRepo(db).listSummaries());
    expect(few).toBeLessThanOrEqual(6);
    expect(many).toBe(few);
  });

  it('reads the last message and the unread rows through indexes, without a sort pass', () => {
    for (const viewerKind of ['observer', 'user-player'] as const) {
      const sql = ChannelSummaryRepository.summarySql(viewerKind, 1);
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('lobby') as Array<{ detail: string }>)
        .map((row) => row.detail).join('\n');
      expect(plan, viewerKind).toContain('idx_messages_channel_time');
      expect(plan, viewerKind).toContain('idx_messages_channel_unread');
      expect(plan, viewerKind).not.toMatch(/TEMP B-TREE FOR ORDER BY/);
    }
  });
});
