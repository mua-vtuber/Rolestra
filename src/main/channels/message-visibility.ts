/**
 * Single message visibility policy shared by SQL queries and live streams.
 *
 * Allowed off-screen viewers (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §3-3):
 *   1. `INTERNAL_INTEGRITY_VIEWER` (`message-service.ts`) — whisper source/thread & round source checks only.
 *   2. Model viewers (`provider`, `member-public`, `public`) — AI history, CLI recovery and vote context.
 *   3. Game-internal viewers defined by a game spec (e.g. Mafia phase/role state).
 * Every screen read (lists, search, summaries, live stream) must pick `observer` or `user-player` via `screen-viewer.ts`.
 */
import {
  CHAT_AUTO_RUN_STOPPED_CODE,
  CHAT_MEMBER_INVITED_CODE,
  CHAT_NARRATION_CODE,
  CHAT_ROUND_ADVANCED_CODE,
  CHAT_ROUND_SILENCE_CODE,
  CHAT_SEAT_CHANGED_CODE,
  CHAT_TURN_FAILED_NEUTRAL_CODE,
  CHAT_VOTE_RESULT_CODE,
  USER_AUTHOR_LITERAL,
  type MessageMeta,
  type MessageViewer,
} from '../../shared/message-types';

export const PUBLIC_MESSAGE_VIEWER: MessageViewer = { kind: 'public' };

/** System rows that never appear on any screen (observer or user-player). */
export const SCREEN_HIDDEN_SYSTEM_CODES = [CHAT_ROUND_ADVANCED_CODE] as const;

/** System row codes visible to a `user-player` screen viewer (paired with their meta key below). */
export const USER_PLAYER_SYSTEM_CODES = [
  CHAT_MEMBER_INVITED_CODE,
  CHAT_SEAT_CHANGED_CODE,
  CHAT_NARRATION_CODE,
  CHAT_ROUND_SILENCE_CODE,
  CHAT_AUTO_RUN_STOPPED_CODE,
  'user_whisper_passed',
  CHAT_VOTE_RESULT_CODE,
] as const;

interface UserPlayerSystemRule {
  code: (typeof USER_PLAYER_SYSTEM_CODES)[number];
  metaKey: keyof MessageMeta;
  silenceCode?: boolean;
}

const USER_PLAYER_RULE: readonly UserPlayerSystemRule[] = [
  { code: CHAT_MEMBER_INVITED_CODE, metaKey: 'chatMemberInvited' },
  { code: CHAT_SEAT_CHANGED_CODE, metaKey: 'chatSeatChanged' },
  { code: CHAT_NARRATION_CODE, metaKey: 'chatNarration' },
  { code: CHAT_ROUND_SILENCE_CODE, metaKey: 'chatSilence', silenceCode: true },
  { code: CHAT_AUTO_RUN_STOPPED_CODE, metaKey: 'chatAutoRunStopped' },
  { code: 'user_whisper_passed', metaKey: 'chatSilence', silenceCode: true },
  { code: CHAT_VOTE_RESULT_CODE, metaKey: 'chatVoteResult' },
];

/** Row shape checked by {@link isRowVisibleTo} (shared by list rows and live stream rows). */
export interface VisibilityRow {
  role: string;
  authorKind: string;
  authorId: string;
  visibility: string;
  whisperRecipientKind: string | null;
  content: string;
  meta: MessageMeta | null;
}

interface SqlPolicy { predicate: string; params: string[] }

function screenHiddenSql(alias: string): string {
  const codes = SCREEN_HIDDEN_SYSTEM_CODES.map((code) => `'${code}'`).join(', ');
  return `NOT (${alias}.role = 'system' AND ${alias}.content IN (${codes}))`;
}

function userPlayerRuleSql(alias: string): string {
  return USER_PLAYER_RULE.map((rule) => (
    rule.silenceCode
      ? `(${alias}.content = '${rule.code}' AND json_extract(${alias}.meta_json, '$.${String(rule.metaKey)}.code') = '${rule.code}')`
      : `(${alias}.content = '${rule.code}' AND json_extract(${alias}.meta_json, '$.${String(rule.metaKey)}') IS NOT NULL)`
  )).join(' OR ');
}

/**
 * Stored system rows are written for the human observer. No model-facing
 * viewer receives them: CLI initial, delta and recovery input, API history,
 * vote context and model search all read through {@link messageVisibilitySql},
 * so the filter runs in SQL before LIMIT, cursors and search snippets.
 *
 * - Chat notices — failures (`meta.chatError`) and silences
 *   (`meta.chatSilence`, `OBSERVER_NOTICE_META_KEYS`). Hiding silence keeps a
 *   whisper-only turn indistinguishable from a silent one for third AIs.
 * - Legacy pre-pivot system rows (spec 2026-09-29 §C). They were never chat
 *   content: the old responder's `응답 실패: <error>` lines carry provider
 *   error text (command paths, model names), and meeting notices such as
 *   `meeting.turnSkipped|<name>|<reason>` carry old registration names. In
 *   a shared conversation every AI would read another AI's failure line, which
 *   tells it what that participant runs on.
 *
 * One narrow exception (spec 2026-10-22 user-nickname 7-2): the invite notice
 * — a system-authored row whose content is exactly `member_invited` and whose
 * meta names the invited AI's display name. Models read it as a join line
 * (`memberJoinedModelLine`, display name only). The join boundary and the
 * audience rules still apply to it; every other system row stays out, and a
 * legacy row can never match (the code was introduced with migration 042).
 *
 * Model-facing turn hints are never stored; callers add them per call.
 */
/** System row codes visible to models (paired with their meta key below, spec 2026-12-10 §4-3). */
export const MODEL_VISIBLE_SYSTEM_CODES = [
  CHAT_MEMBER_INVITED_CODE,
  CHAT_SEAT_CHANGED_CODE,
  CHAT_NARRATION_CODE,
  CHAT_VOTE_RESULT_CODE,
] as const;
export type ModelVisibleSystemCode = (typeof MODEL_VISIBLE_SYSTEM_CODES)[number];

export const MODEL_VISIBLE_SYSTEM_META_KEYS: Record<ModelVisibleSystemCode, keyof MessageMeta> = {
  member_invited: 'chatMemberInvited',
  seat_changed: 'chatSeatChanged',
  narration: 'chatNarration',
  vote_result: 'chatVoteResult',
};

const MODEL_VISIBLE_SYSTEM_JSON_PATHS: Record<ModelVisibleSystemCode, string> = {
  member_invited: '$.chatMemberInvited.displayName',
  seat_changed: '$.chatSeatChanged.seat',
  narration: '$.chatNarration.text',
  vote_result: '$.chatVoteResult',
};

function modelVisibleSystemPredicates(alias: string): string {
  return MODEL_VISIBLE_SYSTEM_CODES.map((code) => {
    const jsonPath = MODEL_VISIBLE_SYSTEM_JSON_PATHS[code];
    return `(${alias}.content = '${code}' AND json_extract(${alias}.meta_json, '${jsonPath}') IS NOT NULL)`;
  }).join(' OR ');
}

function storedSystemRowSql(alias: string): string {
  return `(${alias}.role = 'system' AND NOT (` +
    `${alias}.author_kind = 'system' AND json_valid(${alias}.meta_json) AND (` +
    `${modelVisibleSystemPredicates(alias)})))`;
}

/**
 * Validates that a system row reaching a model-input builder belongs to
 * {@link MODEL_VISIBLE_SYSTEM_CODES} with its required meta key. Throws
 * {@link SystemRowInModelInputError} otherwise so non-model notices never leak.
 */
export function assertModelVisibleSystemRow(
  row: { id?: string | null; authorKind: string; content: string; meta: MessageMeta | null },
  channelId: string,
): ModelVisibleSystemCode {
  if (row.authorKind !== 'system' || row.meta === null) {
    throw new SystemRowInModelInputError(channelId, row.id ?? null);
  }
  const code = (MODEL_VISIBLE_SYSTEM_CODES as readonly string[]).find((item) => item === row.content) as
    | ModelVisibleSystemCode
    | undefined;
  if (code === undefined) {
    throw new SystemRowInModelInputError(channelId, row.id ?? null);
  }
  const metaKey = MODEL_VISIBLE_SYSTEM_META_KEYS[code];
  const value = row.meta[metaKey];
  if (value === undefined || value === null) {
    throw new SystemRowInModelInputError(channelId, row.id ?? null);
  }
  return code;
}

/**
 * A stored system row reached a model-input builder although the viewer SQL
 * above excludes it. The builders (API history, CLI input, vote context)
 * refuse it instead of passing it on: if the filter ever regressed, old
 * failure text with command paths and model names would otherwise reach a
 * model without anyone noticing. Carries identifiers only, never content.
 */
export class SystemRowInModelInputError extends Error {
  constructor(readonly channelId: string, readonly messageId: string | null) {
    super(`Stored system row ${messageId ?? '(no id)'} reached model input in channel ${channelId}; ` +
      'the message visibility filter must exclude it');
    this.name = 'SystemRowInModelInputError';
  }
}

/**
 * Invite join boundary (spec 2026-10-20 7-3, 7-4). An AI invited into a room
 * after it started sees only that room's rows whose rowid is larger than the
 * boundary stored on its member row (`joined_after_message_rowid`, migration
 * 042). An original member, and any AI that is no member of the channel
 * (old pre-removal DM rows), has no row or a NULL boundary, so
 * `COALESCE(..., 0)` keeps its view unchanged.
 *
 * - The boundary is the global `MAX(messages.rowid)` read in the inviting
 *   transaction, not a time: rowid is AUTOINCREMENT, so every row stored after
 *   the invite is larger, and a row stored in the same millisecond as the
 *   invite (or after the clock went backward) still falls on the right side.
 *   Comparing a global maximum against one room's rows is correct as well.
 * - A migration that rebuilds `messages` must keep every rowid unchanged
 *   (FTS already depends on it); renumbering would move the boundary.
 * - It lives in the SQL WHERE, so it applies before LIMIT, cursors and search
 *   snippets. The subquery reads one row by primary key.
 * - `VISIBILITY_SCHEMA` (the CLI session fingerprint) is not raised: original
 *   members see the same rows as before, and an invited AI has no stored
 *   session in that room. Raising it would restart every CLI session.
 */
function joinBoundarySql(alias: string): string {
  return `${alias}.rowid > COALESCE((SELECT crm.joined_after_message_rowid FROM chat_room_members crm
    WHERE crm.channel_id = ${alias}.channel_id AND crm.provider_id = ?), 0)`;
}

/**
 * Who may know a row exists: everyone for public rows; for a whisper, the
 * observer and the AI that wrote it or received it. Checkpoint cursors are
 * validated with this alone, so a cursor saved on a system row (before
 * system rows left model input) still resumes its session instead of
 * rebuilding it.
 *
 * A provider viewer matches a whisper only as an AI: the author side needs
 * `author_kind = 'member'` and the recipient side needs
 * `whisper_recipient_kind = 'member'` (migration 041, spec 2026-10-18 7-2,
 * §12). The kind columns are checked together with the id, so an id string
 * that happens to equal another one (an AI registered under the id `user`,
 * the literal of the human user) never leaks a user whisper to that AI.
 * Every whisper stored before 041 went from one AI to another, so existing
 * AIs see the same rows as before.
 *
 * The provider viewer also carries the join boundary: a checkpoint cursor
 * before it is unknown to that AI, so the CLI session starts over. The
 * `member-public` viewer (vote context) is public rows after the boundary.
 */
function userPlayerAudienceSql(alias: string): string {
  return `((${alias}.role <> 'system' AND (${alias}.visibility = 'public'` +
    ` OR (${alias}.visibility = 'whisper' AND (${alias}.author_kind = '${USER_AUTHOR_LITERAL}'` +
    ` OR ${alias}.whisper_recipient_kind = '${USER_AUTHOR_LITERAL}'))))` +
    ` OR (${alias}.role = 'system' AND json_valid(${alias}.meta_json) AND (` +
    `json_extract(${alias}.meta_json, '$.chatError') IS NOT NULL OR ${userPlayerRuleSql(alias)})))`;
}

/** Screen-viewer SQL predicate (`observer` or `user-player`) shared by search and summaries. */
export function screenVisibilitySql(alias: string, viewerKind: 'observer' | 'user-player'): SqlPolicy {
  const hidden = screenHiddenSql(alias);
  if (viewerKind === 'observer') return { predicate: hidden, params: [] };
  return { predicate: `(${userPlayerAudienceSql(alias)} AND ${hidden})`, params: [] };
}

export function messageAudienceSql(
  alias: string,
  viewer: MessageViewer = PUBLIC_MESSAGE_VIEWER,
): SqlPolicy {
  if (viewer.kind === 'observer') return { predicate: '1 = 1', params: [] };
  if (viewer.kind === 'user-player') {
    return { predicate: userPlayerAudienceSql(alias), params: [] };
  }
  if (viewer.kind === 'public') {
    return { predicate: `${alias}.visibility = 'public'`, params: [] };
  }
  if (viewer.kind === 'member-public') {
    if (!viewer.providerId) throw new Error('Member-public viewer requires an id');
    return {
      predicate: `(${alias}.visibility = 'public' AND ${joinBoundarySql(alias)})`,
      params: [viewer.providerId],
    };
  }
  if (!viewer.providerId) throw new Error('Provider viewer requires an id');
  return {
    predicate: `((${alias}.visibility = 'public' OR (` +
      `${alias}.visibility = 'whisper' AND (` +
      `(${alias}.author_kind = 'member' AND ${alias}.author_id = ?) OR ` +
      `(${alias}.whisper_recipient_kind = 'member' AND ${alias}.whisper_recipient_id = ?)))) ` +
      `AND ${joinBoundarySql(alias)})`,
    params: [viewer.providerId, viewer.providerId, viewer.providerId],
  };
}

/**
 * SQL predicate for any public row visible to models (used by
 * `RoomContextQueries.hasModelVisibleRow` for `round_no_context` and
 * `room:get-auto-run.hasModelContext`, spec 2026-12-10 §1-2, §6-1).
 * Automatically tracks `storedSystemRowSql` as model-visible system codes grow.
 */
export function modelVisibleRowSql(alias: string): string {
  return `(${alias}.visibility = 'public' AND NOT ${storedSystemRowSql(alias)})`;
}

/** Build the same SQL policy for paging, search, summaries and CLI recovery. */
export function messageVisibilitySql(
  alias: string,
  viewer: MessageViewer = PUBLIC_MESSAGE_VIEWER,
): SqlPolicy {
  if (viewer.kind === 'observer' || viewer.kind === 'user-player') {
    return screenVisibilitySql(alias, viewer.kind);
  }
  const audience = messageAudienceSql(alias, viewer);
  return {
    predicate: `(${audience.predicate} AND NOT ${storedSystemRowSql(alias)})`,
    params: audience.params,
  };
}

/**
 * Extra SQL predicate for `user-player` search queries: drops `ai_whisper` and
 * scope-less failure notices before `LIMIT` so FTS search never reveals them
 * by their original code or text (spec 2026-12-10 §3-1).
 */
export function userPlayerSearchExclusionSql(alias: string): string {
  return `NOT (${alias}.role = 'system' AND json_valid(${alias}.meta_json)` +
    ` AND json_extract(${alias}.meta_json, '$.chatError') IS NOT NULL` +
    ` AND (json_extract(${alias}.meta_json, '$.chatErrorScope') IS NULL` +
    ` OR json_extract(${alias}.meta_json, '$.chatErrorScope') = 'ai_whisper'))`;
}

/**
 * JS counterpart of {@link messageVisibilitySql} for screen viewers (`observer`
 * and `user-player`). Uses the exact same rule table as SQL; throws for model
 * viewers instead of silently allowing rows through.
 */
export function isRowVisibleTo(viewer: MessageViewer, row: VisibilityRow): boolean {
  if (viewer.kind !== 'observer' && viewer.kind !== 'user-player') {
    throw new Error(`isRowVisibleTo is for screen viewers only: ${viewer.kind}`);
  }
  if (row.role === 'system' && (SCREEN_HIDDEN_SYSTEM_CODES as readonly string[]).includes(row.content)) {
    return false;
  }
  if (viewer.kind === 'observer') return true;
  if (row.role !== 'system') {
    if (row.visibility === 'public') return true;
    if (row.visibility === 'whisper') {
      return row.authorKind === USER_AUTHOR_LITERAL || row.whisperRecipientKind === USER_AUTHOR_LITERAL;
    }
    return false;
  }
  if (row.meta === null) return false;
  if (row.meta.chatError !== undefined && row.meta.chatError !== null) return true;
  return USER_PLAYER_RULE.some((rule) => {
    if (row.content !== rule.code) return false;
    const value = row.meta?.[rule.metaKey];
    if (rule.silenceCode) {
      return value !== null && typeof value === 'object' && (value as { code?: unknown }).code === rule.code;
    }
    return value !== undefined && value !== null;
  });
}

/**
 * Neutralises `ai_whisper` and scope-less failure notices for a `user-player`
 * screen viewer so hidden-whisper rooms never reveal that an AI whisper failed
 * (spec 2026-12-10 §3-1). Preserves `authorId` and all other row fields.
 */
export function projectRowForViewer<T extends { content: string; meta: MessageMeta | null }>(
  viewer: MessageViewer,
  row: T,
): T {
  if (viewer.kind !== 'user-player') return row;
  const meta = row.meta;
  if (meta === null || meta.chatError === undefined || meta.chatError === null) return row;
  if (meta.chatErrorScope === 'public_turn' || meta.chatErrorScope === 'user_whisper') return row;
  return { ...row, content: CHAT_TURN_FAILED_NEUTRAL_CODE, meta: { chatErrorNeutral: true } };
}
