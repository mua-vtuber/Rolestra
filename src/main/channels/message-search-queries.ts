/**
 * Full-text search over `messages_fts` (split out of `message-repository.ts`,
 * whose `search` / `searchWithContext` delegate here).
 *
 * FTS5 semantics — `rank` / `bm25` sign convention:
 *   The project sticks with `bm25(messages_fts)` (explicit call) rather
 *   than the virtual `rank` column. SQLite's `bm25()` returns NEGATIVE
 *   doubles where **more negative ⇒ better match**. That is, the ordering
 *   "most relevant first" is `ORDER BY bm25(messages_fts) ASC` (ascending
 *   on the negative number is "smaller ⇒ better"). This matches the
 *   comment on `MessageSearchResult.rank` in shared/message-types.ts
 *   ("작을수록 정밀, bm25 음수값"). Do not mix the two conventions — this
 *   module is the only place the ordering clause is written.
 *
 * Malformed FTS5 `MATCH` queries surface as `SQLITE_ERROR`; the service
 * wraps them as `InvalidQueryError`.
 */

import type Database from 'better-sqlite3';
import type { MessageSearchResult, MessageViewer } from '../../shared/message-types';
import { MESSAGE_SEARCH_SNIPPET_CONTEXT, type MessageSearchHit } from '../../shared/message-search-types';
import {
  clampLimit, rowToSearchHit, rowToSearchResult, type MessageSearchHitRow, type MessageSearchRow,
} from './message-row-mapping';
import {
  messageVisibilitySql,
  screenVisibilitySql,
  userPlayerSearchExclusionSql,
} from './message-visibility';

/** Multi-room search grouping by screen viewer kind (spec 2026-12-10 §3-3). */
export interface ScreenViewerGroups {
  observer: string[];
  userPlayer: string[];
}

export type SearchViewer = MessageViewer | ScreenViewerGroups;

export function groupScreenViewers(map: Map<string, MessageViewer>): ScreenViewerGroups {
  const observer: string[] = [];
  const userPlayer: string[] = [];
  for (const [channelId, viewer] of map.entries()) {
    if (viewer.kind === 'observer') observer.push(channelId);
    else if (viewer.kind === 'user-player') userPlayer.push(channelId);
    else throw new Error(`groupScreenViewers requires screen viewers only, got ${viewer.kind} for ${channelId}`);
  }
  return { observer, userPlayer };
}

function isScreenViewerGroups(viewer: SearchViewer): viewer is ScreenViewerGroups {
  return 'observer' in viewer && 'userPlayer' in viewer;
}

interface SearchVisibilitySql {
  predicate: string;
  params: string[];
  empty: boolean;
}

function buildSearchVisibilitySql(alias: string, viewer: SearchViewer): SearchVisibilitySql {
  if (isScreenViewerGroups(viewer)) {
    const branches: string[] = [];
    const params: string[] = [];
    if (viewer.observer.length > 0) {
      const placeholders = viewer.observer.map(() => '?').join(', ');
      const vis = screenVisibilitySql(alias, 'observer');
      branches.push(`(${alias}.channel_id IN (${placeholders}) AND ${vis.predicate})`);
      params.push(...viewer.observer, ...vis.params);
    }
    if (viewer.userPlayer.length > 0) {
      const placeholders = viewer.userPlayer.map(() => '?').join(', ');
      const vis = screenVisibilitySql(alias, 'user-player');
      branches.push(
        `(${alias}.channel_id IN (${placeholders}) AND ${vis.predicate} AND ${userPlayerSearchExclusionSql(alias)})`,
      );
      params.push(...viewer.userPlayer, ...vis.params);
    }
    if (branches.length === 0) return { predicate: '0 = 1', params: [], empty: true };
    return { predicate: `(${branches.join(' OR ')})`, params, empty: false };
  }
  const vis = messageVisibilitySql(alias, viewer);
  if (viewer.kind === 'user-player') {
    return {
      predicate: `(${vis.predicate} AND ${userPlayerSearchExclusionSql(alias)})`,
      params: vis.params,
      empty: false,
    };
  }
  return { predicate: vis.predicate, params: vis.params, empty: false };
}

/**
 * Code-only pass and shared-vote notices are not searchable conversation
 * text. They still appear in the channel list and model input. Applied to every
 * search query next to the visibility policy.
 */
const SEARCHABLE_ROW_SQL = `NOT (m.author_kind = 'user' AND (
  json_extract(m.meta_json, '$.chatPass') IS NOT NULL OR json_extract(m.meta_json, '$.chatVoteResult') IS NOT NULL))`;

/**
 * A conversation of the chat app (alias `c` = channels): a projectless chat
 * room. Legacy DMs, legacy general-channel rows and work-era project
 * channels stay out of chat search, before the result limit is applied.
 */
const CHAT_CHANNEL_SQL = `(c.project_id IS NULL AND c.kind = 'user' AND
  EXISTS (SELECT 1 FROM chat_rooms r WHERE r.channel_id = c.id))`;

export const MESSAGE_SEARCH_MAX_LIMIT = 100;
export const MESSAGE_SEARCH_DEFAULT_LIMIT = 30;

export interface SearchOptions {
  channelId?: string;
  projectId?: string;
  /** Only current chat conversations: projectless rooms (`CHAT_CHANNEL_SQL`). */
  chatsOnly?: boolean;
  /** Maximum rows to return. Clamped to `[1, MESSAGE_SEARCH_MAX_LIMIT]`. */
  limit?: number;
}

/**
 * Full-text searches messages via FTS5 `MATCH`. See the file header for
 * the bm25 sign convention.
 *
 * Scope filters:
 *   - `channelId` only      → `m.channel_id = ?`
 *   - `projectId` only      → JOIN `channels` and filter `c.project_id = ?`
 *   - neither               → global search
 *
 * Callers of the service layer guarantee `channelId` and `projectId`
 * are mutually exclusive; the repository does not re-check.
 *
 * The FTS5 query is passed verbatim to SQLite so callers can use the
 * full FTS5 syntax (quoted phrases, AND/OR/NOT, `foo*` prefix, column
 * filters). Syntax errors surface as `SQLITE_ERROR` and are translated
 * to `InvalidQueryError` by the service.
 */
export function searchMessages(
  db: Database.Database, query: string, opts: SearchOptions, viewer: SearchViewer,
): MessageSearchResult[] {
  const visibility = buildSearchVisibilitySql('m', viewer);
  if (visibility.empty) return [];
  const limit = clampLimit(
    opts.limit,
    MESSAGE_SEARCH_DEFAULT_LIMIT,
    MESSAGE_SEARCH_MAX_LIMIT,
  );

  // Channel scope — single JOIN, index on `messages(channel_id, ...)`.
  if (opts.channelId !== undefined) {
    const rows = db
      .prepare(
        `SELECT m.*,
                bm25(messages_fts) AS rank
         FROM messages m
         JOIN messages_fts ON m.rowid = messages_fts.rowid
         WHERE messages_fts MATCH ?
           AND m.channel_id = ?
           AND ${visibility.predicate}
           AND ${SEARCHABLE_ROW_SQL}
         ORDER BY rank ASC
         LIMIT ?`,
      )
      .all(query, opts.channelId, ...visibility.params, limit) as MessageSearchRow[];
    return rows.map(rowToSearchResult);
  }

  // Project scope — join `channels` so we can filter by `project_id`.
  if (opts.projectId !== undefined) {
    const rows = db
      .prepare(
        `SELECT m.*,
                bm25(messages_fts) AS rank
         FROM messages m
         JOIN messages_fts ON m.rowid = messages_fts.rowid
         JOIN channels c ON m.channel_id = c.id
         WHERE messages_fts MATCH ?
           AND c.project_id = ?
           AND ${visibility.predicate}
           AND ${SEARCHABLE_ROW_SQL}
         ORDER BY rank ASC
         LIMIT ?`,
      )
      .all(query, opts.projectId, ...visibility.params, limit) as MessageSearchRow[];
    return rows.map(rowToSearchResult);
  }

  // Global search — no scope filter.
  const rows = db
    .prepare(
      `SELECT m.*,
              bm25(messages_fts) AS rank
       FROM messages m
       JOIN messages_fts ON m.rowid = messages_fts.rowid
       WHERE messages_fts MATCH ?
         AND ${visibility.predicate}
         AND ${SEARCHABLE_ROW_SQL}
       ORDER BY rank ASC
       LIMIT ?`,
    )
    .all(query, ...visibility.params, limit) as MessageSearchRow[];
  return rows.map(rowToSearchResult);
}

/**
 * R10-Task2: `search()` 확장판 — JOIN 으로 channel 이름 / project 이름을
 * 가져오고, FTS5 `snippet()` 로 `<mark>` 가 삽입된 짧은 문맥을 함께 반환한다.
 *
 * `snippet()` 인수 요약:
 *   - column_idx=0 → `messages_fts.content` 단일 컬럼 인덱스.
 *   - start_tag=`<mark>` / end_tag=`</mark>` → UI 가 CSS 로 하이라이트.
 *   - ellipsis=`…` → 잘린 경우 양 끝 표시.
 *   - tokens=MESSAGE_SEARCH_SNIPPET_CONTEXT → 매치 양쪽 토큰 수.
 *
 * LEFT JOIN projects 를 쓰는 이유: 채팅방은 project_id 가 NULL 이라서
 * INNER JOIN 이면 결과에서 빠진다. 채팅방 행은 project_name=null 로 내려간다.
 */
export function searchMessagesWithContext(
  db: Database.Database, query: string, opts: SearchOptions, viewer: SearchViewer,
): MessageSearchHit[] {
  const visibility = buildSearchVisibilitySql('m', viewer);
  if (visibility.empty) return [];
  const limit = clampLimit(
    opts.limit,
    MESSAGE_SEARCH_DEFAULT_LIMIT,
    MESSAGE_SEARCH_MAX_LIMIT,
  );
  const snippetCtx = MESSAGE_SEARCH_SNIPPET_CONTEXT;

  const projection = `
    SELECT m.*,
           bm25(messages_fts) AS rank,
           snippet(messages_fts, 0, '<mark>', '</mark>', '…', ${snippetCtx}) AS snippet,
           c.name AS channel_name,
           p.name AS project_name
  `;
  const joins = `
    FROM messages m
    JOIN messages_fts ON m.rowid = messages_fts.rowid
    JOIN channels c ON m.channel_id = c.id
    LEFT JOIN projects p ON c.project_id = p.id
  `;

  if (opts.channelId !== undefined) {
    const rows = db
      .prepare(
        `${projection} ${joins}
         WHERE messages_fts MATCH ?
           AND m.channel_id = ?
           AND ${visibility.predicate}
           AND ${SEARCHABLE_ROW_SQL}
         ORDER BY rank ASC
         LIMIT ?`,
      )
      .all(query, opts.channelId, ...visibility.params, limit) as MessageSearchHitRow[];
    return rows.map(rowToSearchHit);
  }

  if (opts.chatsOnly === true) {
    const rows = db
      .prepare(
        `${projection} ${joins}
         WHERE messages_fts MATCH ?
           AND ${CHAT_CHANNEL_SQL}
           AND ${visibility.predicate}
           AND ${SEARCHABLE_ROW_SQL}
         ORDER BY rank ASC
         LIMIT ?`,
      )
      .all(query, ...visibility.params, limit) as MessageSearchHitRow[];
    return rows.map(rowToSearchHit);
  }

  if (opts.projectId !== undefined) {
    const rows = db
      .prepare(
        `${projection} ${joins}
         WHERE messages_fts MATCH ?
           AND c.project_id = ?
           AND ${visibility.predicate}
           AND ${SEARCHABLE_ROW_SQL}
         ORDER BY rank ASC
         LIMIT ?`,
      )
      .all(query, opts.projectId, ...visibility.params, limit) as MessageSearchHitRow[];
    return rows.map(rowToSearchHit);
  }

  const rows = db
    .prepare(
      `${projection} ${joins}
       WHERE messages_fts MATCH ?
         AND ${visibility.predicate}
         AND ${SEARCHABLE_ROW_SQL}
       ORDER BY rank ASC
       LIMIT ?`,
    )
    .all(query, ...visibility.params, limit) as MessageSearchHitRow[];
  return rows.map(rowToSearchHit);
}
