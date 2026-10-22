/**
 * Migration 045-remove-dm-channels — spec `docs/specs/2026-10-22-dm-removal.md`
 * "바꾸는 것" 1.
 *
 * DMs are no longer a product feature. Every old DM conversation
 * (`channels.kind = 'dm'`) is deleted with every record in it. Like the
 * general-channel removal in 042, this is an exception to the "keep old DB
 * records" rule, approved by the user on 2026-10-22. No file backup of the
 * deleted rows is made.
 *
 * The schema stays as it is: the `kind` CHECK still lists 'dm' and the old
 * `idx_dm_unique_per_provider` index on `channel_members` is kept, so no
 * table is rebuilt. The app no longer creates a 'dm' channel (no code path
 * takes that kind any more).
 *
 * Steps, in this order (same order and care as 042):
 *
 * 1. Detach parent links between DM opinion cards. `opinion.parent_id` is
 *    `ON DELETE RESTRICT` (migration 019), and SQLite checks RESTRICT at the
 *    moment the parent row is deleted, not at the end of the statement. When
 *    the channel CASCADE deletes a parent card before its child the migration
 *    would fail, so the links between the cards being deleted are cut first.
 *    A card in another channel pointing at a DM card cannot happen (parent
 *    and child share a meeting, so a channel); if one exists anyway, RESTRICT
 *    stops the migration and startup is blocked with the error logged,
 *    instead of quietly changing another channel's records.
 * 2. Delete the DM messages directly so the FTS delete trigger
 *    `messages_fts_ad` surely runs and no deleted text can show up in search.
 *    Whisper rounds, user whisper reply states and vote proposals tied to
 *    those messages go with them (message FK CASCADE).
 * 3. Delete the DM channel rows. Their `channel_members` row, CLI sessions,
 *    read state, opinion cards and their votes, AI votes with their
 *    participants, user ballots and result deliveries, whisper rounds, user
 *    whisper reply states, vote proposals and old meetings go with them
 *    (channel FK CASCADE). `SET NULL` tables (`notification_log`, old
 *    approvals and queue) keep their rows with the channel column cleared.
 *    Effects that reach records in OTHER channels, through the DM's old
 *    meetings (deleted by the channel CASCADE above), are the same as in 042:
 *    - `opinion.meeting_id` is `ON DELETE CASCADE` (019): an opinion card in
 *      another channel that points at one of those meetings is deleted, with
 *      its votes.
 *    - `messages.meeting_id` is `ON DELETE SET NULL` (005): a message in
 *      another channel that points at one of those meetings keeps its row
 *      with the meeting link cleared. Old approvals and queue rows
 *      (006/007/015) clear their meeting link the same way.
 *    - `handoff_dispatch` (022) is deleted when its `to_channel_id` or
 *      `from_channel_id` is a DM, or its `from_meeting_id` is one of those
 *      meetings, even if the other end is another channel; other
 *      meeting-bound tables from 020/024-026 go with the meeting too.
 *    These are pre-pivot work-automation records; the user approved removing
 *    the DMs with everything tied to them.
 *
 * An install without DMs is left exactly as it was: every statement only
 * touches rows of `kind = 'dm'` channels.
 *
 * Re-running is safe (idempotent): once no DM channel is left, every
 * statement matches no row. The migrator also runs this in one transaction,
 * records its id there and skips it afterwards; a failure aborts the
 * transaction and blocks startup.
 */
import type { Migration } from '../migrator';

/** Step 1 — cut the RESTRICT parent links between the DM cards being deleted. */
export const DETACH_DM_OPINION_PARENTS_SQL = `
UPDATE opinion SET parent_id = NULL
 WHERE parent_id IS NOT NULL
   AND channel_id IN (SELECT id FROM channels WHERE kind = 'dm');
`;

/** Steps 2 and 3 — messages first (FTS delete trigger), then the channel rows. */
export const PURGE_DM_CHANNELS_SQL = `
DELETE FROM messages
 WHERE channel_id IN (SELECT id FROM channels WHERE kind = 'dm');

DELETE FROM channels WHERE kind = 'dm';
`;

export const migration: Migration = {
  id: '045-remove-dm-channels',
  sql: DETACH_DM_OPINION_PARENTS_SQL + PURGE_DM_CHANNELS_SQL,
};
