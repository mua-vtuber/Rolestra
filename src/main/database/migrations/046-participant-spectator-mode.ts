/**
 * Migration 046-participant-spectator-mode — spec `docs/specs/2026-12-10-participant-spectator-mode.md` §2-1, §5-5.
 *
 * 1. `chat_room_seats` — per-room seat (`player` / `spectator`) keyed by
 *    `(channel_id, seat_kind, seat_key)`. `seat_kind` has no fixed CHECK so a
 *    later `'guest'` kind can be added without rebuilding the table. Existing
 *    rooms (archived included) are seeded with `('user', 'user', 'player')`
 *    and `updated_at = chat_rooms.created_at` (no clock reads in migrations).
 * 2. `chat_votes.opened_seat` — fixes the opener's seat on each vote row.
 * 3. `chat_rooms.whisper_visibility`, `progression_mode`, `auto_round_limit` —
 *    room-level visibility and progression options.
 * 4. Redefines the 041 insert trigger `messages_whisper_insert_check` so cases
 *    A (AI -> AI) and C (AI -> user first whisper) accept both a public user
 *    row and the allowed system round sources (`round_advanced`, `narration`,
 *    spectator `vote_result` with their paired meta keys). Every other 041
 *    check (cases B and D, reply thread direction, order and cap) stays
 *    verbatim.
 *
 * App constants are intentionally not imported here: an applied migration is
 * immutable and must never follow later edits of app code.
 * `migration-046-participant-spectator-mode.test.ts` pins this trigger's
 * `ROUND_SOURCE_SQL` to `src/main/channels/round-source-kinds.ts`.
 *
 * The trigger is dropped and recreated under its existing name in this same
 * migration (forward-only, see `tools/inspectors/mig-non-forward-only.ts`).
 */
import type { Migration } from '../migrator';

const WHISPER_THREAD_MAX_SEQ = 4;

/** True when the row's conversation is a chat room that is not archived. */
const OPEN_ROOM_SQL = `EXISTS (SELECT 1 FROM chat_rooms room
        WHERE room.channel_id = NEW.channel_id AND room.archived_at IS NULL)`;

/**
 * True when the row's source is a valid round source in the same conversation:
 * either a public user row (041) or an allowed public system source row
 * (`round_advanced`, `narration`, spectator `vote_result` with paired meta).
 */
const ROUND_SOURCE_SQL = `EXISTS (SELECT 1 FROM messages source
        WHERE source.id = NEW.whisper_source_message_id AND source.channel_id = NEW.channel_id
          AND ((source.author_kind = 'user' AND source.role = 'user' AND source.visibility = 'public')
            OR (source.role = 'system' AND source.author_kind = 'system' AND source.author_id = 'system'
                AND source.visibility = 'public' AND json_valid(source.meta_json)
                AND ((source.content = 'round_advanced' AND json_extract(source.meta_json, '$.chatRoundAdvanced') IS NOT NULL)
                  OR (source.content = 'narration' AND json_extract(source.meta_json, '$.chatNarration') IS NOT NULL)
                  OR (source.content = 'vote_result' AND json_extract(source.meta_json, '$.chatVoteResult') IS NOT NULL)))))`;

export const migration: Migration = {
  id: '046-participant-spectator-mode',
  sql: `
CREATE TABLE IF NOT EXISTS chat_room_seats (
  channel_id TEXT NOT NULL REFERENCES chat_rooms(channel_id) ON DELETE CASCADE,
  seat_kind  TEXT NOT NULL,
  seat_key   TEXT NOT NULL,
  seat       TEXT NOT NULL CHECK (seat IN ('player','spectator')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (channel_id, seat_kind, seat_key)
);
INSERT OR IGNORE INTO chat_room_seats (channel_id, seat_kind, seat_key, seat, updated_at)
  SELECT channel_id, 'user', 'user', 'player', created_at FROM chat_rooms;

ALTER TABLE chat_votes ADD COLUMN opened_seat TEXT NOT NULL DEFAULT 'player'
  CHECK (opened_seat IN ('player','spectator'));

ALTER TABLE chat_rooms ADD COLUMN whisper_visibility TEXT NOT NULL DEFAULT 'visible'
  CHECK (whisper_visibility IN ('visible','hidden'));
ALTER TABLE chat_rooms ADD COLUMN progression_mode TEXT NOT NULL DEFAULT 'manual'
  CHECK (progression_mode IN ('manual','auto'));
ALTER TABLE chat_rooms ADD COLUMN auto_round_limit INTEGER
  CHECK (auto_round_limit IS NULL OR auto_round_limit >= 1);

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
    -- A. AI -> AI: every 041 check, with system round sources allowed.
    WHEN NEW.visibility = 'whisper' AND NEW.author_kind = 'member' AND NEW.whisper_recipient_kind = 'member' AND (
      NEW.role != 'assistant' OR NEW.author_id = NEW.whisper_recipient_id OR
      NOT ${ROUND_SOURCE_SQL}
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
    -- C. An AI's first whisper to the user, from a valid round source.
    -- D. The recipient AI's single reply (position 2) to a user whisper.
    WHEN NEW.visibility = 'whisper' AND NEW.author_kind = 'member' AND NEW.whisper_recipient_kind = 'user' AND (
      NEW.role != 'assistant' OR NEW.whisper_recipient_id != 'user' OR
      NOT ${OPEN_ROOM_SQL} OR
      (NEW.whisper_reply_to_message_id IS NULL AND NOT ${ROUND_SOURCE_SQL}) OR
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
`,
};
