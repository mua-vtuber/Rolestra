/**
 * Migration 041-user-whispers — spec `docs/specs/2026-10-18-user-whispers.md` 7-1, 7-2, 7-4.
 *
 * Until now every whisper went from one AI to another. This migration lets
 * the user take part in whispers inside a chat room:
 *
 * 1. `messages.whisper_recipient_kind` — who receives a whisper: `'member'`
 *    (an AI) or `'user'` (the user, recipient id `'user'`). Public rows keep
 *    NULL. The recipient id alone cannot tell the two apart: an AI could be
 *    registered under the id `user`, and the visibility SQL must not rest on
 *    two strings happening to differ.
 * 2. Backfill: every whisper stored before 041 went between two AIs, so each
 *    becomes `'member'`. The value comes from the row's own visibility only,
 *    so running the statement again gives the same result.
 * 3. The 035 insert trigger `messages_whisper_insert_check` is replaced. It
 *    rejected every row the user writes, so it cannot stay beside a new one.
 *    The new trigger keeps every 035 check for AI ↔ AI rows (case A) and adds
 *    three shapes (cases B–D below). The WHEN order is the check order.
 * 4. `chat_user_whisper_replies` — progress of the AI reply call started by
 *    each user whisper, read after a restart (spec 8-6).
 *
 * The thread "source" (`whisper_source_message_id`) has two meanings from
 * here on:
 *   - AI ↔ AI whispers and an AI's first whisper to the user (cases A, C):
 *     the public user row that started the round.
 *   - A user whisper and the AI reply to it (cases B, D): the user whisper
 *     itself — a user whisper's source is its own id, and the reply copies
 *     it. Each user send is its own short thread: the user whisper
 *     (position 1) plus at most one AI reply (position 2).
 * The unique indexes stay as they are: B cannot collide in the 033 root
 * index (its source is its own id), the 033 index allows one C row per round
 * per AI, and the 035 (root, position) index allows one D row per user
 * whisper.
 *
 * The trigger is dropped and recreated under its 032 name in this same
 * migration, so no named schema object disappears (forward-only, see
 * tools/inspectors/mig-non-forward-only.ts). Re-running is safe: the migrator
 * records this id in the same transaction and skips it afterwards. A failure
 * aborts the transaction and blocks startup (migrator rule).
 */
import type { Migration } from '../migrator';

/**
 * Highest thread position the DB accepts for AI ↔ AI threads. Same value as
 * `CHAT_WHISPER_THREAD_MAX_MESSAGES` in `src/main/channels/chat-limits.ts`
 * (root included). A literal on purpose, as in 035: an applied migration
 * must never change, so it cannot follow a later edit of the app constant;
 * `migration-041-user-whispers.test.ts` pins the two together.
 */
const WHISPER_THREAD_MAX_SEQ = 4;

/** Every whisper written before 041 went from one AI to another. */
export const WHISPER_RECIPIENT_KIND_BACKFILL_SQL = `
UPDATE messages SET whisper_recipient_kind = 'member' WHERE visibility = 'whisper';
`;

/** True when the row's conversation is a chat room that is not archived. */
const OPEN_ROOM_SQL = `EXISTS (SELECT 1 FROM chat_rooms room
        WHERE room.channel_id = NEW.channel_id AND room.archived_at IS NULL)`;

/** True when the row's source is a public user row in the same conversation. */
const PUBLIC_USER_SOURCE_SQL = `EXISTS (SELECT 1 FROM messages source
        WHERE source.id = NEW.whisper_source_message_id AND source.channel_id = NEW.channel_id
          AND source.author_kind = 'user' AND source.role = 'user' AND source.visibility = 'public')`;

export const migration: Migration = {
  id: '041-user-whispers',
  sql: `
ALTER TABLE messages ADD COLUMN whisper_recipient_kind TEXT
  CHECK (whisper_recipient_kind IS NULL OR whisper_recipient_kind IN ('member', 'user'));

${WHISPER_RECIPIENT_KIND_BACKFILL_SQL}

DROP TRIGGER messages_whisper_insert_check;
CREATE TRIGGER messages_whisper_insert_check BEFORE INSERT ON messages BEGIN
  SELECT CASE
    WHEN NEW.visibility = 'public' AND (
      NEW.whisper_recipient_id IS NOT NULL OR NEW.whisper_sender_name IS NOT NULL OR
      NEW.whisper_recipient_name IS NOT NULL OR NEW.whisper_source_message_id IS NOT NULL OR
      NEW.whisper_reply_to_message_id IS NOT NULL OR NEW.whisper_thread_seq IS NOT NULL OR
      NEW.whisper_recipient_kind IS NOT NULL
    ) THEN RAISE(ABORT, 'public message has whisper metadata')
    -- Every whisper: a known recipient kind, no user-to-user row, both names,
    -- a source, an integer position, and position 1 on a root.
    WHEN NEW.visibility = 'whisper' AND (
      NEW.whisper_recipient_kind IS NULL OR NEW.whisper_recipient_kind NOT IN ('member', 'user') OR
      NEW.author_kind NOT IN ('member', 'user') OR
      (NEW.author_kind = 'user' AND NEW.whisper_recipient_kind = 'user') OR
      NEW.whisper_recipient_id IS NULL OR NEW.whisper_recipient_id = '' OR
      NEW.whisper_sender_name IS NULL OR NEW.whisper_sender_name = '' OR
      NEW.whisper_recipient_name IS NULL OR NEW.whisper_recipient_name = '' OR
      NEW.whisper_source_message_id IS NULL OR NEW.whisper_source_message_id = '' OR
      NEW.whisper_thread_seq IS NULL OR
      NEW.whisper_thread_seq != CAST(NEW.whisper_thread_seq AS INTEGER) OR
      (NEW.whisper_reply_to_message_id IS NULL AND NEW.whisper_thread_seq != 1)
    ) THEN RAISE(ABORT, 'invalid whisper')
    -- A. AI -> AI: every 035 check, unchanged.
    WHEN NEW.visibility = 'whisper' AND NEW.author_kind = 'member' AND NEW.whisper_recipient_kind = 'member' AND (
      NEW.role != 'assistant' OR NEW.author_id = NEW.whisper_recipient_id OR
      NOT ${PUBLIC_USER_SOURCE_SQL}
    ) THEN RAISE(ABORT, 'invalid whisper')
    WHEN NEW.visibility = 'whisper' AND NEW.author_kind = 'member' AND NEW.whisper_recipient_kind = 'member'
      AND NEW.whisper_reply_to_message_id IS NOT NULL AND (
      NEW.whisper_thread_seq < 2 OR NEW.whisper_thread_seq > ${WHISPER_THREAD_MAX_SEQ} OR
      NOT EXISTS (SELECT 1 FROM messages root
        WHERE root.id = NEW.whisper_reply_to_message_id AND root.channel_id = NEW.channel_id
          AND root.visibility = 'whisper' AND root.whisper_reply_to_message_id IS NULL
          AND root.author_kind = 'member' AND root.whisper_recipient_kind = 'member'
          AND root.whisper_source_message_id = NEW.whisper_source_message_id
          AND ((NEW.whisper_thread_seq % 2 = 0 AND root.author_id = NEW.whisper_recipient_id
                AND root.whisper_recipient_id = NEW.author_id) OR
               (NEW.whisper_thread_seq % 2 = 1 AND root.author_id = NEW.author_id
                AND root.whisper_recipient_id = NEW.whisper_recipient_id))) OR
      (NEW.whisper_thread_seq > 2 AND NOT EXISTS (SELECT 1 FROM messages previous
        WHERE previous.visibility = 'whisper'
          AND previous.whisper_reply_to_message_id = NEW.whisper_reply_to_message_id
          AND previous.whisper_thread_seq = NEW.whisper_thread_seq - 1))
    ) THEN RAISE(ABORT, 'invalid whisper reply')
    -- B. The user -> a registered AI: a root at position 1 whose source is
    -- itself, in a chat room that is not archived.
    WHEN NEW.visibility = 'whisper' AND NEW.author_kind = 'user' AND (
      NEW.author_id != 'user' OR NEW.role != 'user' OR
      NOT EXISTS (SELECT 1 FROM providers p WHERE p.id = NEW.whisper_recipient_id) OR
      NEW.whisper_reply_to_message_id IS NOT NULL OR NEW.whisper_thread_seq != 1 OR
      NEW.whisper_source_message_id != NEW.id OR
      NOT ${OPEN_ROOM_SQL}
    ) THEN RAISE(ABORT, 'invalid user whisper')
    -- C. An AI's first whisper to the user, from the round's public user row.
    -- D. The recipient AI's single reply (position 2) to a user whisper.
    WHEN NEW.visibility = 'whisper' AND NEW.author_kind = 'member' AND NEW.whisper_recipient_kind = 'user' AND (
      NEW.role != 'assistant' OR NEW.whisper_recipient_id != 'user' OR
      NOT ${OPEN_ROOM_SQL} OR
      (NEW.whisper_reply_to_message_id IS NULL AND NOT ${PUBLIC_USER_SOURCE_SQL}) OR
      (NEW.whisper_reply_to_message_id IS NOT NULL AND (
        NEW.whisper_thread_seq != 2 OR
        NEW.whisper_source_message_id != NEW.whisper_reply_to_message_id OR
        NOT EXISTS (SELECT 1 FROM messages root
          WHERE root.id = NEW.whisper_reply_to_message_id AND root.channel_id = NEW.channel_id
            AND root.visibility = 'whisper' AND root.whisper_reply_to_message_id IS NULL
            AND root.author_kind = 'user' AND root.whisper_recipient_kind = 'member'
            AND root.whisper_recipient_id = NEW.author_id)))
    ) THEN RAISE(ABORT, 'invalid user whisper reply')
  END;
END;

CREATE TABLE chat_user_whisper_replies (
  whisper_message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('running', 'finished', 'interrupted')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`,
};
