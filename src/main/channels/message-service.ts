/**
 * MessageService — append / list / search messages.
 *
 * Responsibilities (spec §7.5 + R2 Task 11):
 *   - `append(input)` inserts a message with a UUID `id` + `createdAt`
 *     timestamp, validates the `user` author literal, and emits a
 *     `'message'` event on the service's EventEmitter. The EventEmitter is
 *     the authoritative in-process broadcast and the stream-bridge sits on
 *     top of it: `streams/stream-bridge.ts` subscribes to `'message'` and
 *     forwards each message to the renderer as a typed stream event, as do
 *     the meeting dispatch and DM bridges in `bootstrap/event-bridges.ts`.
 *   - `listByChannel(channelId, opts)` — reverse-chronological pagination
 *     bounded by `limit` (default 50, max 200) and an optional `before`
 *     cursor (exclusive `createdAt` upper bound).
 *   - `search(query, scope)` — FTS5 `MATCH` with bm25 ranking. `scope`
 *     admits EITHER `channelId` OR `projectId` (mutually exclusive) OR
 *     neither (global search). Passing both is a programmer error and
 *     surfaces as {@link SearchScopeError}.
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
 *
 * Meta round-trip:
 *   `MessageMeta` is persisted as JSON in `messages.meta_json`. `null`
 *   round-trips as `null` on both sides. Any parse failure on read
 *   bubbles as an uncaught JSON.parse error — that would be a bug we
 *   WANT to surface (someone bypassed this service).
 *
 * Transactions:
 *   `append` and `appendNotices` share one write path (`appendRows`) that
 *   inserts inside one explicit transaction, together with the caller's
 *   hook. The FTS5 `ai` trigger fires in the same transaction so the index
 *   stays in sync for free.
 */

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  USER_AUTHOR_LITERAL as SHARED_USER_AUTHOR_LITERAL,
  type Message,
  type MessageAuthorKind,
  type MessageMeta,
  type MessageRole,
  type MessageSearchResult,
  type RecentMessage,
  type MessageViewer,
  type WhisperRecipientKind,
} from '../../shared/message-types';
import type { MessageSearchHit } from '../../shared/message-search-types';
import { tryGetLogger } from '../log/logger-accessor';
import { CHAT_USER_MESSAGE_MAX_CHARS } from '../../shared/chat-message-limits';
import { CHAT_RESPONSE_MAX_BYTES } from './chat-limits';
import { MessageRepository } from './message-repository';
import { whisperThreadSeqFor } from './whisper-append-rules';
import { WHISPER_THREAD_ROOT_SEQ } from './whisper-thread';

/** Row checks read whisper roots and sources regardless of who may see them. */
const OBSERVER_VIEWER: MessageViewer = { kind: 'observer' };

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
function asAuthorTriggerError(err: unknown): string | null {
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
function isFtsQueryError(err: unknown): boolean {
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

// ── Input shapes ──────────────────────────────────────────────────────

export interface AppendMessageInput {
  channelId: string;
  meetingId?: string | null;
  authorId: string;
  authorKind: MessageAuthorKind;
  role: MessageRole;
  content: string;
  meta?: MessageMeta | null;
}

/**
 * Main-only trusted identity. Never expose this shape over renderer IPC.
 *
 * A root whisper has no `replyToMessageId` (or null) and takes thread
 * position 1. A reply points at the thread's root and names its position
 * (2..CHAT_WHISPER_THREAD_MAX_MESSAGES); the position decides who may write
 * it (`whisper-thread.ts`).
 */
export type AppendWhisperInput = {
  channelId: string;
  authorId: string;
  recipientId: string;
  /** Who receives the whisper (migration 041); stored as `whisper_recipient_kind`. */
  recipientKind: WhisperRecipientKind;
  senderName: string;
  recipientName: string;
  sourceMessageId: string;
  content: string;
} & (
  | { replyToMessageId?: null; threadSeq?: undefined }
  | { replyToMessageId: string; threadSeq: number }
);

/**
 * A whisper the user sends to one AI in a chat room (spec 2026-10-18 7-1).
 * Main-only: the IPC layer resolves the room, recipient and name first.
 */
export interface AppendUserWhisperInput {
  channelId: string;
  recipientId: string;
  recipientName: string;
  content: string;
}

export interface ListByChannelInput {
  limit?: number;
  /** Exclusive upper bound on `createdAt` (newest-first cursor). */
  before?: number;
  /** Stable exclusive cursor scoped to the requested channel. */
  beforeMessageId?: string;
}

export interface SearchInput {
  /** Restrict search to a single channel. Mutually exclusive with `projectId`. */
  channelId?: string;
  /** Restrict search to all channels of a project. Mutually exclusive with `channelId`. */
  projectId?: string;
  /**
   * Every chat conversation (general, rooms, DMs) and nothing else
   * (spec 2026-10-01 R2-2). Mutually exclusive with the other two scopes.
   */
  chatsOnly?: boolean;
  limit?: number;
}

// ── Event typing ──────────────────────────────────────────────────────

/** Event name emitted on every successful `append()`. */
export const MESSAGE_EVENT = 'message' as const;

/**
 * Typed overlay on `EventEmitter` — callers still use the standard
 * `on`/`off` API but TypeScript checks the event name + listener shape.
 * Task 19 (stream-bridge) will replace this surface with an IPC-aware
 * broadcaster; until then the typed EventEmitter is the broadcast API.
 */
export interface MessageServiceEvents {
  message: (msg: Message) => void;
}

// ── Service ────────────────────────────────────────────────────────────

/**
 * Re-export of the shared author literal (see
 * `shared/message-types.ts`). Kept here so existing main-side imports
 * — `import { USER_AUTHOR_LITERAL } from '../channels/message-service'`
 * — continue to compile without churn.
 */
export const USER_AUTHOR_LITERAL = SHARED_USER_AUTHOR_LITERAL;

export class MessageService extends EventEmitter {
  constructor(
    private readonly repo: MessageRepository,
    private readonly roomGuard?: { assertAppendAllowed(channelId: string): void },
  ) {
    super();
  }

  /**
   * Append a message to a channel. Generates `id` + `createdAt` for the
   * caller and emits `'message'` with the saved row on success.
   *
   * Validation order (fail-fast on cheap checks first):
   *   1. `authorKind='user'` literal guard (service).
   *   2. Forward to INSERT; DB trigger enforces `member` FK invariant
   *      and also re-enforces (1) as last-line-defence.
   *
   * @throws {UserAuthorMismatchError} `authorKind='user'` but
   *   `authorId !== 'user'`.
   * @throws {AuthorTriggerError}      DB trigger rejected the row
   *   (typically `authorKind='member'` with an unknown `authorId`).
   *
   * `withinTransaction` runs in the same SQLite transaction as the INSERT
   * (a notice that ends a user-whisper reply call finishes its state there,
   * spec 2026-10-18 8-3), so either both writes land or neither does. The
   * `'message'` event goes out only after the transaction committed.
   */
  append(input: AppendMessageInput, withinTransaction?: (message: Message) => void): Message {
    const [message] = this.appendRows([input], {
      afterInsert: withinTransaction ? (saved) => withinTransaction(saved[0]) : undefined,
    });
    return message;
  }

  /**
   * Stores several observer notices together (spec 2026-10-20 7-8: one
   * invite notice per invited AI). The room guard and the author checks run
   * for every input first; then, in ONE SQLite transaction, `beforeInsert`
   * runs and the rows are inserted in order. A throw anywhere rolls back
   * `beforeInsert`'s writes and every row. A `'message'` event goes out for
   * each row, in order, only after the transaction committed.
   *
   * @throws {UserAuthorMismatchError} / {@link AuthorTriggerError} as `append`.
   */
  appendNotices(inputs: AppendMessageInput[], beforeInsert: () => void): Message[] {
    return this.appendRows(inputs, { beforeInsert });
  }

  /**
   * The one write path of `append` and `appendNotices`: validate every input,
   * insert the rows in one transaction (hooks inside it), translate the author
   * trigger error, log each row, then broadcast each row after commit.
   */
  private appendRows(
    inputs: AppendMessageInput[],
    hooks: { beforeInsert?: () => void; afterInsert?: (messages: Message[]) => void },
  ): Message[] {
    for (const input of inputs) {
      this.roomGuard?.assertAppendAllowed(input.channelId);
      // Literal guard — cheap, runs before we touch SQLite.
      if (input.authorKind === 'user' && input.authorId !== USER_AUTHOR_LITERAL) {
        throw new UserAuthorMismatchError(input.authorId);
      }
    }
    const messages: Message[] = inputs.map((input) => ({
      id: randomUUID(),
      channelId: input.channelId,
      meetingId: input.meetingId ?? null,
      authorId: input.authorId,
      authorKind: input.authorKind,
      role: input.role,
      content: input.content,
      meta: input.meta ?? null,
      createdAt: Date.now(),
      visibility: 'public',
    }));

    // The row being inserted when a trigger fires, for the error translation.
    const progress: { inserting: Message | null } = { inserting: null };
    try {
      this.repo.transaction(() => {
        hooks.beforeInsert?.();
        for (const message of messages) {
          progress.inserting = message;
          this.repo.insert(message);
        }
        progress.inserting = null;
        hooks.afterInsert?.(messages);
      });
    } catch (err) {
      const phrase = asAuthorTriggerError(err);
      const failed = progress.inserting;
      if (phrase !== null && failed !== null) {
        throw new AuthorTriggerError(failed.authorKind, failed.authorId, phrase);
      }
      throw err;
    }

    for (const message of messages) {
      // Dogfooding visibility (R12): a one-line breadcrumb every time a
      // message lands. Lets a dev tail `npm run dev` and confirm "the user
      // typed → IPC fired → row was inserted", separately from the
      // separate question of "did a meeting actually start". `info` keeps
      // it out of warn/error visual noise.
      tryGetLogger()?.info({
        component: 'message',
        action: 'append',
        result: 'success',
        metadata: {
          messageId: message.id,
          channelId: message.channelId,
          meetingId: message.meetingId,
          authorKind: message.authorKind,
          authorId: message.authorId,
          role: message.role,
          contentLength: typeof message.content === 'string' ? message.content.length : -1,
        },
      });
    }
    // Listener failures must not rewrite the contract of `append()`
    // ("row is saved, you get the Message back"); see `broadcast`.
    for (const message of messages) this.broadcast(message);
    return messages;
  }

  /**
   * Stores an AI-written whisper (AI -> AI, or AI -> the user). Cheap shape
   * checks run here; the thread and source rules live in
   * `whisper-append-rules.ts`, and the insert trigger repeats both.
   *
   * `withinTransaction` runs in the same SQLite transaction as the INSERT (an
   * AI's reply to a user whisper finishes its reply-call state there, spec
   * 2026-10-18 8-3), so either both writes land or neither does. The
   * `'message'` event goes out only after the transaction committed.
   */
  appendWhisper(input: AppendWhisperInput, withinTransaction?: (message: Message) => void): Message {
    this.roomGuard?.assertAppendAllowed(input.channelId);
    if (!input.authorId || !input.recipientId ||
        !input.senderName.trim() || !input.recipientName.trim() ||
        !input.content.trim() || Buffer.byteLength(input.content, 'utf8') > CHAT_RESPONSE_MAX_BYTES) {
      throw new Error('Invalid whisper');
    }
    const threadSeq = whisperThreadSeqFor(input, {
      get: (id) => this.repo.get(id, OBSERVER_VIEWER),
      hasWhisperThreadMessage: (rootId, seq) => this.repo.hasWhisperThreadMessage(rootId, seq),
    });
    const message: Message = {
      id: randomUUID(), channelId: input.channelId, meetingId: null,
      authorId: input.authorId, authorKind: 'member', role: 'assistant',
      content: input.content, meta: null, createdAt: Date.now(),
      visibility: 'whisper',
      whisper: { recipientId: input.recipientId, recipientKind: input.recipientKind, senderName: input.senderName,
        recipientName: input.recipientName, sourceMessageId: input.sourceMessageId,
        replyToMessageId: input.replyToMessageId ?? null, threadSeq },
    };
    if (withinTransaction) {
      this.repo.transaction(() => {
        this.repo.insert(message);
        withinTransaction(message);
      });
    } else {
      this.repo.insert(message);
    }
    this.broadcast(message);
    return message;
  }

  /**
   * Stores a whisper the user sends to one AI in a chat room (spec
   * 2026-10-18 7-1, case B of migration 041): thread position 1 whose
   * source is the row itself. The user side name stores the fixed literal
   * `user`, never a sentence (CLAUDE.md rule 5).
   *
   * `withinTransaction` runs in the same SQLite transaction as the INSERT
   * (the caller records the reply call state there), so either both writes
   * land or neither does. The `'message'` event goes out only after the
   * transaction committed.
   */
  appendUserWhisper(input: AppendUserWhisperInput, withinTransaction?: (message: Message) => void): Message {
    this.roomGuard?.assertAppendAllowed(input.channelId);
    if (!input.recipientId || input.recipientId === USER_AUTHOR_LITERAL || !input.recipientName.trim() ||
        !input.content.trim() || input.content.length > CHAT_USER_MESSAGE_MAX_CHARS) {
      throw new Error('Invalid whisper');
    }
    const id = randomUUID();
    const message: Message = {
      id, channelId: input.channelId, meetingId: null,
      authorId: USER_AUTHOR_LITERAL, authorKind: 'user', role: 'user',
      content: input.content, meta: null, createdAt: Date.now(),
      visibility: 'whisper',
      whisper: { recipientId: input.recipientId, recipientKind: 'member', senderName: USER_AUTHOR_LITERAL,
        recipientName: input.recipientName, sourceMessageId: id, replyToMessageId: null,
        threadSeq: WHISPER_THREAD_ROOT_SEQ },
    };
    this.repo.transaction(() => {
      this.repo.insert(message);
      withinTransaction?.(message);
    });
    tryGetLogger()?.info({
      component: 'message',
      action: 'append-user-whisper',
      result: 'success',
      metadata: { messageId: message.id, channelId: message.channelId, contentLength: message.content.length },
    });
    this.broadcast(message);
    return message;
  }

  /**
   * Emit is strictly a broadcast: the row is already saved, so a failing
   * listener must not turn a successful append into a thrown error. The
   * failure is logged so the listener bug stays observable.
   */
  private broadcast(message: Message): void {
    try {
      this.emit(MESSAGE_EVENT, message);
    } catch (err) {
      tryGetLogger()?.error({
        component: 'message-service',
        action: 'listener-error',
        result: 'failure',
        metadata: {
          messageId: message.id,
          channelId: message.channelId,
          error: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  /**
   * Lists messages in a channel newest-first. Both parameters are
   * forwarded to the repository verbatim (which clamps `limit`).
   */
  listByChannel(channelId: string, opts: ListByChannelInput = {}, viewer?: MessageViewer): Message[] {
    return this.repo.listByChannel(channelId, opts, viewer);
  }

  /**
   * FTS5 search scoped to a channel, a project, or globally. Caller must
   * pass AT MOST ONE of `channelId` / `projectId`; combining the two is
   * programmer error ({@link SearchScopeError}).
   *
   * Query syntax is FTS5 native (quoted phrases, AND/OR/NOT, prefix `*`,
   * column filters). SQLite syntax errors are wrapped as
   * {@link InvalidQueryError}.
   */
  search(query: string, opts: SearchInput = {}, viewer?: MessageViewer): MessageSearchResult[] {
    if (opts.channelId !== undefined && opts.projectId !== undefined) {
      throw new SearchScopeError();
    }

    try {
      return this.repo.search(query, opts, viewer);
    } catch (err) {
      if (isFtsQueryError(err)) {
        const msg =
          err instanceof Error ? err.message : String(err);
        throw new InvalidQueryError(query, msg);
      }
      throw err;
    }
  }

  /**
   * R10-Task2: `search()` 와 동일한 scope/limit 규칙을 공유하되, UI 가
   * 한 번에 렌더할 수 있도록 FTS5 snippet + channel/project 이름을 포함한
   * `MessageSearchHit[]` 를 반환한다. `MessageSearchView` 가 이 메서드를
   * 호출하고, `search()` 는 내부 로직(예: SSM 가 "이전 메시지 찾기" 등) 이
   * 유지하는 경량 경로로 남긴다.
   */
  searchWithContext(query: string, opts: SearchInput = {}, viewer?: MessageViewer): MessageSearchHit[] {
    const scopes = [opts.channelId !== undefined, opts.projectId !== undefined, opts.chatsOnly === true];
    if (scopes.filter(Boolean).length > 1) {
      throw new SearchScopeError();
    }
    try {
      return this.repo.searchWithContext(query, opts, viewer);
    } catch (err) {
      if (isFtsQueryError(err)) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new InvalidQueryError(query, msg);
      }
      throw err;
    }
  }

  /**
   * R4 dashboard RecentWidget accessor — last N messages across ALL
   * channels, with channel name + sender label joined at the SQL layer.
   * Delegates to the repository; the limit clamp lives there.
   */
  listRecent(limit?: number): RecentMessage[] {
    return this.repo.listRecent(limit);
  }

  // ── typed EventEmitter overloads ───────────────────────────────────

  on<E extends keyof MessageServiceEvents>(
    event: E,
    listener: MessageServiceEvents[E],
  ): this;
  on(event: string | symbol, listener: (...args: unknown[]) => void): this;
  on(
    event: string | symbol,
    listener: (...args: unknown[]) => void,
  ): this {
    return super.on(event, listener);
  }

  off<E extends keyof MessageServiceEvents>(
    event: E,
    listener: MessageServiceEvents[E],
  ): this;
  off(event: string | symbol, listener: (...args: unknown[]) => void): this;
  off(
    event: string | symbol,
    listener: (...args: unknown[]) => void,
  ): this {
    return super.off(event, listener);
  }

  emit<E extends keyof MessageServiceEvents>(
    event: E,
    ...args: Parameters<MessageServiceEvents[E]>
  ): boolean;
  emit(event: string | symbol, ...args: unknown[]): boolean;
  emit(event: string | symbol, ...args: unknown[]): boolean {
    return super.emit(event, ...args);
  }
}
