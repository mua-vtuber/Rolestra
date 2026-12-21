/**
 * Single runtime definition of which stored message rows may act as a round
 * source (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §5-5).
 *
 * Shared by the claim SQL (`chat-whisper-round-repository.ts`), the whisper
 * append rules (`whisper-append-rules.ts`), and `RoundTrigger.startRound`.
 * Migration 046 mirrors the same SQL as literals inside its trigger;
 * `migration-046-participant-spectator-mode.test.ts` verifies that SQL,
 * runtime and trigger agree on every row shape.
 */
import {
  CHAT_NARRATION_CODE,
  CHAT_ROUND_ADVANCED_CODE,
  CHAT_VOTE_RESULT_CODE,
  USER_AUTHOR_LITERAL,
} from '../../shared/message-types';

export const ROUND_SOURCE_SYSTEM_CODES = [
  CHAT_ROUND_ADVANCED_CODE,
  CHAT_NARRATION_CODE,
  CHAT_VOTE_RESULT_CODE,
] as const;
export type RoundSourceSystemCode = (typeof ROUND_SOURCE_SYSTEM_CODES)[number];

/** Paired meta key required on each allowed system round source row. */
export const ROUND_SOURCE_SYSTEM_META_KEYS: Record<RoundSourceSystemCode, string> = {
  [CHAT_ROUND_ADVANCED_CODE]: 'chatRoundAdvanced',
  [CHAT_NARRATION_CODE]: 'chatNarration',
  [CHAT_VOTE_RESULT_CODE]: 'chatVoteResult',
};

export interface RoundSourceRowShape {
  role: string;
  authorKind: string;
  authorId: string;
  visibility: string;
  content: string;
  meta: Record<string, unknown> | null;
}

/** SQL predicate checking whether `alias` is a valid round source row (caller checks `channel_id`). */
export function roundSourceSql(alias: string): string {
  const systemClauses = ROUND_SOURCE_SYSTEM_CODES
    .map((code) => `(${alias}.content = '${code}' AND json_extract(${alias}.meta_json, '$.${ROUND_SOURCE_SYSTEM_META_KEYS[code]}') IS NOT NULL)`)
    .join(' OR ');
  return `((${alias}.author_kind = '${USER_AUTHOR_LITERAL}' AND ${alias}.role = '${USER_AUTHOR_LITERAL}' AND ${alias}.visibility = 'public')` +
    ` OR (${alias}.role = 'system' AND ${alias}.author_kind = 'system' AND ${alias}.author_id = 'system'` +
    ` AND ${alias}.visibility = 'public' AND json_valid(${alias}.meta_json) AND (${systemClauses})))`;
}

function isRoundSourceSystemCode(value: string): value is RoundSourceSystemCode {
  return (ROUND_SOURCE_SYSTEM_CODES as readonly string[]).includes(value);
}

/** Runtime check matching {@link roundSourceSql} and migration 046's trigger. */
export function isRoundSourceRow(row: RoundSourceRowShape): boolean {
  if (row.authorKind === USER_AUTHOR_LITERAL && row.role === USER_AUTHOR_LITERAL && row.visibility === 'public') {
    return true;
  }
  if (row.role !== 'system' || row.authorKind !== 'system' || row.authorId !== 'system' || row.visibility !== 'public') {
    return false;
  }
  if (!isRoundSourceSystemCode(row.content) || row.meta === null) return false;
  const metaKey = ROUND_SOURCE_SYSTEM_META_KEYS[row.content];
  return row.meta[metaKey] !== undefined && row.meta[metaKey] !== null;
}
