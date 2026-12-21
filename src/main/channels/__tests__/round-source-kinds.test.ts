import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHAT_NARRATION_CODE,
  CHAT_PASS_CODE,
  CHAT_ROUND_ADVANCED_CODE,
  CHAT_VOTE_RESULT_CODE,
  USER_AUTHOR_LITERAL,
  type MessageMeta,
} from '../../../shared/message-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import { ChatWhisperRoundRepository } from '../chat-whisper-round-repository';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';
import { isRoundSourceRow, roundSourceSql, type RoundSourceRowShape } from '../round-source-kinds';

describe('round source kinds: claim SQL and whisper append rules (spec 2026-12-10 §5-5)', () => {
  let db: Database.Database;
  let rounds: ChatWhisperRoundRepository;
  let messages: MessageService;
  let clock = 1_000;

  beforeEach(() => {
    clock = 1_000;
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    for (const id of ['alice', 'bob']) insertProvider(db, id);
    insertChannel(db, 'room', null, 'user');
    db.prepare("INSERT INTO chat_rooms (channel_id, created_at, archived_at) VALUES ('room', 1, NULL)").run();
    rounds = new ChatWhisperRoundRepository(db);
    messages = new MessageService(new MessageRepository(db));
  });

  afterEach(() => db.close());

  function insertRow(row: {
    id: string;
    channelId?: string;
    authorId: string;
    authorKind: 'user' | 'member' | 'system';
    role: 'user' | 'assistant' | 'system';
    visibility?: 'public' | 'whisper';
    content: string;
    meta?: MessageMeta | null;
  }): RoundSourceRowShape & { id: string } {
    clock += 1;
    const channelId = row.channelId ?? 'room';
    const visibility = row.visibility ?? 'public';
    const meta = row.meta ?? null;
    if (visibility === 'whisper') {
      db.prepare(`INSERT INTO messages (
        id, channel_id, author_id, author_kind, role, content, meta_json, created_at,
        visibility, whisper_recipient_id, whisper_recipient_kind, whisper_sender_name, whisper_recipient_name,
        whisper_source_message_id, whisper_reply_to_message_id, whisper_thread_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'whisper', 'alice', 'member', 'user', 'Alice', ?, NULL, 1)`)
        .run(row.id, channelId, row.authorId, row.authorKind, row.role, row.content,
          meta ? JSON.stringify(meta) : null, clock, row.id);
    } else {
      db.prepare(`INSERT INTO messages (
        id, channel_id, author_id, author_kind, role, content, meta_json, created_at, visibility
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'public')`)
        .run(row.id, channelId, row.authorId, row.authorKind, row.role, row.content,
          meta ? JSON.stringify(meta) : null, clock);
    }
    return {
      id: row.id,
      role: row.role,
      authorKind: row.authorKind,
      authorId: row.authorId,
      visibility,
      content: row.content,
      meta: meta as Record<string, unknown> | null,
    };
  }

  it('claims a round_advanced source', () => {
    insertRow({
      id: 'adv-1', authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_ROUND_ADVANCED_CODE, meta: { chatRoundAdvanced: {} },
    });
    expect(rounds.claim('room', 'adv-1')).toBe(true);
    expect(rounds.status('room', 'adv-1')).toBe('running');
    expect(rounds.claim('room', 'adv-1')).toBe(false);
  });

  it('claims a narration source', () => {
    insertRow({
      id: 'nar-1', authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'Rain starts.' } },
    });
    expect(rounds.claim('room', 'nar-1')).toBe(true);
    expect(rounds.status('room', 'nar-1')).toBe('running');
  });

  it('claims a spectator vote_result source', () => {
    insertRow({
      id: 'vr-1', authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_VOTE_RESULT_CODE,
      meta: {
        chatVoteResult: {
          voteId: 'v1', title: 'Move?',
          counts: { agree: 1, oppose: 0, abstain: 0, failed: 0 },
        },
      },
    });
    expect(rounds.claim('room', 'vr-1')).toBe(true);
    expect(rounds.status('room', 'vr-1')).toBe('running');
  });

  it('does not claim a failure notice row', () => {
    insertRow({
      id: 'err-1', authorId: 'alice', authorKind: 'member', role: 'system',
      content: 'provider_error', meta: { chatError: 'provider_error', chatErrorScope: 'public_turn' },
    });
    expect(rounds.claim('room', 'err-1')).toBe(false);
    expect(rounds.status('room', 'err-1')).toBeNull();
  });

  it('stores an AI-to-AI whisper whose source is a narration row', () => {
    insertRow({
      id: 'nar-1', authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'The door creaks.' } },
    });
    const whisper = messages.appendWhisper({
      channelId: 'room', authorId: 'alice', recipientId: 'bob', recipientKind: 'member',
      senderName: 'Alice', recipientName: 'Bob', content: 'Did you hear that?',
      sourceMessageId: 'nar-1',
    });
    expect(whisper.whisper?.sourceMessageId).toBe('nar-1');
    expect(whisper.whisper?.threadSeq).toBe(1);
  });

  it('rejects a whisper whose source is a failure notice with Invalid whisper source', () => {
    insertRow({
      id: 'err-1', authorId: 'system', authorKind: 'system', role: 'system',
      content: 'provider_error', meta: { chatError: 'provider_error', chatErrorScope: 'public_turn' },
    });
    expect(() => messages.appendWhisper({
      channelId: 'room', authorId: 'alice', recipientId: 'bob', recipientKind: 'member',
      senderName: 'Alice', recipientName: 'Bob', content: 'secret',
      sourceMessageId: 'err-1',
    })).toThrow('Invalid whisper source');
  });

  it('claim SQL and isRoundSourceRow agree on every fixture row', () => {
    const rows = [
      insertRow({ id: 'u-pub', authorId: USER_AUTHOR_LITERAL, authorKind: 'user', role: 'user', content: 'hi' }),
      insertRow({
        id: 'u-pass', authorId: USER_AUTHOR_LITERAL, authorKind: 'user', role: 'user',
        content: CHAT_PASS_CODE, meta: { chatPass: CHAT_PASS_CODE },
      }),
      insertRow({
        id: 'u-whisper', authorId: USER_AUTHOR_LITERAL, authorKind: 'user', role: 'user',
        visibility: 'whisper', content: 'psst',
      }),
      insertRow({
        id: 'sys-adv', authorId: 'system', authorKind: 'system', role: 'system',
        content: CHAT_ROUND_ADVANCED_CODE, meta: { chatRoundAdvanced: {} },
      }),
      insertRow({
        id: 'sys-nar', authorId: 'system', authorKind: 'system', role: 'system',
        content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'desc' } },
      }),
      insertRow({
        id: 'sys-vr', authorId: 'system', authorKind: 'system', role: 'system',
        content: CHAT_VOTE_RESULT_CODE,
        meta: { chatVoteResult: { voteId: 'v', title: 'T', counts: { agree: 1, oppose: 0, abstain: 0, failed: 0 } } },
      }),
      insertRow({
        id: 'sys-adv-no-meta', authorId: 'system', authorKind: 'system', role: 'system',
        content: CHAT_ROUND_ADVANCED_CODE, meta: null,
      }),
      insertRow({
        id: 'sys-err', authorId: 'system', authorKind: 'system', role: 'system',
        content: 'timeout', meta: { chatError: 'timeout', chatErrorScope: 'public_turn' },
      }),
      insertRow({
        id: 'ai-pub', authorId: 'alice', authorKind: 'member', role: 'assistant', content: 'hello',
      }),
    ];

    for (const row of rows) {
      const runtimeOk = isRoundSourceRow(row);
      const sqlRow = db.prepare(`SELECT EXISTS(SELECT 1 FROM messages m WHERE m.id = ? AND ${roundSourceSql('m')}) AS ok`)
        .get(row.id) as { ok: number };
      const claimed = rounds.claim('room', row.id);
      expect(Boolean(sqlRow.ok), row.id).toBe(runtimeOk);
      expect(claimed, row.id).toBe(runtimeOk);
    }
  });
});
