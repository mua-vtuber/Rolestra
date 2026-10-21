import {
  voteBallotRejectedMessage, voteOpenRejectedMessage,
  type ChatVoteBallotRejection, type ChatVoteOpenRejection,
} from '../../shared/chat-vote-types';

/**
 * Refusals the renderer translates (spec 2026-10-21 unified-vote §4). The
 * message starts with the shared code head (`vote_open_rejected:<code>`),
 * like room invites; the id after it is for logs only.
 */
export class ChatVoteOpenRejectedError extends Error {
  constructor(readonly code: ChatVoteOpenRejection, channelId: string) {
    super(`${voteOpenRejectedMessage(code)} (channel ${channelId})`);
    this.name = 'ChatVoteOpenRejectedError';
  }
}

export class ChatVoteBallotRejectedError extends Error {
  constructor(readonly code: ChatVoteBallotRejection, questionId: string) {
    super(`${voteBallotRejectedMessage(code)} (question ${questionId})`);
    this.name = 'ChatVoteBallotRejectedError';
  }
}
