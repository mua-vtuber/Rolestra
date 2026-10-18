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

/** A reply call still `running` at startup, which the restart cut off. */
export interface RunningUserWhisperReplyAtStartup {
  whisperMessageId: string;
  channelId: string;
  /** The AI the user whispered to; null when its registration was removed since. */
  recipientProviderId: string | null;
  /** False when the room is archived (or the channel is no chat room): such replies get no notice. */
  roomOpen: boolean;
}

interface RunningRow {
  whisper_message_id: string;
  channel_id: string;
  recipient_provider_id: string | null;
  room_open: number;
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
   * Every reply still `running` at startup, oldest first. No reply call is
   * alive then, so each one must be moved with `markInterrupted`; the caller
   * does that row by row, together with its notice (spec 2026-10-18 8-6).
   */
  listRunningAtStartup(): RunningUserWhisperReplyAtStartup[] {
    const rows = this.db.prepare(`SELECT r.whisper_message_id, r.channel_id, p.id AS recipient_provider_id,
        CASE WHEN room.channel_id IS NOT NULL AND room.archived_at IS NULL THEN 1 ELSE 0 END AS room_open
      FROM chat_user_whisper_replies r
      JOIN messages m ON m.id = r.whisper_message_id
      LEFT JOIN chat_rooms room ON room.channel_id = r.channel_id
      LEFT JOIN providers p ON p.id = m.whisper_recipient_id
      WHERE r.status = 'running'
      ORDER BY r.created_at ASC, r.rowid ASC`).all() as RunningRow[];
    return rows.map((row) => ({
      whisperMessageId: row.whisper_message_id,
      channelId: row.channel_id,
      recipientProviderId: row.recipient_provider_id,
      roomOpen: row.room_open === 1,
    }));
  }

  /**
   * One `running` reply -> `interrupted`. Throws when the row is not
   * `running`, so a notice written in the same transaction rolls back with it
   * instead of announcing a reply that was not cut off.
   */
  markInterrupted(whisperMessageId: string): void {
    const result = this.db.prepare(`UPDATE chat_user_whisper_replies SET status = 'interrupted', updated_at = ?
      WHERE whisper_message_id = ? AND status = 'running'`).run(Date.now(), whisperMessageId);
    if (result.changes !== 1) {
      throw new Error(`User whisper reply ${whisperMessageId} is not running (chat_user_whisper_replies.status)`);
    }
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
