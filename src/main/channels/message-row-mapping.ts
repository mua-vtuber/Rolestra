/**
 * Row shapes of the `messages` table and their mapping to the shared
 * `Message` types (split out of `message-repository.ts`), plus the limit
 * clamp every list and search query shares.
 */

import type {
  Message,
  MessageAuthorKind,
  MessageMeta,
  MessageRole,
  MessageSearchResult,
} from '../../shared/message-types';
import type { MessageSearchHit } from '../../shared/message-search-types';
import { storedWhisperDetails, type StoredWhisperColumns } from './whisper-row';

/** Snake-case row shape as returned by better-sqlite3. */
export interface MessageRow extends StoredWhisperColumns {
  id: string;
  channel_id: string;
  meeting_id: string | null;
  author_id: string;
  author_kind: MessageAuthorKind;
  role: MessageRole;
  content: string;
  meta_json: string | null;
  created_at: number;
  visibility: 'public' | 'whisper';
}

/** Row shape for the search query that joins `bm25()` as `rank`. */
export interface MessageSearchRow extends MessageRow {
  rank: number;
}

function parseMeta(raw: string | null): MessageMeta | null {
  if (raw === null) return null;
  // Triggers or manual inserts could put malformed JSON here, but migration
  // 005 has no default and the service always writes via JSON.stringify, so
  // a parse failure is a bug worth surfacing loudly.
  return JSON.parse(raw) as MessageMeta;
}

export function rowToMessage(row: MessageRow): Message {
  const whisper = row.visibility === 'whisper' ? storedWhisperDetails(row) : undefined;
  return {
    id: row.id,
    channelId: row.channel_id,
    meetingId: row.meeting_id,
    authorId: row.author_id,
    authorKind: row.author_kind,
    role: row.role,
    content: row.content,
    meta: parseMeta(row.meta_json),
    createdAt: row.created_at,
    visibility: row.visibility,
    ...(whisper ? { whisper } : {}),
  };
}

export function rowToSearchResult(row: MessageSearchRow): MessageSearchResult {
  return { ...rowToMessage(row), rank: row.rank };
}

/** Row shape for `searchWithContext` — adds snippet + channel/project names. */
export interface MessageSearchHitRow extends MessageSearchRow {
  snippet: string;
  channel_name: string;
  project_name: string | null;
}

export function rowToSearchHit(row: MessageSearchHitRow): MessageSearchHit {
  return {
    ...rowToSearchResult(row),
    snippet: row.snippet,
    channelName: row.channel_name,
    projectName: row.project_name,
  };
}

/**
 * Clamps an optional user-supplied limit to `[1, max]`, falling back to
 * `defaultValue` when the caller omits it. Centralised so both list and
 * search share the exact same semantics (non-integer / negative /
 * oversized values all collapse to a safe number).
 */
export function clampLimit(
  raw: number | undefined,
  defaultValue: number,
  max: number,
): number {
  if (raw === undefined) return defaultValue;
  if (!Number.isFinite(raw)) return defaultValue;
  const n = Math.floor(raw);
  if (n < 1) return 1;
  if (n > max) return max;
  return n;
}
