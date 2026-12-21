/**
 * Single formatter for every model-visible stored system row (spec 2026-12-10
 * §4-3, §4-4). Shared by API history, CLI input (`chat-model-text.ts`) and
 * vote context (`chat-vote-runner.ts`) so all three produce identical lines
 * and refuse any system row outside `MODEL_VISIBLE_SYSTEM_CODES`.
 */
import type { MessageMeta } from '../../shared/message-types';
import {
  assertModelVisibleSystemRow,
  SystemRowInModelInputError,
  type ModelVisibleSystemCode,
} from './message-visibility';

/**
 * Extra codes added to `MODEL_VISIBLE_SYSTEM_CODES` by a game spec (e.g.
 * `mafia_reveal` / `mafia_host_joined`). Empty while no game mode is wired.
 */
export type GameModelVisibleCode = never;

export interface ModelInputRow {
  id?: string | null;
  channelId?: string;
  authorKind: string;
  role: string;
  content: string;
  meta: MessageMeta | null;
}

export interface ModelLineContext {
  userName: string;
  nameFor(providerId: string): string;
}

export type GameSystemLineFormatters = {
  [K in GameModelVisibleCode]: (row: ModelInputRow, ctx: ModelLineContext) => string;
};

export const EMPTY_GAME_SYSTEM_LINE_FORMATTERS: GameSystemLineFormatters = {};

/**
 * Model-facing form of a stored invite notice (spec 2026-10-22 7-3): the
 * invited AI's current display name only, never its provider id or alias.
 */
export function memberJoinedModelLine(name: string): string {
  return `[Room notice]\n${JSON.stringify(name)} joined the room.`;
}

export const SEAT_LEFT_LINE = (name: string): string =>
  `[Room notice] ${JSON.stringify(name)} left the conversation.`;

export const SEAT_JOINED_LINE = (name: string): string =>
  `[Room notice] ${JSON.stringify(name)} joined the conversation.`;

export const NARRATION_LINE = (text: string): string => `[Narration] ${text}`;

export const SPECTATOR_VOTE_RESULT_LINE = (
  title: string,
  counts: NonNullable<MessageMeta['chatVoteResult']>['counts'],
): string =>
  `[Room notice] The final vote result for proposal ${JSON.stringify(title)} was shared. ` +
  `Final tally — agree: ${counts.agree}; oppose: ${counts.oppose}; abstain: ${counts.abstain}; unanswered: ${counts.failed}. ` +
  'Individual ballots and reasons have not been shared. React to the result without inventing who voted for what.';

/**
 * Renders one model-visible system row. Throws `SystemRowInModelInputError`
 * if the row is not in `MODEL_VISIBLE_SYSTEM_CODES` or lacks its typed meta.
 */
export function modelSystemLine(
  row: ModelInputRow,
  ctx: ModelLineContext,
  games: GameSystemLineFormatters,
  channelId: string,
): string {
  const code: ModelVisibleSystemCode = assertModelVisibleSystemRow(row, channelId);
  switch (code) {
    case 'member_invited': {
      const invited = row.meta?.chatMemberInvited;
      if (!invited?.providerId || !invited.displayName) {
        throw new SystemRowInModelInputError(channelId, row.id ?? null);
      }
      return memberJoinedModelLine(ctx.nameFor(invited.providerId));
    }
    case 'seat_changed': {
      const seat = row.meta?.chatSeatChanged?.seat;
      if (seat !== 'player' && seat !== 'spectator') {
        throw new SystemRowInModelInputError(channelId, row.id ?? null);
      }
      return seat === 'spectator' ? SEAT_LEFT_LINE(ctx.userName) : SEAT_JOINED_LINE(ctx.userName);
    }
    case 'narration': {
      const text = row.meta?.chatNarration?.text;
      if (typeof text !== 'string' || !text.trim()) {
        throw new SystemRowInModelInputError(channelId, row.id ?? null);
      }
      return NARRATION_LINE(text);
    }
    case 'vote_result': {
      const result = row.meta?.chatVoteResult;
      if (!result) {
        throw new SystemRowInModelInputError(channelId, row.id ?? null);
      }
      return SPECTATOR_VOTE_RESULT_LINE(result.title, result.counts);
    }
    default: {
      const gameCode: GameModelVisibleCode = code;
      const format: (r: ModelInputRow, c: ModelLineContext) => string = games[gameCode];
      return format(row, ctx);
    }
  }
}
