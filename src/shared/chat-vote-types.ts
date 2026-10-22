import type { ProviderFailureCause } from './provider-failure-types';

/**
 * Room votes (spec 2026-10-21 unified-vote §4). One vote kind: a question the
 * opener writes, answered by every AI in the room, with the user taking part
 * when the opener chose to. Main, renderer and the IPC zod schemas all read
 * the limits and codes below from this one place.
 */

/** Longest vote question, counted after trimming; the old card title limit. */
export const CHAT_VOTE_QUESTION_MAX_CHARS = 400;
/** Longest optional reason of the user's ballot, counted after trimming. */
export const CHAT_VOTE_USER_REASON_MAX_CHARS = 2000;

export type ChatVoteStatus = 'running' | 'completed' | 'interrupted';
export type ChatVoteParticipantStatus = 'pending' | 'submitted' | 'failed';
export type ChatVoteError = 'provider_unavailable' | 'invalid_response' | 'provider_error' | 'timeout' | 'interrupted';
export type ChatVoteValue = 'agree' | 'oppose' | 'abstain';
export const CHAT_VOTE_VALUES = ['agree', 'oppose', 'abstain'] as const satisfies readonly ChatVoteValue[];

/**
 * Public result payload. Individual ballots and reasons never belong here.
 * `failed` counts AI failures plus a user ballot ended without a choice
 * (spec 2026-10-21 §4); both read as "no answer".
 */
export interface ChatVoteResult {
  voteId: string;
  title: string;
  counts: { agree: number; oppose: number; abstain: number; failed: number };
}

export interface ChatVoteParticipant {
  providerId: string;
  displayName: string;
  status: ChatVoteParticipantStatus;
  opinion: string | null;
  vote: ChatVoteValue | null;
  error: ChatVoteError | null;
  /** Why a `provider_error` failure happened, when main could tell (spec 2026-10-08 F3). */
  errorCause: ProviderFailureCause | null;
  /** Short app-made marker for the cause (`HTTP 503`, `claude`), never provider text. */
  errorDetail: string | null;
}

export type ChatVoteUserBallotStatus = 'pending' | 'submitted' | 'skipped';

/** The user's seat in one vote. Never part of any model input (spec 5-7). */
export interface ChatVoteUserBallot {
  status: ChatVoteUserBallotStatus;
  /** Only when submitted. */
  vote: ChatVoteValue | null;
  /** Only when submitted with a reason. */
  reason: string | null;
}

export interface ChatVote {
  /** Changes when an interrupted vote is restarted. */
  id: string;
  /** Question row id (`opinion.id`); stays the same across restarts. The key screens and IPC use. */
  questionId: string;
  channelId: string;
  /** Question text (question row title). Empty for an old card stored without a title. */
  question: string;
  /** Body of an old opinion card a vote was started from; null for every new vote. */
  questionDetail: string | null;
  status: ChatVoteStatus;
  createdAt: number;
  completedAt: number | null;
  resultMessageId: string | null;
  /** AI participants only. */
  participants: ChatVoteParticipant[];
  /** Null when the user only watches the vote. */
  userBallot: ChatVoteUserBallot | null;
  counts: {
    /** AI and user submitted ballots. */
    agree: number;
    oppose: number;
    abstain: number;
    /** Waiting AIs plus a waiting user ballot. */
    pending: number;
    /** AI failures only. */
    failed: number;
    /** A user ballot ended without a choice (0 or 1). */
    skipped: number;
    /** AI participants, plus one when the user takes part. */
    total: number;
  };
}

export type ChatVotePhase = 'ai_running' | 'awaiting_user' | 'completed' | 'interrupted';

/** The single definition of a vote's screen phase (spec 2026-10-21 §4). */
export function chatVotePhase(vote: Pick<ChatVote, 'status' | 'participants' | 'userBallot'>): ChatVotePhase {
  if (vote.status !== 'running') return vote.status;
  if (vote.participants.some((part) => part.status === 'pending')) return 'ai_running';
  return vote.userBallot?.status === 'pending' ? 'awaiting_user' : 'ai_running';
}

/** An AI's suggestion to hold a vote, made with `[##question]` in a public room message. */
export interface ChatVoteProposal {
  id: string;
  channelId: string;
  /** The proposer's room display name when the proposal was made. */
  proposerName: string;
  question: string;
  createdAt: number;
}

/**
 * `user_name_in_use`: the user's name equals an AI name of the room, so the
 * vote is not opened (spec 2026-10-22 user-nickname 6-4).
 * `user_name_invalid`: the stored nickname breaks the nickname rule (a
 * hand-edited settings file); the user saves a new name in Settings › General.
 */
export const CHAT_VOTE_OPEN_REJECTIONS = [
  'vote_running', 'no_participants', 'proposal_closed', 'user_name_in_use', 'user_name_invalid',
] as const;
export type ChatVoteOpenRejection = (typeof CHAT_VOTE_OPEN_REJECTIONS)[number];
export const CHAT_VOTE_BALLOT_REJECTIONS = ['not_participating', 'already_answered', 'vote_not_running'] as const;
export type ChatVoteBallotRejection = (typeof CHAT_VOTE_BALLOT_REJECTIONS)[number];

/** Error message heads. IPC may put other text in front, so readers search for them. */
const VOTE_OPEN_REJECTED_PREFIX = 'vote_open_rejected:';
const VOTE_BALLOT_REJECTED_PREFIX = 'vote_ballot_rejected:';

export function voteOpenRejectedMessage(code: ChatVoteOpenRejection): string {
  return `${VOTE_OPEN_REJECTED_PREFIX}${code}`;
}

export function voteBallotRejectedMessage(code: ChatVoteBallotRejection): string {
  return `${VOTE_BALLOT_REJECTED_PREFIX}${code}`;
}

function rejectionOf<C extends string>(error: unknown, prefix: string, codes: readonly C[]): C | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const start = message.indexOf(prefix);
  if (start < 0) return null;
  const rest = message.slice(start + prefix.length);
  return codes.find((code) => rest.startsWith(code)) ?? null;
}

/** Reads a `vote:open` refusal code from an IPC error; null when it is another error. */
export function voteOpenRejectionOf(error: unknown): ChatVoteOpenRejection | null {
  return rejectionOf(error, VOTE_OPEN_REJECTED_PREFIX, CHAT_VOTE_OPEN_REJECTIONS);
}

/** Reads a ballot refusal code from an IPC error; null when it is another error. */
export function voteBallotRejectionOf(error: unknown): ChatVoteBallotRejection | null {
  return rejectionOf(error, VOTE_BALLOT_REJECTED_PREFIX, CHAT_VOTE_BALLOT_REJECTIONS);
}
