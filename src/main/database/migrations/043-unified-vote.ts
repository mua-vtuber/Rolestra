import type { Migration } from '../migrator';

/**
 * Migration 043-unified-vote — spec `docs/specs/2026-10-21-unified-vote.md` §3.
 *
 * One vote kind is left: a question the user writes, put to the room's AIs,
 * with the user optionally taking part. Two tables are added; nothing is
 * rebuilt and no existing row changes (`opinion`, `opinion_vote` light
 * ballots and `chat_votes` stay as they are).
 *
 * - `chat_vote_user_ballots`: the user's seat in one vote, 0 or 1 row per
 *   vote (decision D2). A row means the user takes part. Kept apart from
 *   `chat_vote_participants` so a provider registered with the id `user`
 *   can never collide with the user's seat. The CHECKs make a half-written
 *   ballot impossible: a choice exists exactly when submitted, a reason only
 *   on a submitted ballot, a settle time exactly when no longer pending.
 *   Model input builders never read this table (spec 5-7).
 * - `chat_vote_proposals`: a vote an AI suggested with `[##question]` in a
 *   public room message (spec §6). `proposer_name` is the room display name
 *   at that moment; `proposer_provider_id` is never shown or sent to a model.
 *   The partial unique index keeps one open proposal per room and text, so a
 *   repeated suggestion does not grow the list.
 *
 * Deleting a room removes both through the channel CASCADE; deleting a vote
 * removes its user ballot; deleting a message removes the proposals it made
 * (`messages.id` is UNIQUE, migration 005).
 *
 * Every statement is `IF NOT EXISTS`, so a second run changes nothing; the
 * migrator also skips an applied id.
 */
export const migration: Migration = {
  id: '043-unified-vote',
  sql: `
CREATE TABLE IF NOT EXISTS chat_vote_user_ballots (
  vote_id TEXT PRIMARY KEY REFERENCES chat_votes(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('pending','submitted','skipped')),
  vote TEXT CHECK(vote IN ('agree','oppose','abstain')),
  reason TEXT,
  settled_at INTEGER,
  CHECK((status = 'submitted') = (vote IS NOT NULL)),
  CHECK(status = 'submitted' OR reason IS NULL),
  CHECK((status = 'pending') = (settled_at IS NULL))
);

CREATE TABLE IF NOT EXISTS chat_vote_proposals (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  proposer_provider_id TEXT NOT NULL,
  proposer_name TEXT NOT NULL,
  question TEXT NOT NULL CHECK(length(trim(question)) > 0),
  status TEXT NOT NULL CHECK(status IN ('open','dismissed','opened')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  CHECK((status = 'open') = (resolved_at IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS chat_vote_proposals_one_open_text
  ON chat_vote_proposals(channel_id, question) WHERE status = 'open';

CREATE INDEX IF NOT EXISTS chat_vote_proposals_by_channel
  ON chat_vote_proposals(channel_id, status, created_at);
`,
};
