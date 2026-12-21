import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChannelSummary } from '../../../shared/channel-summary-types';
import {
  CHAT_AUTO_RUN_STOPPED_CODE,
  CHAT_NARRATION_CODE,
  CHAT_ROUND_ADVANCED_CODE,
  CHAT_SEAT_CHANGED_CODE,
  CHAT_TURN_FAILED_NEUTRAL_CODE,
  CHAT_VOTE_RESULT_CODE,
} from '../../../shared/message-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { ChannelRepository } from '../channel-repository';
import { ChannelSummaryRepository } from '../channel-summary-repository';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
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

describe('ChannelSummaryRepository screen viewer filtering (spec 2026-12-10 §3-3)', () => {
  let db: Database.Database;
  let repo: ChannelSummaryRepository;
  let clock = 1_000;

  function provider(id: string, name: string): void {
    db.prepare(`INSERT INTO providers (id, display_name, kind, config_json, created_at, updated_at)
      VALUES (?, ?, 'api', '{}', 1, 1)`).run(id, name);
  }

  function room(
    id: string,
    opts: { whisperVisibility?: 'visible' | 'hidden'; archivedAt?: number | null } = {},
  ): void {
    db.prepare('INSERT INTO channels (id, project_id, name, kind, created_at) VALUES (?, NULL, ?, ?, 10)')
      .run(id, id, 'user');
    db.prepare(`INSERT INTO chat_rooms (channel_id, created_at, archived_at, whisper_visibility)
      VALUES (?, 10, ?, ?)`).run(id, opts.archivedAt ?? null, opts.whisperVisibility ?? 'visible');
    db.prepare(`INSERT INTO chat_room_members (channel_id, provider_id, sort_order, display_name, persona_source,
      role, personality, expertise, legacy_persona, effective_persona)
      VALUES (?, 'ai-a', 0, 'Alice', 'default', '', '', '', '', '')`).run(id);
  }

  function msg(
    channelId: string,
    id: string,
    row: { author: string; kind: 'user' | 'member' | 'system'; role: 'user' | 'assistant' | 'system'; content: string; meta?: unknown },
  ): void {
    clock += 1;
    db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, meta_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, channelId, row.author, row.kind, row.role, row.content,
      row.meta === undefined ? null : JSON.stringify(row.meta), clock,
    );
  }

  function aiWhisper(channelId: string, id: string, sourceId: string): void {
    clock += 1;
    db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at,
        visibility, whisper_recipient_id, whisper_recipient_kind, whisper_sender_name, whisper_recipient_name,
        whisper_source_message_id, whisper_reply_to_message_id, whisper_thread_seq)
      VALUES (?, ?, 'ai-a', 'member', 'assistant', 'secret ai whisper', ?, 'whisper', 'ai-b', 'member', 'Alice', 'Bob', ?, NULL, 1)`)
      .run(id, channelId, clock, sourceId);
  }

  function summaryOf(id: string): ChannelSummary {
    const found = repo.listSummaries().find((item) => item.channelId === id);
    if (!found) throw new Error(`missing summary: ${id}`);
    return found;
  }

  beforeEach(() => {
    clock = 1_000;
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    provider('ai-a', 'Alice');
    provider('ai-b', 'Bob');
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
    const resolver = new ScreenViewerResolver({ options: optionsService, rooms: roomService });
    repo = new ChannelSummaryRepository(db, resolver);
  });

  afterEach(() => db.close());

  it('skips an AI-to-AI whisper as the last row and as unread in a hidden room', () => {
    room('r-hid', { whisperVisibility: 'hidden' });
    msg('r-hid', 'u1', { author: 'user', kind: 'user', role: 'user', content: 'hello' });
    msg('r-hid', 'a1', { author: 'ai-a', kind: 'member', role: 'assistant', content: 'public reply' });
    aiWhisper('r-hid', 'w1', 'u1');

    const summary = summaryOf('r-hid');
    expect(summary.lastMessage).toMatchObject({ id: 'a1', content: 'public reply', visibility: 'public' });
    expect(summary.unreadCount).toBe(1);
  });

  it('shows a neutral failure without chatError keys as the last row of a hidden room', () => {
    room('r-hid', { whisperVisibility: 'hidden' });
    msg('r-hid', 'e1', {
      author: 'ai-a', kind: 'member', role: 'system', content: 'provider_error',
      meta: {
        chatError: 'provider_error',
        chatErrorScope: 'ai_whisper',
        chatErrorCause: 'service-busy',
        chatErrorCauseDetail: 'HTTP 503',
      },
    });

    const summary = summaryOf('r-hid');
    expect(summary.lastMessage).toMatchObject({
      id: 'e1',
      authorId: 'ai-a',
      content: CHAT_TURN_FAILED_NEUTRAL_CODE,
      notice: { chatErrorNeutral: true },
    });
    expect(summary.lastMessage?.notice).not.toHaveProperty('chatError');
    expect(summary.lastMessage?.notice).not.toHaveProperty('chatErrorCause');
  });

  it('keeps observer results for an archived hidden room and for a visible room', () => {
    room('r-vis', { whisperVisibility: 'visible' });
    room('r-arch', { whisperVisibility: 'hidden', archivedAt: null });

    msg('r-vis', 'u-v', { author: 'user', kind: 'user', role: 'user', content: 'hi' });
    aiWhisper('r-vis', 'w-v', 'u-v');

    msg('r-arch', 'u-a', { author: 'user', kind: 'user', role: 'user', content: 'hi' });
    aiWhisper('r-arch', 'w-a', 'u-a');
    db.prepare("UPDATE chat_rooms SET archived_at = 500 WHERE channel_id = 'r-arch'").run();

    expect(summaryOf('r-vis').lastMessage).toMatchObject({ id: 'w-v', visibility: 'whisper', content: null });
    expect(summaryOf('r-vis').unreadCount).toBe(1);
    expect(summaryOf('r-arch').lastMessage).toMatchObject({ id: 'w-a', visibility: 'whisper', content: null });
    expect(summaryOf('r-arch').unreadCount).toBe(1);
  });

  it('never shows round_advanced as the last row', () => {
    room('r-vis', { whisperVisibility: 'visible' });
    msg('r-vis', 'a1', { author: 'ai-a', kind: 'member', role: 'assistant', content: 'real reply' });
    msg('r-vis', 'adv1', {
      author: 'system', kind: 'system', role: 'system', content: CHAT_ROUND_ADVANCED_CODE,
      meta: { chatRoundAdvanced: {} },
    });

    expect(summaryOf('r-vis').lastMessage).toMatchObject({ id: 'a1', content: 'real reply' });
  });

  it('passes the new notice meta keys for seat_changed, narration, auto_run_stopped, neutral failure and spectator vote_result', () => {
    room('r-hid', { whisperVisibility: 'hidden' });

    msg('r-hid', 'm1', {
      author: 'system', kind: 'system', role: 'system', content: CHAT_SEAT_CHANGED_CODE,
      meta: { chatSeatChanged: { seat: 'spectator' } },
    });
    expect(summaryOf('r-hid').lastMessage?.notice).toEqual({ chatSeatChanged: { seat: 'spectator' } });

    msg('r-hid', 'm2', {
      author: 'system', kind: 'system', role: 'system', content: CHAT_NARRATION_CODE,
      meta: { chatNarration: { text: 'The lights go out.' } },
    });
    expect(summaryOf('r-hid').lastMessage?.notice).toEqual({ chatNarration: { text: 'The lights go out.' } });

    msg('r-hid', 'm3', {
      author: 'system', kind: 'system', role: 'system', content: CHAT_AUTO_RUN_STOPPED_CODE,
      meta: { chatAutoRunStopped: { reason: 'limit_reached', roundsDone: 5, limit: 5 } },
    });
    expect(summaryOf('r-hid').lastMessage?.notice).toEqual({
      chatAutoRunStopped: { reason: 'limit_reached', roundsDone: 5, limit: 5 },
    });

    msg('r-hid', 'm4', {
      author: 'system', kind: 'system', role: 'system', content: CHAT_VOTE_RESULT_CODE,
      meta: {
        chatVoteResult: {
          voteId: 'v1', title: 'Decision',
          counts: { agree: 2, oppose: 1, abstain: 0, failed: 0 },
        },
      },
    });
    expect(summaryOf('r-hid').lastMessage?.notice).toEqual({
      chatVoteResult: {
        voteId: 'v1', title: 'Decision',
        counts: { agree: 2, oppose: 1, abstain: 0, failed: 0 },
      },
    });

    msg('r-hid', 'm5', {
      author: 'ai-a', kind: 'member', role: 'system', content: 'timeout',
      meta: { chatError: 'timeout' },
    });
    expect(summaryOf('r-hid').lastMessage?.notice).toEqual({ chatErrorNeutral: true });
  });

  it('uses indexes without a sort pass for both observer and user-player summary queries', () => {
    for (const viewerKind of ['observer', 'user-player'] as const) {
      const sql = ChannelSummaryRepository.summarySql(viewerKind, 2);
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('r1', 'r2') as Array<{ detail: string }>)
        .map((row) => row.detail).join('\n');
      expect(plan, viewerKind).toContain('idx_messages_channel_time');
      expect(plan, viewerKind).toContain('idx_messages_channel_unread');
      expect(plan, viewerKind).not.toMatch(/TEMP B-TREE FOR ORDER BY/);
    }
  });
});
