import type Database from 'better-sqlite3';
import type { ChatVoteProposal } from '../../shared/chat-vote-types';

/** One proposal to store, from one `[##question]` of an AI's public room message. */
export interface NewChatVoteProposal {
  id: string;
  channelId: string;
  messageId: string;
  /** Kept for the record only: never shown and never sent to a model. */
  proposerProviderId: string;
  /** The proposer's room display name at this moment. */
  proposerName: string;
  question: string;
  createdAt: number;
}

interface ProposalRow {
  id: string; channel_id: string; proposer_name: string; question: string; created_at: number;
}

/**
 * AI vote proposals (`chat_vote_proposals`, migration 043; spec 2026-10-21
 * unified-vote §6). No model input builder reads this table: whether a
 * proposal is open, dismissed or opened is never told to an AI (6-2).
 */
export class ChatVoteProposalRepository {
  constructor(private readonly db: Database.Database) {}

  /**
   * Stores every proposal of one message in one transaction and returns how
   * many rows were added. An open proposal with the same text in the same
   * room already stands for it, so that row is left out (partial unique
   * index); any other failure, such as a blank question, throws.
   */
  insertOpen(proposals: readonly NewChatVoteProposal[]): number {
    const insert = this.db.prepare(`INSERT INTO chat_vote_proposals
      (id, channel_id, message_id, proposer_provider_id, proposer_name, question, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
      ON CONFLICT(channel_id, question) WHERE status = 'open' DO NOTHING`);
    return this.db.transaction(() => proposals.reduce((added, item) => added + insert.run(
      item.id, item.channelId, item.messageId, item.proposerProviderId, item.proposerName,
      item.question, item.createdAt,
    ).changes, 0))();
  }

  /** Open proposals of one room, newest first. */
  listOpen(channelId: string): ChatVoteProposal[] {
    return (this.db.prepare(`SELECT id, channel_id, proposer_name, question, created_at
      FROM chat_vote_proposals WHERE channel_id = ? AND status = 'open'
      ORDER BY created_at DESC, rowid DESC`).all(channelId) as ProposalRow[])
      .map((row) => ({ id: row.id, channelId: row.channel_id, proposerName: row.proposer_name,
        question: row.question, createdAt: row.created_at }));
  }

  /** The room a proposal belongs to, whatever its status; null when there is no such proposal. */
  channelOf(proposalId: string): string | null {
    const row = this.db.prepare('SELECT channel_id FROM chat_vote_proposals WHERE id = ?')
      .get(proposalId) as { channel_id: string } | undefined;
    return row?.channel_id ?? null;
  }

  /** Closes an open proposal the user dismissed. False when it is not open in that room. */
  dismiss(proposalId: string, channelId: string, now: number): boolean {
    return this.resolve(proposalId, channelId, 'dismissed', now);
  }

  /**
   * Marks an open proposal as opened. Called inside the vote-open
   * transaction (spec 5-1 step 5), so a false result rolls the vote back.
   */
  markOpened(proposalId: string, channelId: string, now: number): boolean {
    return this.resolve(proposalId, channelId, 'opened', now);
  }

  private resolve(proposalId: string, channelId: string, status: 'dismissed' | 'opened', now: number): boolean {
    return this.db.prepare(`UPDATE chat_vote_proposals SET status = ?, resolved_at = ?
      WHERE id = ? AND channel_id = ? AND status = 'open'`)
      .run(status, now, proposalId, channelId).changes > 0;
  }
}
