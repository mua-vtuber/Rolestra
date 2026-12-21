import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { AbsolutePath } from '../../shared/absolute-path';
import {
  CHAT_VOTE_QUESTION_MAX_CHARS, CHAT_VOTE_USER_REASON_MAX_CHARS,
  type ChatVote, type ChatVoteBallotRejection, type ChatVoteProposal, type ChatVoteValue,
} from '../../shared/chat-vote-types';
import type { Message as ProviderMessage } from '../../shared/provider-types';
import type { MessageService } from '../channels/message-service';
import type { RoomInputGuards } from '../channels/room-input-guards';
import { CHAT_VOTE_RESULT_CODE, USER_AUTHOR_LITERAL } from '../../shared/message-types';
import type { RoomSeat } from '../../shared/room-seat-types';
import { CHAT_RESPONSE_TIMEOUT_MS } from '../channels/chat-limits';
import type { ChatVoteRepository, UserBallotSettlement, VoteParticipantSnapshot } from './chat-vote-repository';
import { ChatVoteBallotRejectedError, ChatVoteOpenRejectedError } from './chat-vote-errors';
import {
  buildVoteContexts, ChatVoteRunner, voteQuestionPrompt,
  type ChatVoteMessageLookup, type ChatVoteProviderLookup, type IsolatedVoteProviderFactory,
} from './chat-vote-runner';
import { assertUserNameFree, UserNameInUseError } from '../user-profile/user-name-collision';
import { InvalidUserNicknameSettingError } from '../user-profile/model-user-name';

export type { ChatVoteMessageLookup, ChatVoteProviderLookup, IsolatedVoteProviderFactory } from './chat-vote-runner';

export interface ChatVoteRoomLookup {
  get(channelId: string): { archivedAt: number | null; readOnly: boolean } | null;
  listMembers(channelId: string): Array<{
    providerId: string; displayName: string; effectivePersona: string; sortOrder: number;
  }>;
}

export interface ChatVoteResultDelivery {
  append: Pick<MessageService, 'append'>['append'];
  assertWritable(channelId: string): void;
  /** Called synchronously after a spectator system `vote_result` row commits (spec 2026-12-10 §5-1). */
  startVoteResultRound(channelId: string, messageId: string): void;
}

export interface OpenVoteInput {
  channelId: string;
  question: string;
  participate: boolean;
  proposalId: string | null;
}

/**
 * Room votes (spec 2026-10-21 unified-vote §5): open, restart, the user's
 * ballot, the result message and AI proposals. The AI calls themselves run
 * in {@link ChatVoteRunner}.
 */
/** Emitted after a vote is opened or restarted (`{ channelId }`), used by `AutoRoundRunner` (spec §1-6). */
export const VOTE_OPENED_EVENT = 'vote-opened' as const;

export class ChatVoteService extends EventEmitter {
  private readonly runner: ChatVoteRunner;

  constructor(
    private readonly repo: ChatVoteRepository,
    private readonly rooms: ChatVoteRoomLookup,
    private readonly messages: ChatVoteMessageLookup,
    /** The user's current model name (`readModelUserName`, spec 2026-10-22 user-nickname 4-2). */
    private readonly readUserName: () => string,
    providers: ChatVoteProviderLookup,
    createIsolatedProvider: IsolatedVoteProviderFactory,
    consensusPath: () => string,
    /** Persona files for CLI vote calls (`files/chat-cli-instructions.ts`). */
    chatCliInstructionsDir: AbsolutePath,
    timeoutMs = CHAT_RESPONSE_TIMEOUT_MS,
    private readonly resultDelivery?: ChatVoteResultDelivery,
    private readonly guards: RoomInputGuards = {
      assertNoGameOwner: () => { throw new Error('ChatVoteService guards missing: assertNoGameOwner'); },
      assertUserCanSpeak: () => { throw new Error('ChatVoteService guards missing: assertUserCanSpeak'); },
      assertUserCanVote: () => { throw new Error('ChatVoteService guards missing: assertUserCanVote'); },
    },
    private readonly readUserSeat: (channelId: string) => RoomSeat = () => 'player',
  ) {
    super();
    this.runner = new ChatVoteRunner(repo, providers, createIsolatedProvider, consensusPath,
      chatCliInstructionsDir, timeoutMs);
    // A persisted run with a waiting AI cannot be resumed: it has no live
    // model call. A vote waiting only for the user keeps running (spec 5-5).
    this.repo.interruptRunning();
  }

  getVote(questionId: string): ChatVote | null { return this.repo.getByQuestion(questionId); }

  /** Votes of one room, newest first. */
  listVotes(channelId: string): ChatVote[] { return this.repo.listByChannel(channelId); }

  /** Room of a question that has a vote, for the IPC room boundary; null when there is none. */
  channelOfQuestion(questionId: string): string | null { return this.repo.channelOfQuestion(questionId); }

  /** Room of a proposal, for the IPC room boundary; null when there is none. */
  channelOfProposal(proposalId: string): string | null { return this.repo.proposals.channelOf(proposalId); }

  /** Open AI proposals of one room, newest first. */
  listProposals(channelId: string): ChatVoteProposal[] { return this.repo.proposals.listOpen(channelId); }

  dismissProposal(proposalId: string): { proposalId: string } {
    const channelId = this.repo.proposals.channelOf(proposalId);
    if (channelId === null) throw new Error(`Vote proposal not found: ${proposalId}`);
    this.requireWritableRoom(channelId);
    if (!this.repo.proposals.dismiss(proposalId, channelId, Date.now())) {
      throw new Error(`Vote proposal is not open: ${proposalId}`);
    }
    return { proposalId };
  }

  /**
   * Opens a vote with the opener's question (spec 5-1). The question is
   * trimmed and otherwise kept as written: an empty or too long one is
   * refused, never cut. The participants are the room's AIs at this moment.
   */
  openVote(input: OpenVoteInput): ChatVote {
    this.requireWritableRoom(input.channelId);
    this.guards.assertNoGameOwner(input.channelId);
    if (input.participate) this.guards.assertUserCanVote(input.channelId);
    const question = input.question.trim();
    if (question.length === 0 || question.length > CHAT_VOTE_QUESTION_MAX_CHARS) {
      throw new Error(`Vote question must have 1-${CHAT_VOTE_QUESTION_MAX_CHARS} characters after trimming`);
    }
    const snapshots = this.snapshotsOf(input.channelId);
    const userName = this.voteUserName(input.channelId, snapshots);
    const openedSeat = this.readUserSeat(input.channelId);
    const contexts = buildVoteContexts(input.channelId, snapshots, this.messages,
      voteQuestionPrompt(question, null, userName, openedSeat), userName);
    const voteId = randomUUID();
    const questionId = randomUUID();
    this.repo.open({ voteId, questionId, channelId: input.channelId, question,
      participants: snapshots, participate: input.participate, proposalId: input.proposalId, openedSeat });
    return this.started(voteId, questionId, input.channelId, snapshots, contexts);
  }

  /**
   * Starts an interrupted vote over (spec 2026-10-21 restart §1, unified-vote
   * 5-5): the AI ballots are replaced by a fresh run with the current members
   * and context, the user's ballot carries over. A running or completed vote
   * comes back unchanged, so a double click starts one run.
   */
  restartVote(questionId: string): ChatVote {
    const existing = this.requireVote(questionId);
    this.requireWritableRoom(existing.channelId);
    this.guards.assertNoGameOwner(existing.channelId);
    if (existing.userBallot !== null) this.guards.assertUserCanVote(existing.channelId);
    if (existing.status !== 'interrupted') return existing;
    const snapshots = this.snapshotsOf(existing.channelId);
    const userName = this.voteUserName(existing.channelId, snapshots);
    // Keep the seat that originally opened the vote (spec 2026-12-10 §5-1).
    const openedSeat = this.repo.openedSeatOf(existing.id);
    const contexts = buildVoteContexts(existing.channelId, snapshots, this.messages,
      voteQuestionPrompt(existing.question, existing.questionDetail, userName, openedSeat), userName);
    const voteId = randomUUID();
    try {
      if (!this.repo.replaceInterrupted(existing.id, voteId, questionId, existing.channelId, snapshots)) {
        // Another restart replaced the interrupted row first; return that run.
        return this.requireVote(questionId);
      }
    } catch (error) {
      // A second click may race with the first replace; return the persisted
      // run. The interrupted row a failed restart left in place is not one.
      const raced = this.getVote(questionId);
      if (raced && raced.id !== existing.id) return raced;
      throw error;
    }
    return this.started(voteId, questionId, existing.channelId, snapshots, contexts);
  }

  /** The user's ballot (spec 5-3). It cannot be changed once given. */
  submitUserBallot(input: { questionId: string; vote: ChatVoteValue; reason: string | null }): ChatVote {
    let reason: string | null = null;
    if (input.reason !== null) {
      reason = input.reason.trim();
      if (reason.length === 0 || reason.length > CHAT_VOTE_USER_REASON_MAX_CHARS) {
        throw new Error(`Vote ballot reason must be null or have 1-${CHAT_VOTE_USER_REASON_MAX_CHARS} characters after trimming`);
      }
    }
    return this.settleUserBallot(input.questionId, { status: 'submitted', vote: input.vote, reason });
  }

  /** Ends the user's seat without a choice (spec 5-4). */
  skipUserBallot(input: { questionId: string }): ChatVote {
    return this.settleUserBallot(input.questionId, { status: 'skipped' });
  }

  private settleUserBallot(questionId: string, settlement: UserBallotSettlement): ChatVote {
    const vote = this.requireVote(questionId);
    this.assertBallotOpen(vote, questionId);
    if (!this.repo.settleUserBallot(vote.id, settlement)) {
      // The vote or room changed between the read and the write: name why.
      this.assertBallotOpen(this.requireVote(questionId), questionId);
      throw new Error(`Vote ballot was not stored: ${questionId}`);
    }
    return this.requireVote(questionId);
  }

  /** Spec 2026-12-10 §1-5 order: closed room, game owner, seat, then running/participating/answered. */
  private assertBallotOpen(vote: ChatVote, questionId: string): void {
    this.requireWritableRoom(vote.channelId);
    this.guards.assertNoGameOwner(vote.channelId);
    this.guards.assertUserCanVote(vote.channelId);
    const code: ChatVoteBallotRejection | null = vote.status !== 'running'
      ? 'vote_not_running'
      : vote.userBallot === null
        ? 'not_participating'
        : vote.userBallot.status !== 'pending'
          ? 'already_answered'
          : null;
    if (code !== null) throw new ChatVoteBallotRejectedError(code, questionId);
  }

  sendResult(questionId: string): ChatVote {
    const vote = this.requireVote(questionId);
    this.requireWritableRoom(vote.channelId);
    this.guards.assertNoGameOwner(vote.channelId);
    if (vote.status !== 'completed') throw new Error(`Chat vote must be completed: ${questionId}`);
    if (!this.resultDelivery) throw new Error('Chat vote result delivery is unavailable');
    this.resultDelivery.assertWritable(vote.channelId);
    if (vote.resultMessageId !== null) return vote;
    try {
      const seat = this.readUserSeat(vote.channelId);
      const resultMeta = {
        chatVoteResult: {
          voteId: vote.id, title: vote.question,
          counts: { agree: vote.counts.agree, oppose: vote.counts.oppose,
            abstain: vote.counts.abstain, failed: vote.counts.failed + vote.counts.skipped },
        },
      };
      if (seat === 'spectator') {
        const message = this.resultDelivery.append({
          channelId: vote.channelId, meetingId: null, authorId: 'system',
          authorKind: 'system', role: 'system', content: CHAT_VOTE_RESULT_CODE,
          meta: resultMeta,
        });
        this.resultDelivery.startVoteResultRound(vote.channelId, message.id);
        return { ...vote, resultMessageId: message.id };
      }
      // Player seat: user public row; the message bridge starts the normal round.
      // A DB trigger commits its durable delivery marker in the same insert.
      const message = this.resultDelivery.append({
        channelId: vote.channelId, meetingId: null, authorId: USER_AUTHOR_LITERAL,
        authorKind: 'user', role: 'user', content: CHAT_VOTE_RESULT_CODE,
        meta: resultMeta,
      });
      return { ...vote, resultMessageId: message.id };
    } catch (error) {
      // Another service may have inserted the same result after our read.
      // The delivery table's vote-id key chooses one row; only that append emits.
      const raced = this.getVote(questionId);
      if (raced?.resultMessageId) return raced;
      throw error;
    }
  }

  interruptChannel(channelId: string): void {
    this.repo.interruptChannel(channelId);
    this.runner.abortChannel(channelId);
  }

  shutdown(): Promise<void> { return this.runner.shutdown(); }

  private requireVote(questionId: string): ChatVote {
    const vote = this.repo.getByQuestion(questionId);
    if (!vote) throw new Error(`Chat vote not found: ${questionId}`);
    return vote;
  }

  private requireWritableRoom(channelId: string): void {
    if (this.runner.shuttingDown) throw new Error('Chat vote service is shutting down');
    const room = this.rooms.get(channelId);
    if (!room) throw new Error(`Chat room not found: ${channelId}`);
    if (room.archivedAt != null || room.readOnly) throw new Error(`Chat room archived: ${channelId}`);
  }

  /** The room's AIs right now, in seat order, with their frozen personas. */
  private snapshotsOf(channelId: string): VoteParticipantSnapshot[] {
    const snapshots = this.rooms.listMembers(channelId)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((item) => ({ providerId: item.providerId, displayName: item.displayName, persona: item.effectivePersona }));
    if (!snapshots.length) throw new ChatVoteOpenRejectedError('no_participants', channelId);
    return snapshots;
  }

  /**
   * The user's name for the whole vote, read once (spec 2026-10-22 6-1). A
   * name an AI of the room uses refuses the vote; a broken stored name
   * throws `InvalidUserNicknameSettingError` naming the settings key.
   */
  private voteUserName(channelId: string, snapshots: readonly VoteParticipantSnapshot[]): string {
    try {
      return assertUserNameFree(this.readUserName(), snapshots.map((item) => item.displayName));
    } catch (error) {
      if (error instanceof UserNameInUseError) throw new ChatVoteOpenRejectedError('user_name_in_use', channelId);
      // A broken stored nickname refuses with its own code, so the dialog can say
      // where to fix it instead of a generic failure (spec 2026-10-22 user-nickname 4-2).
      if (error instanceof InvalidUserNicknameSettingError) {
        throw new ChatVoteOpenRejectedError('user_name_invalid', channelId);
      }
      throw error;
    }
  }

  private started(voteId: string, questionId: string, channelId: string, snapshots: VoteParticipantSnapshot[],
    contexts: ReadonlyMap<string, ProviderMessage[]>): ChatVote {
    const vote = this.repo.getById(voteId);
    if (!vote) throw new Error(`Chat vote missing after insert: ${questionId}`);
    this.emit(VOTE_OPENED_EVENT, { channelId });
    this.runner.start(voteId, channelId, snapshots, contexts);
    return vote;
  }
}
