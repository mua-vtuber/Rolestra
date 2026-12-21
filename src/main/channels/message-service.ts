/**
 * MessageService — append / list / search messages.
 *
 * Responsibilities (spec §7.5 + R2 Task 11):
 *   - `append(input)` inserts a message with a UUID `id` + `createdAt`
 *     timestamp, validates the `user` author literal, and emits a
 *     `'message'` event on the service's EventEmitter. The EventEmitter is
 *     the authoritative in-process broadcast and the stream-bridge sits on
 *     top of it: `streams/stream-bridge.ts` subscribes to `'message'` and
 *     forwards each message to the renderer as a typed stream event, and
 *     `bootstrap/chat-event-bridges.ts` hands chat room rows to the room
 *     responder.
 *   - `listByChannel(channelId, opts)` — reverse-chronological pagination
 *     bounded by `limit` (default 50, max 200) and an optional `before`
 *     cursor (exclusive `createdAt` upper bound).
 *   - `search(query, scope)` — FTS5 `MATCH` with bm25 ranking. `scope`
 *     admits EITHER `channelId` OR `projectId` (mutually exclusive) OR
 *     neither (global search). Passing both is a programmer error and
 *     surfaces as {@link SearchScopeError}.
 *
 * Author identity (spec CB-8): a service-layer guard for the `user`
 *   literal plus the `messages_author_fk_check` trigger; see
 *   `message-errors.ts` for both lines of defence.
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
  type MessageSearchResult,
  type RecentMessage,
  type MessageViewer,
} from '../../shared/message-types';
import type { MessageSearchHit } from '../../shared/message-search-types';
import { tryGetLogger } from '../log/logger-accessor';
import {
  AuthorTriggerError, InvalidQueryError, SearchScopeError, UserAuthorMismatchError,
  asAuthorTriggerError, isFtsQueryError,
} from './message-errors';
import type {
  AppendMessageInput, AppendUserWhisperInput, AppendWhisperInput, ListByChannelInput, SearchInput,
} from './message-service-types';
import { MessageRepository, type SearchViewer } from './message-repository';
import { buildAiWhisperRow, buildUserWhisperRow } from './message-whisper-rows';

export {
  AuthorTriggerError, InvalidQueryError, MessageError, SearchScopeError, UserAuthorMismatchError,
} from './message-errors';
export type {
  AppendMessageInput, AppendUserWhisperInput, AppendWhisperInput, ListByChannelInput, SearchInput,
} from './message-service-types';

/**
 * Internal integrity lookup viewer (spec 2026-12-10 §3-3): used solely to
 * resolve whisper roots/sources and round source rows inside main. Never
 * returned to a screen, summary or stream.
 */
const INTERNAL_INTEGRITY_VIEWER: MessageViewer = { kind: 'observer' };

// ── Event typing ──────────────────────────────────────────────────────

/** Event name emitted on every successful `append()`. */
export const MESSAGE_EVENT = 'message' as const;

/**
 * Typed overlay on `EventEmitter` — callers still use the standard
 * `on`/`off` API but TypeScript checks the event name + listener shape.
 * The typed EventEmitter is the in-process broadcast API.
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
    const message = buildAiWhisperRow(input, {
      get: (id) => this.repo.get(id, INTERNAL_INTEGRITY_VIEWER),
      hasWhisperThreadMessage: (rootId, seq) => this.repo.hasWhisperThreadMessage(rootId, seq),
    });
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
    const message = buildUserWhisperRow(input);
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
   * Internal integrity lookup by id (never sent to screens or streams). Finds
   * hidden round-source rows such as `round_advanced` (plan D-1).
   */
  get(id: string): Message | null {
    return this.repo.get(id, INTERNAL_INTEGRITY_VIEWER);
  }

  /**
   * Lists messages in a channel newest-first. Both parameters are
   * forwarded to the repository verbatim (which clamps `limit`).
   */
  listByChannel(channelId: string, opts: ListByChannelInput, viewer: MessageViewer): Message[] {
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
  search(query: string, opts: SearchInput, viewer: SearchViewer): MessageSearchResult[] {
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
   * 호출하고, `search()` 는 snippet 없는 경량 경로로 남는다.
   */
  searchWithContext(query: string, opts: SearchInput, viewer: SearchViewer): MessageSearchHit[] {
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
   * Last N messages across ALL channels, with channel name + sender label
   * joined at the SQL layer (written for the removed R4 dashboard widget).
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
