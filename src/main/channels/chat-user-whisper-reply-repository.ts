/**
 * Progress of the AI reply call that each user whisper starts (table
 * `chat_user_whisper_replies`, migration 041; spec 2026-10-18 7-4, 8-6).
 *
 * A row is `running` from the moment the user whisper is stored (written in
 * the same transaction, see `MessageService.appendUserWhisper`) until the
 * reply call ends (`finished`) or is cut off (`interrupted`: the room was
 * archived or deleted mid-call, or the app restarted). Only `running` rows
 * move, so a late finish never overwrites an interruption. Rows go away with
 * their message or room (`ON DELETE CASCADE`).
 */
import type Database from 'better-sqlite3';

const USER_WHISPER_REPLY_STATUSES = ['running', 'finished', 'interrupted'] as const;
type UserWhisperReplyStatus = (typeof USER_WHISPER_REPLY_STATUSES)[number];

/** A reply call the restart cut off, in a room that is still open. */
export interface InterruptedUserWhisperReply {
  whisperMessageId: string;
  channelId: string;
  /** The AI the user whispered to; null when its registration was removed since. */
  recipientProviderId: string | null;
}

interface InterruptedRow {
  whisper_message_id: string;
  channel_id: string;
  recipient_provider_id: string | null;
}

export class ChatUserWhisperReplyRepository {
  constructor(private readonly db: Database.Database) {}

  /** Records the reply call of a stored user whisper as `running`. */
  start(whisperMessageId: string, channelId: string): void {
    const now = Date.now();
    this.db.prepare(`INSERT INTO chat_user_whisper_replies
        (whisper_message_id, channel_id, status, created_at, updated_at)
      VALUES (?, ?, 'running', ?, ?)`).run(whisperMessageId, channelId, now, now);
  }

  /** `running` -> `finished`; any other state stays as it is. */
  finish(whisperMessageId: string): void {
    this.db.prepare(`UPDATE chat_user_whisper_replies SET status = 'finished', updated_at = ?
      WHERE whisper_message_id = ? AND status = 'running'`).run(Date.now(), whisperMessageId);
  }

  /** Every `running` reply of one room -> `interrupted` (archive or delete). */
  interruptChannel(channelId: string): void {
    this.db.prepare(`UPDATE chat_user_whisper_replies SET status = 'interrupted', updated_at = ?
      WHERE channel_id = ? AND status = 'running'`).run(Date.now(), channelId);
  }

  /**
   * At startup no reply call is alive, so every `running` row becomes
   * `interrupted`. Returns, from the same transaction, the ones whose room
   * is still open: those get an observer notice; archived rooms get none.
   */
  interruptRunningAtStartup(): InterruptedUserWhisperReply[] {
    return this.db.transaction(() => {
      const rows = this.db.prepare(`SELECT r.whisper_message_id, r.channel_id, p.id AS recipient_provider_id
        FROM chat_user_whisper_replies r
        JOIN chat_rooms room ON room.channel_id = r.channel_id
        JOIN messages m ON m.id = r.whisper_message_id
        LEFT JOIN providers p ON p.id = m.whisper_recipient_id
        WHERE r.status = 'running' AND room.archived_at IS NULL
        ORDER BY r.created_at ASC, r.rowid ASC`).all() as InterruptedRow[];
      this.db.prepare(`UPDATE chat_user_whisper_replies SET status = 'interrupted', updated_at = ?
        WHERE status = 'running'`).run(Date.now());
      return rows.map((row) => ({
        whisperMessageId: row.whisper_message_id,
        channelId: row.channel_id,
        recipientProviderId: row.recipient_provider_id,
      }));
    })();
  }

  /** The stored state, or null when the whisper has no reply call row. */
  status(whisperMessageId: string): UserWhisperReplyStatus | null {
    const row = this.db.prepare('SELECT status FROM chat_user_whisper_replies WHERE whisper_message_id = ?')
      .get(whisperMessageId) as { status: string } | undefined;
    if (row === undefined) return null;
    const status = USER_WHISPER_REPLY_STATUSES.find((item) => item === row.status);
    if (status === undefined) {
      throw new Error(`User whisper reply ${whisperMessageId} has an unknown status (chat_user_whisper_replies.status)`);
    }
    return status;
  }
}
