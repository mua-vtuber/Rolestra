/**
 * Migration 042-default-room-and-invites — spec
 * `docs/specs/2026-10-20-default-room-and-invites.md` 4-4, 5-2, 7-3.
 *
 * The global general channel goes away: a default chat room takes its place,
 * and chat rooms gain an invite join boundary.
 *
 * Deleting the general channel with every record in it is an exception to the
 * "keep old DB records" rule, approved by the user on 2026-10-20 (user
 * decision 2). No file backup of the deleted rows is made (user decisions 2,
 * 10).
 *
 * Steps, in this order:
 *
 * 1. `default_room_provisioned` marker, only for installs whose user already
 *    deleted the general channel (marker present, row gone; spec 4-4). This
 *    must be decided before step 4, after which "no general row" is always
 *    true. It is dated from the general-channel marker.
 * 2. Detach parent links between general-channel opinion cards.
 *    `opinion.parent_id` is `ON DELETE RESTRICT` (migration 019), and SQLite
 *    checks RESTRICT at the moment the parent row is deleted, not at the end
 *    of the statement. When the channel CASCADE deletes a parent card before
 *    its child the migration would fail, so the links between the cards
 *    being deleted are cut first. A card in another channel pointing at a
 *    general-channel card cannot happen (parent and child share a meeting,
 *    so a channel); if one exists anyway, RESTRICT stops the migration and
 *    startup is blocked with the error logged, instead of quietly changing
 *    another channel's records.
 * 3. Record `general_channel_removed_by_042`, then delete the general-channel
 *    messages directly so the FTS delete trigger `messages_fts_ad` surely
 *    runs and no deleted text can show up in search. Whisper rounds and user
 *    whisper reply states go with their messages (message FK CASCADE).
 * 4. Delete the channel rows. Opinion cards and their votes, AI votes with
 *    their participants and result deliveries, whisper rounds, user whisper
 *    reply states, CLI sessions, read state and old meetings go with them
 *    (channel FK CASCADE). `SET NULL` tables (`notification_log`, old
 *    approvals and queue) keep their rows with the channel column cleared.
 *    Every `kind = 'system_general'` row is deleted, project-bound or not.
 *    Effects that reach records in OTHER channels, through the general
 *    channel's old meetings (deleted by the channel CASCADE above):
 *    - `opinion.meeting_id` is `ON DELETE CASCADE` (019): an opinion card in
 *      another channel that points at one of those meetings is deleted, with
 *      its votes.
 *    - `messages.meeting_id` is `ON DELETE SET NULL` (005): a message in
 *      another channel that points at one of those meetings keeps its row
 *      with the meeting link cleared. Old approvals and queue rows
 *      (006/007/015) clear their meeting link the same way.
 *    - `handoff_dispatch` (022) is deleted when its `to_channel_id` or
 *      `from_channel_id` is the general channel, or its `from_meeting_id`
 *      is one of those meetings, even if the other end is another channel;
 *      other meeting-bound tables from 020/024-026 go with the meeting too.
 *    These are pre-pivot work-automation records; the user approved removing
 *    the general channel with everything tied to it (user decision 2).
 * 5. `chat_room_members.joined_after_message_rowid` / `invited_at`: the
 *    invite join boundary (spec 7-3). Both NULL for existing members.
 * 6. Two triggers make the DB reject a row where only one of the two is set,
 *    or the boundary is negative. `ADD COLUMN` cannot add a table CHECK that
 *    looks at two columns.
 *
 * Re-running steps 1-4 (spec 5-2 idempotence, F1): steps 2-4 do nothing once
 * no general channel is left. Step 1 alone would not be stable: after a first
 * run that deleted a general channel the DB looks exactly like "marker present,
 * row gone", and a second run would add `default_room_provisioned`, which
 * would stop the default room that replaces the deleted channel. Step 3
 * therefore records `general_channel_removed_by_042` whenever it deletes a
 * general channel, and step 1 is skipped when that marker exists. Its
 * `recorded_at` is the deleted channel's creation time: a migration must give
 * the same result on every run, so it cannot read the clock.
 *
 * Marker names are spelled out here rather than imported, as in 039, so this
 * migration keeps meaning the same thing if an app constant changes later.
 *
 * Step 5 `ALTER TABLE ... ADD COLUMN` fails when run again, so this migration
 * relies on the migrator: it runs inside one transaction and records its id
 * there, then is skipped (same as 035 and 041). A failure aborts the
 * transaction and blocks startup.
 *
 * A future migration that rebuilds `chat_room_members` must carry both join
 * boundary triggers over, and one that rebuilds `messages` must keep
 * `messages.rowid` unchanged: the invite boundary compares message rowids.
 */
import type { Migration } from '../migrator';

/** Step 1 — spec 5-2 step 1, skipped once 042 itself removed a general channel. */
export const DEFAULT_ROOM_MARKER_SQL = `
INSERT OR IGNORE INTO app_install_markers (marker, recorded_at)
SELECT 'default_room_provisioned',
       (SELECT recorded_at FROM app_install_markers WHERE marker = 'general_channel_provisioned')
 WHERE EXISTS (SELECT 1 FROM app_install_markers WHERE marker = 'general_channel_provisioned')
   AND NOT EXISTS (SELECT 1 FROM channels WHERE kind = 'system_general')
   AND NOT EXISTS (SELECT 1 FROM app_install_markers WHERE marker = 'general_channel_removed_by_042');
`;

/** Step 2 — spec 5-2 step 2. */
export const DETACH_GENERAL_OPINION_PARENTS_SQL = `
UPDATE opinion SET parent_id = NULL
 WHERE parent_id IS NOT NULL
   AND channel_id IN (SELECT id FROM channels WHERE kind = 'system_general');
`;

/** Steps 3 and 4 — spec 5-2 steps 3-4, plus the removal marker (F1). */
export const PURGE_GENERAL_CHANNEL_SQL = `
INSERT OR IGNORE INTO app_install_markers (marker, recorded_at)
SELECT 'general_channel_removed_by_042',
       (SELECT MIN(created_at) FROM channels WHERE kind = 'system_general')
 WHERE EXISTS (SELECT 1 FROM channels WHERE kind = 'system_general');

DELETE FROM messages
 WHERE channel_id IN (SELECT id FROM channels WHERE kind = 'system_general');

DELETE FROM channels WHERE kind = 'system_general';
`;

/** Steps 5 and 6 — spec 5-2 steps 5-6. */
export const JOIN_BOUNDARY_SCHEMA_SQL = `
ALTER TABLE chat_room_members ADD COLUMN joined_after_message_rowid INTEGER;
ALTER TABLE chat_room_members ADD COLUMN invited_at INTEGER;

CREATE TRIGGER IF NOT EXISTS chat_room_members_join_boundary_insert
BEFORE INSERT ON chat_room_members
WHEN (NEW.joined_after_message_rowid IS NULL) <> (NEW.invited_at IS NULL)
  OR NEW.joined_after_message_rowid < 0
BEGIN SELECT RAISE(ABORT, 'chat_room_members join boundary half set'); END;

CREATE TRIGGER IF NOT EXISTS chat_room_members_join_boundary_update
BEFORE UPDATE OF joined_after_message_rowid, invited_at ON chat_room_members
WHEN (NEW.joined_after_message_rowid IS NULL) <> (NEW.invited_at IS NULL)
  OR NEW.joined_after_message_rowid < 0
BEGIN SELECT RAISE(ABORT, 'chat_room_members join boundary half set'); END;
`;

export const migration: Migration = {
  id: '042-default-room-and-invites',
  sql: DEFAULT_ROOM_MARKER_SQL + DETACH_GENERAL_OPINION_PARENTS_SQL
    + PURGE_GENERAL_CHANNEL_SQL + JOIN_BOUNDARY_SCHEMA_SQL,
};
