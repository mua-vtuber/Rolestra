import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHAT_AUTO_RUN_STOPPED_CODE,
  CHAT_MEMBER_INVITED_CODE,
  CHAT_NARRATION_CODE,
  CHAT_ROUND_ADVANCED_CODE,
  CHAT_ROUND_SILENCE_CODE,
  CHAT_SEAT_CHANGED_CODE,
  CHAT_TURN_FAILED_NEUTRAL_CODE,
  CHAT_VOTE_RESULT_CODE,
  USER_AUTHOR_LITERAL,
  type MessageMeta,
  type MessageViewer,
} from '../../../shared/message-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import {
  isRowVisibleTo,
  messageVisibilitySql,
  projectRowForViewer,
  SCREEN_HIDDEN_SYSTEM_CODES,
  USER_PLAYER_SYSTEM_CODES,
  userPlayerSearchExclusionSql,
  type VisibilityRow,
} from '../message-visibility';

const OBSERVER: MessageViewer = { kind: 'observer' };
const USER_PLAYER: MessageViewer = { kind: 'user-player' };
const PROVIDER: MessageViewer = { kind: 'provider', providerId: 'alice' };
const MEMBER_PUBLIC: MessageViewer = { kind: 'member-public', providerId: 'alice' };
const PUBLIC: MessageViewer = { kind: 'public' };

interface FixtureRow {
  id: string;
  authorId: string;
  authorKind: 'user' | 'member' | 'system';
  role: 'user' | 'assistant' | 'system';
  visibility: 'public' | 'whisper';
  whisperRecipientId: string | null;
  whisperRecipientKind: 'member' | 'user' | null;
  whisperSourceId: string | null;
  whisperReplyToId: string | null;
  whisperThreadSeq: number | null;
  content: string;
  meta: MessageMeta | null;
}

function toVisibilityRow(row: FixtureRow): VisibilityRow {
  return {
    role: row.role,
    authorKind: row.authorKind,
    authorId: row.authorId,
    visibility: row.visibility,
    whisperRecipientKind: row.whisperRecipientKind,
    content: row.content,
    meta: row.meta,
  };
}

describe('user-player screen viewer (spec 2026-12-10 §3-1)', () => {
  let db: Database.Database;
  let fixture: FixtureRow[];

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    for (const id of ['alice', 'bob', 'user']) insertProvider(db, id);
    insertChannel(db, 'room', null, 'user');
    db.prepare("INSERT INTO chat_rooms (channel_id, created_at, archived_at) VALUES ('room', 1, NULL)").run();

    const insert = db.prepare(`
      INSERT INTO messages (
        id, channel_id, meeting_id, author_id, author_kind, role, content, meta_json, created_at,
        visibility, whisper_recipient_id, whisper_recipient_kind,
        whisper_sender_name, whisper_recipient_name,
        whisper_source_message_id, whisper_reply_to_message_id, whisper_thread_seq
      ) VALUES (?, 'room', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const makePublic = (
      id: string,
      authorId: string,
      authorKind: 'user' | 'member' | 'system',
      role: 'user' | 'assistant' | 'system',
      content: string,
      meta: MessageMeta | null = null,
    ): FixtureRow => ({
      id, authorId, authorKind, role, visibility: 'public',
      whisperRecipientId: null, whisperRecipientKind: null,
      whisperSourceId: null, whisperReplyToId: null, whisperThreadSeq: null,
      content, meta,
    });

    fixture = [
      makePublic('pub-user', USER_AUTHOR_LITERAL, 'user', 'user', 'hello world'),
      makePublic('pub-ai', 'alice', 'member', 'assistant', 'hi from alice'),
      {
        id: 'w-user-to-ai', authorId: USER_AUTHOR_LITERAL, authorKind: 'user', role: 'user',
        visibility: 'whisper', whisperRecipientId: 'alice', whisperRecipientKind: 'member',
        whisperSourceId: 'w-user-to-ai', whisperReplyToId: null, whisperThreadSeq: 1,
        content: 'user secret', meta: null,
      },
      {
        id: 'w-ai-to-user', authorId: 'alice', authorKind: 'member', role: 'assistant',
        visibility: 'whisper', whisperRecipientId: USER_AUTHOR_LITERAL, whisperRecipientKind: 'user',
        whisperSourceId: 'pub-user', whisperReplyToId: null, whisperThreadSeq: 1,
        content: 'ai whisper to user', meta: null,
      },
      {
        id: 'w-ai-to-ai', authorId: 'alice', authorKind: 'member', role: 'assistant',
        visibility: 'whisper', whisperRecipientId: 'bob', whisperRecipientKind: 'member',
        whisperSourceId: 'pub-user', whisperReplyToId: null, whisperThreadSeq: 1,
        content: 'secret between ais', meta: null,
      },
      {
        // An AI registered with provider id 'user' whispering to another AI must stay hidden.
        id: 'w-ai-named-user', authorId: 'user', authorKind: 'member', role: 'assistant',
        visibility: 'whisper', whisperRecipientId: 'bob', whisperRecipientKind: 'member',
        whisperSourceId: 'pub-user', whisperReplyToId: null, whisperThreadSeq: 1,
        content: 'secret from ai named user', meta: null,
      },
      makePublic('sys-invited', 'system', 'system', 'system', CHAT_MEMBER_INVITED_CODE,
        { chatMemberInvited: { providerId: 'bob', displayName: 'Bob' } }),
      makePublic('sys-seat', 'system', 'system', 'system', CHAT_SEAT_CHANGED_CODE,
        { chatSeatChanged: { seat: 'spectator' } }),
      makePublic('sys-narration', 'system', 'system', 'system', CHAT_NARRATION_CODE,
        { chatNarration: { text: 'Night falls.' } }),
      makePublic('sys-round-silent', 'system', 'system', 'system', CHAT_ROUND_SILENCE_CODE,
        { chatSilence: { code: CHAT_ROUND_SILENCE_CODE } }),
      makePublic('sys-auto-stop', 'system', 'system', 'system', CHAT_AUTO_RUN_STOPPED_CODE,
        { chatAutoRunStopped: { reason: 'limit_reached', roundsDone: 5, limit: 5 } }),
      makePublic('sys-user-whisper-passed', 'alice', 'member', 'system', 'user_whisper_passed',
        { chatSilence: { code: 'user_whisper_passed', speakerName: 'Alice' } }),
      makePublic('sys-turn-passed', 'alice', 'member', 'system', 'turn_passed',
        { chatSilence: { code: 'turn_passed', speakerName: 'Alice' } }),
      makePublic('sys-reply-passed', 'bob', 'member', 'system', 'reply_passed',
        { chatSilence: { code: 'reply_passed', speakerName: 'Bob' } }),
      makePublic('sys-round-advanced', 'system', 'system', 'system', CHAT_ROUND_ADVANCED_CODE,
        { chatRoundAdvanced: {} }),
      makePublic('sys-vote-result', 'system', 'system', 'system', CHAT_VOTE_RESULT_CODE, {
        chatVoteResult: {
          voteId: 'v1', title: 'Topic',
          counts: { agree: 1, oppose: 0, abstain: 0, failed: 0 },
        },
      }),
      makePublic('sys-narration-no-meta', 'system', 'system', 'system', CHAT_NARRATION_CODE, null),
      makePublic('err-public', 'alice', 'member', 'system', 'timeout',
        { chatError: 'timeout', chatErrorScope: 'public_turn' }),
      makePublic('err-user-whisper', 'alice', 'member', 'system', 'timeout',
        { chatError: 'timeout', chatErrorScope: 'user_whisper' }),
      makePublic('err-ai-whisper', 'bob', 'member', 'system', 'provider_error', {
        chatError: 'provider_error',
        chatErrorScope: 'ai_whisper',
        chatErrorCause: 'service-busy',
        chatErrorCauseDetail: 'HTTP 503',
      }),
      makePublic('err-no-scope', 'bob', 'member', 'system', 'invalid_response',
        { chatError: 'invalid_response' }),
    ];

    fixture.forEach((row, index) => {
      insert.run(
        row.id, row.authorId, row.authorKind, row.role, row.content,
        row.meta ? JSON.stringify(row.meta) : null,
        index + 1,
        row.visibility, row.whisperRecipientId, row.whisperRecipientKind,
        row.visibility === 'whisper' ? 'Sender' : null,
        row.visibility === 'whisper' ? 'Recipient' : null,
        row.whisperSourceId, row.whisperReplyToId, row.whisperThreadSeq,
      );
    });
  });

  afterEach(() => db.close());

  function sqlVisibleIds(viewer: MessageViewer): string[] {
    const policy = messageVisibilitySql('messages', viewer);
    const rows = db.prepare(`SELECT id FROM messages WHERE ${policy.predicate} ORDER BY rowid ASC`)
      .all(...policy.params) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  it('exports the expected screen-hidden and user-player system code lists', () => {
    expect(SCREEN_HIDDEN_SYSTEM_CODES).toEqual([CHAT_ROUND_ADVANCED_CODE]);
    expect(USER_PLAYER_SYSTEM_CODES).toEqual([
      'member_invited', 'seat_changed', 'narration', 'round_all_silent',
      'auto_run_stopped', 'user_whisper_passed', 'vote_result',
    ]);
  });

  it('user-player sees public rows, own whispers and allowed system rows only', () => {
    expect(sqlVisibleIds(USER_PLAYER)).toEqual([
      'pub-user',
      'pub-ai',
      'w-user-to-ai',
      'w-ai-to-user',
      'sys-invited',
      'sys-seat',
      'sys-narration',
      'sys-round-silent',
      'sys-auto-stop',
      'sys-user-whisper-passed',
      'sys-vote-result',
      'err-public',
      'err-user-whisper',
      'err-ai-whisper',
      'err-no-scope',
    ]);
  });

  it('excludes an AI-to-AI whisper from an AI whose id is user', () => {
    expect(sqlVisibleIds(USER_PLAYER)).not.toContain('w-ai-named-user');
    const row = fixture.find((item) => item.id === 'w-ai-named-user')!;
    expect(isRowVisibleTo(USER_PLAYER, toVisibilityRow(row))).toBe(false);
  });

  it('observer sees every row except round_advanced', () => {
    const expected = fixture.filter((row) => row.id !== 'sys-round-advanced').map((row) => row.id);
    expect(sqlVisibleIds(OBSERVER)).toEqual(expected);
  });

  it('user-player SQL and isRowVisibleTo agree on every row of the fixture', () => {
    for (const viewer of [OBSERVER, USER_PLAYER] as const) {
      const fromSql = new Set(sqlVisibleIds(viewer));
      for (const row of fixture) {
        expect(
          isRowVisibleTo(viewer, toVisibilityRow(row)),
          `viewer=${viewer.kind} row=${row.id}`,
        ).toBe(fromSql.has(row.id));
      }
    }
  });

  it('projects ai_whisper and scope-less failures to turn_failed_neutral for user-player', () => {
    for (const id of ['err-ai-whisper', 'err-no-scope']) {
      const row = fixture.find((item) => item.id === id)!;
      const projected = projectRowForViewer(USER_PLAYER, row);
      expect(projected.content).toBe(CHAT_TURN_FAILED_NEUTRAL_CODE);
      expect(projected.meta).toEqual({ chatErrorNeutral: true });
      expect(projected.authorId).toBe(row.authorId);
      expect(projected.id).toBe(row.id);
    }
  });

  it('keeps public_turn and user_whisper failures as they are for user-player', () => {
    for (const id of ['err-public', 'err-user-whisper']) {
      const row = fixture.find((item) => item.id === id)!;
      expect(projectRowForViewer(USER_PLAYER, row)).toBe(row);
    }
  });

  it('keeps every failure as it is for observer', () => {
    for (const id of ['err-public', 'err-user-whisper', 'err-ai-whisper', 'err-no-scope']) {
      const row = fixture.find((item) => item.id === id)!;
      expect(projectRowForViewer(OBSERVER, row)).toBe(row);
    }
  });

  it('search exclusion drops ai_whisper and scope-less failures in SQL', () => {
    const policy = messageVisibilitySql('m', USER_PLAYER);
    const rows = db.prepare(
      `SELECT m.id FROM messages m
        WHERE ${policy.predicate}
          AND ${userPlayerSearchExclusionSql('m')}
        ORDER BY m.rowid ASC`,
    ).all(...policy.params) as Array<{ id: string }>;
    const ids = rows.map((r) => r.id);
    expect(ids).toContain('err-public');
    expect(ids).toContain('err-user-whisper');
    expect(ids).not.toContain('err-ai-whisper');
    expect(ids).not.toContain('err-no-scope');
  });

  it('isRowVisibleTo throws for model viewers', () => {
    const row = toVisibilityRow(fixture[0]!);
    expect(() => isRowVisibleTo(PROVIDER, row)).toThrow('isRowVisibleTo is for screen viewers only: provider');
    expect(() => isRowVisibleTo(MEMBER_PUBLIC, row)).toThrow('isRowVisibleTo is for screen viewers only: member-public');
    expect(() => isRowVisibleTo(PUBLIC, row)).toThrow('isRowVisibleTo is for screen viewers only: public');
  });
});
