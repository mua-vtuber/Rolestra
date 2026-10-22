import type { Migration } from '../migrator';

/**
 * The user's name each CLI chat session last received (spec 2026-10-22
 * user-nickname 6-2). When the nickname changes, a resumed session gets one
 * rename notice and keeps going instead of being rebuilt; this column is
 * what makes the notice go out exactly once per session.
 *
 * `'User'` for existing rows is a fact, not a placeholder: before this
 * update every session only ever saw the user as `User`. It is written as a
 * literal here, not imported from the app's constant, so the meaning of this
 * migration never changes if the constant does (same reason as 042).
 *
 * Like 040, `ALTER TABLE ADD COLUMN` fails when run twice; the migrator runs
 * it in one transaction and skips an applied id, so that never happens.
 */
export const migration: Migration = {
  id: '044-cli-session-user-name',
  sql: `
ALTER TABLE cli_chat_sessions ADD COLUMN user_name_delivered TEXT NOT NULL DEFAULT 'User';
`,
};
