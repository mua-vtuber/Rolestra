import type Database from 'better-sqlite3';
import type {
  ChatVote, ChatVoteError, ChatVoteParticipantStatus, ChatVoteStatus, ChatVoteUserBallot,
  ChatVoteUserBallotStatus, ChatVoteValue,
} from '../../shared/chat-vote-types';
import { isProviderFailureCause, type ProviderFailureCause } from '../../shared/provider-failure-types';
import { isRoomSeat, type RoomSeat } from '../../shared/room-seat-types';
import { ChatVoteOpenRejectedError } from './chat-vote-errors';
import { ChatVoteProposalRepository } from './chat-vote-proposal-repository';

/**
 * `author_label` of a vote question row. The `opinion` table only stores the
 * question here (spec 2026-10-21 unified-vote D1); the label marks rows made
 * this way apart from old opinion cards.
 */
export const VOTE_QUESTION_AUTHOR_LABEL = 'vote-question';

interface VoteRow {
  id: string; opinion_id: string; channel_id: string;
  status: ChatVoteStatus; created_at: number; completed_at: number | null;
  title: string | null; content: string | null;
}
interface ParticipantRow {
  provider_id: string; display_name: string; persona: string;
  status: ChatVoteParticipantStatus; opinion: string | null;
  vote: ChatVoteValue | null; error: ChatVoteError | null;
  error_cause: string | null; error_detail: string | null;
}
interface BallotRow {
  status: ChatVoteUserBallotStatus; vote: ChatVoteValue | null;
  reason: string | null; settled_at: number | null;
}
export interface VoteParticipantSnapshot {
  providerId: string; displayName: string; persona: string;
}
export interface OpenVoteRecord {
  voteId: string; questionId: string; channelId: string; question: string;
  participants: VoteParticipantSnapshot[];
  /** True when the user takes part: a pending user ballot is stored with the vote. */
  participate: boolean;
  /** The proposal this vote opens, marked `opened` in the same transaction. */
  proposalId: string | null;
  /** User seat at the moment the vote was opened (spec 2026-12-10 §5-1). */
  openedSeat: RoomSeat;
}
export type UserBallotSettlement =
  | { status: 'submitted'; vote: ChatVoteValue; reason: string | null }
  | { status: 'skipped' };

const VOTE_COLUMNS = `SELECT v.id, v.opinion_id, v.channel_id, v.status, v.created_at, v.completed_at,
  o.title, o.content FROM chat_votes v JOIN opinion o ON o.id = v.opinion_id`;

/**
 * Late-write gate shared by AI and user ballots: the vote is still running
 * and its room is writable (not read-only, not archived). Binds the vote id.
 */
const WRITABLE_RUNNING_VOTE = `EXISTS (SELECT 1 FROM chat_votes v JOIN channels c ON c.id = v.channel_id
  LEFT JOIN chat_rooms r ON r.channel_id = v.channel_id
  WHERE v.id = ? AND v.status = 'running' AND c.read_only = 0
    AND (r.channel_id IS NULL OR r.archived_at IS NULL))`;

/**
 * `error_cause` has no CHECK (migration 040), so the value is checked here:
 * an unknown stored value is broken data and throws with the row named.
 */
function parseErrorCause(raw: string | null, voteId: string, providerId: string): ProviderFailureCause | null {
  if (raw === null) return null;
  if (!isProviderFailureCause(raw)) {
    throw new Error(`Unknown vote failure cause ${JSON.stringify(raw)} for ${voteId}/${providerId}`);
  }
  return raw;
}

/**
 * Votes, their AI participants and the user's ballot. The user ballot table
 * is read only here, for the screen: no model input builder reads it (spec 5-7).
 */
export class ChatVoteRepository {
  readonly proposals: ChatVoteProposalRepository;

  constructor(private readonly db: Database.Database) {
    this.proposals = new ChatVoteProposalRepository(db);
  }

  getByQuestion(questionId: string): ChatVote | null {
    const row = this.db.prepare(`${VOTE_COLUMNS} WHERE v.opinion_id = ?`).get(questionId) as VoteRow | undefined;
    return row ? this.fromRow(row) : null;
  }

  getById(voteId: string): ChatVote | null {
    const row = this.db.prepare(`${VOTE_COLUMNS} WHERE v.id = ?`).get(voteId) as VoteRow | undefined;
    return row ? this.fromRow(row) : null;
  }

  /** Every vote of one room, newest first. Old cards without a vote never show (D3). */
  listByChannel(channelId: string): ChatVote[] {
    return (this.db.prepare(`${VOTE_COLUMNS} WHERE v.channel_id = ? ORDER BY v.created_at DESC, v.rowid DESC`)
      .all(channelId) as VoteRow[]).map((row) => this.fromRow(row));
  }

  /** The room of a question that has a vote; null for any other id. */
  channelOfQuestion(questionId: string): string | null {
    const row = this.db.prepare('SELECT channel_id FROM chat_votes WHERE opinion_id = ?')
      .get(questionId) as { channel_id: string } | undefined;
    return row?.channel_id ?? null;
  }

  /** Reads the seat that opened `voteId` (spec 2026-12-10 §5-1). */
  openedSeatOf(voteId: string): RoomSeat {
    const row = this.db.prepare('SELECT opened_seat FROM chat_votes WHERE id = ?')
      .get(voteId) as { opened_seat: string } | undefined;
    if (!row) throw new Error(`Chat vote not found: ${voteId}`);
    if (!isRoomSeat(row.opened_seat)) {
      throw new Error(`Invalid opened_seat ${JSON.stringify(row.opened_seat)} for vote ${voteId}`);
    }
    return row.opened_seat;
  }

  private fromRow(row: VoteRow): ChatVote {
    const delivery = this.db.prepare('SELECT message_id FROM chat_vote_result_deliveries WHERE vote_id = ?')
      .get(row.id) as { message_id: string } | undefined;
    const participants = (this.db.prepare(`SELECT provider_id,display_name,persona,status,opinion,vote,error,
      error_cause,error_detail
      FROM chat_vote_participants WHERE vote_id = ? ORDER BY sort_order`).all(row.id) as ParticipantRow[])
      .map((part) => ({ providerId: part.provider_id, displayName: part.display_name,
        status: part.status, opinion: part.opinion, vote: part.vote, error: part.error,
        errorCause: parseErrorCause(part.error_cause, row.id, part.provider_id), errorDetail: part.error_detail }));
    const ballotRow = this.db.prepare('SELECT status, vote, reason, settled_at FROM chat_vote_user_ballots WHERE vote_id = ?')
      .get(row.id) as BallotRow | undefined;
    const userBallot: ChatVoteUserBallot | null = ballotRow
      ? { status: ballotRow.status, vote: ballotRow.vote, reason: ballotRow.reason } : null;
    const counts = { agree: 0, oppose: 0, abstain: 0, pending: 0, failed: 0, skipped: 0,
      total: participants.length + (userBallot ? 1 : 0) };
    for (const part of participants) {
      if (part.status === 'pending') counts.pending++;
      else if (part.status === 'failed') counts.failed++;
      else if (part.vote) counts[part.vote]++;
    }
    if (userBallot?.status === 'pending') counts.pending++;
    else if (userBallot?.status === 'skipped') counts.skipped++;
    else if (userBallot?.vote) counts[userBallot.vote]++;
    return { id: row.id, questionId: row.opinion_id, channelId: row.channel_id,
      // An old card may lack a title; the screen names an empty question itself.
      question: row.title ?? '', questionDetail: row.content,
      status: row.status, createdAt: row.created_at, completedAt: row.completed_at,
      resultMessageId: delivery?.message_id ?? null, participants, userBallot, counts };
  }

  /**
   * Opens a new vote in one transaction (spec 5-1 step 5): question row, vote,
   * AI participants, the user's pending ballot when taking part, then the
   * proposal it came from. A running vote in the room (one waiting for the
   * user included) or a proposal that is no longer open in that room throws
   * a named refusal and rolls everything back.
   */
  open(record: OpenVoteRecord): void {
    this.db.transaction(() => {
      const now = Date.now();
      this.assertNoRunningVote(record.channelId);
      this.db.prepare(`INSERT INTO opinion (id, parent_id, meeting_id, channel_id, kind, author_provider_id,
          author_label, title, content, status, round, created_at, updated_at)
        VALUES (?, NULL, NULL, ?, 'user-raised', NULL, ?, ?, NULL, 'pending', 0, ?, ?)`)
        .run(record.questionId, record.channelId, VOTE_QUESTION_AUTHOR_LABEL, record.question, now, now);
      this.insertVote(record.voteId, record.questionId, record.channelId, record.participants, record.openedSeat, now);
      if (record.participate) {
        this.db.prepare("INSERT INTO chat_vote_user_ballots (vote_id, status) VALUES (?, 'pending')")
          .run(record.voteId);
      }
      if (record.proposalId !== null &&
          !this.proposals.markOpened(record.proposalId, record.channelId, now)) {
        throw new ChatVoteOpenRejectedError('proposal_closed', record.channelId);
      }
    })();
  }

  /** True when the room has a vote in `running` status (AI running or waiting for user). */
  hasRunningVote(channelId: string): boolean {
    return this.db.prepare("SELECT 1 FROM chat_votes WHERE channel_id = ? AND status = 'running'")
      .get(channelId) !== undefined;
  }

  /** True when a running or interrupted vote in the room still has a pending user ballot. */
  hasPendingUserBallot(channelId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM chat_votes v
      JOIN chat_vote_user_ballots b ON b.vote_id = v.id
      WHERE v.channel_id = ? AND v.status IN ('running', 'interrupted') AND b.status = 'pending'`)
      .get(channelId) !== undefined;
  }

  private assertNoRunningVote(channelId: string): void {
    // The partial unique index `chat_votes_one_running_per_channel` stays the
    // final guard; this check turns the common case into a named refusal.
    if (this.hasRunningVote(channelId)) {
      throw new ChatVoteOpenRejectedError('vote_running', channelId);
    }
  }

  private insertVote(id: string, questionId: string, channelId: string,
    participants: VoteParticipantSnapshot[], openedSeat: RoomSeat, now: number): void {
    this.db.prepare(`INSERT INTO chat_votes(id,opinion_id,channel_id,status,opened_seat,created_at)
      VALUES (?, ?, ?, 'running', ?, ?)`).run(id, questionId, channelId, openedSeat, now);
    const insert = this.db.prepare(`INSERT INTO chat_vote_participants
      (vote_id,provider_id,display_name,persona,sort_order,status)
      VALUES (?,?,?,?,?,'pending')`);
    participants.forEach((part, i) => insert.run(id, part.providerId, part.displayName, part.persona, i));
  }

  /**
   * Replaces an interrupted vote with a fresh running one in one transaction
   * (spec 2026-10-21 restart §1, unified-vote 5-5). The old AI ballots go with
   * the old vote through ON DELETE CASCADE; the user's ballot and `opened_seat`
   * are carried to the new vote unchanged (a pending one stays pending). Returns
   * false, writing nothing, when the old vote is no longer interrupted; another
   * running vote in the room throws `vote_running` and rolls the delete back.
   */
  replaceInterrupted(oldId: string, id: string, questionId: string, channelId: string,
    participants: VoteParticipantSnapshot[]): boolean {
    return this.db.transaction(() => {
      const oldVote = this.db.prepare("SELECT opened_seat FROM chat_votes WHERE id = ? AND status = 'interrupted'")
        .get(oldId) as { opened_seat: string } | undefined;
      if (!oldVote) return false;
      if (!isRoomSeat(oldVote.opened_seat)) {
        throw new Error(`Invalid opened_seat ${JSON.stringify(oldVote.opened_seat)} for vote ${oldId}`);
      }
      const ballot = this.db.prepare('SELECT status, vote, reason, settled_at FROM chat_vote_user_ballots WHERE vote_id = ?')
        .get(oldId) as BallotRow | undefined;
      const removed = this.db.prepare("DELETE FROM chat_votes WHERE id = ? AND status = 'interrupted'").run(oldId);
      if (removed.changes === 0) return false;
      this.assertNoRunningVote(channelId);
      this.insertVote(id, questionId, channelId, participants, oldVote.opened_seat, Date.now());
      if (ballot) {
        this.db.prepare(`INSERT INTO chat_vote_user_ballots (vote_id, status, vote, reason, settled_at)
          VALUES (?, ?, ?, ?, ?)`).run(id, ballot.status, ballot.vote, ballot.reason, ballot.settled_at);
      }
      return true;
    })();
  }

  /** Conditional update is the late-response gate, including room archive/delete. */
  settleParticipant(voteId: string, providerId: string, result: {
    status: 'submitted' | 'failed'; opinion: string | null;
    vote: ChatVoteValue | null; error: ChatVoteError | null;
    /** Known cause of a `provider_error` failure (spec 2026-10-08 F3), else null. */
    errorCause: ProviderFailureCause | null; errorDetail: string | null;
  }): boolean {
    if (result.errorCause !== null && !isProviderFailureCause(result.errorCause)) {
      throw new Error(`Unknown vote failure cause: ${String(result.errorCause)}`);
    }
    const updated = this.db.prepare(`UPDATE chat_vote_participants
      SET status = ?, opinion = ?, vote = ?, error = ?, error_cause = ?, error_detail = ?
      WHERE vote_id = ? AND provider_id = ? AND status = 'pending' AND ${WRITABLE_RUNNING_VOTE}`)
      .run(result.status, result.opinion, result.vote, result.error, result.errorCause, result.errorDetail,
        voteId, providerId, voteId);
    return updated.changes > 0;
  }

  /**
   * Settles the user's pending ballot and then tries to complete the vote, in
   * one transaction (spec 5-3, 5-4). The same gate as AI ballots refuses a
   * late write; false means nothing changed.
   */
  settleUserBallot(voteId: string, settlement: UserBallotSettlement): boolean {
    return this.db.transaction(() => {
      const vote = settlement.status === 'submitted' ? settlement.vote : null;
      const reason = settlement.status === 'submitted' ? settlement.reason : null;
      const updated = this.db.prepare(`UPDATE chat_vote_user_ballots
        SET status = ?, vote = ?, reason = ?, settled_at = ?
        WHERE vote_id = ? AND status = 'pending' AND ${WRITABLE_RUNNING_VOTE}`)
        .run(settlement.status, vote, reason, Date.now(), voteId, voteId);
      if (updated.changes === 0) return false;
      this.complete(voteId);
      return true;
    })();
  }

  /** Completes a running vote once no AI and no user ballot is pending. */
  complete(voteId: string): void {
    this.db.prepare(`UPDATE chat_votes SET status='completed', completed_at=?
      WHERE id=? AND status='running'
        AND NOT EXISTS (SELECT 1 FROM chat_vote_participants WHERE vote_id=? AND status='pending')
        AND NOT EXISTS (SELECT 1 FROM chat_vote_user_ballots WHERE vote_id=? AND status='pending')`)
      .run(Date.now(), voteId, voteId, voteId);
  }

  /** Room archive/delete: every running vote stops, one waiting for the user included (spec 5-5). */
  interruptChannel(channelId: string): void {
    this.db.transaction(() => {
      this.db.prepare(`UPDATE chat_vote_participants SET status='failed',error='interrupted',error_cause=NULL,error_detail=NULL
        WHERE status='pending' AND vote_id IN
          (SELECT id FROM chat_votes WHERE channel_id=? AND status='running')`).run(channelId);
      this.db.prepare(`UPDATE chat_votes SET status='interrupted',completed_at=?
        WHERE channel_id=? AND status='running'`).run(Date.now(), channelId);
    })();
  }

  /**
   * App start and shutdown (spec 5-5): a running vote with a waiting AI has
   * no live model call to resume and is interrupted. A vote waiting only for
   * the user has no model call either and keeps running, so the user can
   * still answer after a restart. A running vote whose ballots are all in
   * (stopped between the last ballot and completing) is completed.
   */
  interruptRunning(): void {
    this.db.transaction(() => {
      const now = Date.now();
      const stalled = this.db.prepare(`SELECT id FROM chat_votes v WHERE v.status='running' AND EXISTS
        (SELECT 1 FROM chat_vote_participants p WHERE p.vote_id = v.id AND p.status='pending')`)
        .all() as Array<{ id: string }>;
      const failPending = this.db.prepare(`UPDATE chat_vote_participants
        SET status='failed',error='interrupted',error_cause=NULL,error_detail=NULL
        WHERE vote_id=? AND status='pending'`);
      const interrupt = this.db.prepare("UPDATE chat_votes SET status='interrupted',completed_at=? WHERE id=?");
      for (const { id } of stalled) {
        failPending.run(id);
        interrupt.run(now, id);
      }
      const settled = this.db.prepare("SELECT id FROM chat_votes WHERE status='running'").all() as Array<{ id: string }>;
      for (const { id } of settled) this.complete(id);
    })();
  }
}
