/**
 * Error classes of `MessageService` and the SQLite error translation behind
 * them (split out of `message-service.ts`, which re-exports the classes).
 *
 * Defence-in-depth on author identity (spec CB-8):
 *   Two lines of defence enforce the `author_id` invariants — pick your
 *   mental model:
 *     1. Service-layer guard — fails FAST with a friendly
 *        {@link UserAuthorMismatchError} when callers hand us
 *        `authorKind='user'` paired with any `author_id` other than the
 *        literal string `'user'`. Same logic as the DB trigger, minus
 *        the trip through SQLite's error reporting.
 *     2. DB trigger `messages_author_fk_check` (migration 005) —
 *        last-line-defence that fires for BOTH user and member kinds.
 *        The service translates the trigger's `RAISE(ABORT, ...)` into
 *        {@link AuthorTriggerError} so callers get a stable error class
 *        instead of a raw SQLite code.
 *
 *   We rely on the trigger exclusively for the `member` kind because
 *   pre-checking would require a synchronous `providers` lookup per
 *   append — extra round-trip, extra cache invalidation. The trigger
 *   already does the same check under the same transaction, and the
 *   error message it raises is stable text we can match on.
 */

import type { MessageAuthorKind } from '../../shared/message-types';

// ── Error hierarchy ────────────────────────────────────────────────────

/** Base class — `catch (e instanceof MessageError)` for discrimination. */
export class MessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MessageError';
  }
}

/**
 * Raised by `append()` when `authorKind='user'` but `authorId` is not
 * the literal string `'user'`. Mirrors the DB trigger but surfaces as
 * a stable JS class so IPC callers can handle it without string-matching
 * SQLite error messages.
 */
export class UserAuthorMismatchError extends MessageError {
  constructor(authorId: string) {
    super(
      `user author must use literal "user" (got "${authorId}"): ` +
        `authorKind='user' and authorId must match exactly`,
    );
    this.name = 'UserAuthorMismatchError';
  }
}

/**
 * Wrap-around for the `messages_author_fk_check` trigger RAISE. Fires
 * when `authorKind='member'` and `authorId` does not reference
 * `providers.id`. The service does NOT pre-check providers (see header)
 * — the trigger is the source of truth.
 */
export class AuthorTriggerError extends MessageError {
  constructor(authorKind: MessageAuthorKind, authorId: string, cause: string) {
    super(
      `author trigger rejected message (authorKind=${authorKind}, ` +
        `authorId="${authorId}"): ${cause}`,
    );
    this.name = 'AuthorTriggerError';
  }
}

/**
 * Raised by `search()` when both `channelId` and `projectId` are set.
 * Those two scopes are mutually exclusive: `channelId` implies a
 * specific channel, `projectId` implies "all channels in this project".
 * Mixing them would give contradictory signals so we refuse up-front.
 */
export class SearchScopeError extends MessageError {
  constructor() {
    super(
      'search scope: channelId and projectId are mutually exclusive — ' +
        'pass at most one',
    );
    this.name = 'SearchScopeError';
  }
}

/**
 * Raised when SQLite rejects an FTS5 `MATCH` query. Wraps the raw
 * `SQLITE_ERROR` so callers get a stable type to pattern-match on.
 * Preserves the underlying SQLite message as the cause's explanation.
 */
export class InvalidQueryError extends MessageError {
  constructor(query: string, reason: string) {
    super(`invalid FTS5 query "${query}": ${reason}`);
    this.name = 'InvalidQueryError';
  }
}

// ── SQLite error mapping ──────────────────────────────────────────────

interface SqliteErrorLike {
  code?: unknown;
  message?: unknown;
}

function asSqliteErr(err: unknown): SqliteErrorLike | null {
  if (!err || typeof err !== 'object') return null;
  return err as SqliteErrorLike;
}

/**
 * Matches the RAISE(ABORT, ...) emitted by `messages_author_fk_check`
 * in migration 005. better-sqlite3 surfaces trigger aborts with code
 * `SQLITE_CONSTRAINT_TRIGGER` and the RAISE message appended after a
 * colon. We match on the stable message prefix (text inside RAISE) so
 * the translation does not depend on SQLite's internal formatting.
 */
export function asAuthorTriggerError(err: unknown): string | null {
  const e = asSqliteErr(err);
  if (!e) return null;
  if (e.code !== 'SQLITE_CONSTRAINT_TRIGGER') return null;
  if (typeof e.message !== 'string') return null;
  // Two RAISE strings in the trigger — either one identifies an author
  // violation. Return the matched phrase so the wrapped error can
  // expose it to the caller.
  const memberPhrase =
    'messages.author_id must reference providers.id when author_kind=member';
  const userPhrase =
    'messages.author_id must be literal "user" when author_kind=user';
  if (e.message.includes(memberPhrase)) return memberPhrase;
  if (e.message.includes(userPhrase)) return userPhrase;
  return null;
}

/**
 * Matches SQLite's generic `SQLITE_ERROR` for a malformed FTS5 query.
 *
 * `SQLITE_ERROR` is SQLite's catch-all code — it fires for column typos,
 * missing tables, malformed SQL, AND malformed FTS5 `MATCH` queries.
 * Matching on the code alone would mis-wrap a developer-caused bug (e.g.
 * a future edit that fat-fingers a column) as `InvalidQueryError` and
 * mislead the caller into blaming the user's query string.
 *
 * To keep the wrapper targeted, we ALSO require the SQLite message text
 * to carry an FTS5-specific signal:
 *   - `fts5:` prefix               — FTS5 module's own error messages
 *   - `syntax error near`          — FTS5 query parser
 *   - `malformed MATCH expression` — SQLite's MATCH validator
 *   - `unterminated string`        — FTS5 parser on an unterminated
 *                                    phrase. Safe to match here because
 *                                    the query arrives as a BOUND
 *                                    parameter (see
 *                                    `message-repository.ts` — every
 *                                    `MATCH ?` uses a placeholder), so
 *                                    this message cannot be produced by
 *                                    a stray SQL-literal typo in our
 *                                    code; it must come from the FTS5
 *                                    query parser processing caller
 *                                    input.
 *
 * When none of those appear, the error bubbles up unwrapped so callers
 * (and tests) see the raw SQLite error — which is what you want for an
 * actual code bug.
 */
export function isFtsQueryError(err: unknown): boolean {
  const e = asSqliteErr(err);
  if (!e) return false;
  if (e.code !== 'SQLITE_ERROR') return false;
  if (typeof e.message !== 'string') return false;
  const msg = e.message;
  return (
    msg.includes('fts5:') ||
    msg.includes('syntax error near') ||
    msg.includes('malformed MATCH expression') ||
    msg.includes('unterminated string')
  );
}
