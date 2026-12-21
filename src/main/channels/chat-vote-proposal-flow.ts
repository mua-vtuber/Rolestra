import { randomUUID } from 'node:crypto';
import type { Message } from '../../shared/message-types';
import { parseDoubleHash } from '../../shared/parsers/double-hash-parser';
import { tryGetLogger } from '../log/logger-accessor';
import type { ChatVoteProposalRepository } from '../meetings/chat-vote-proposal-repository';
import type { ChannelService } from './channel-service';
import { buildChatErrorMeta } from './chat-error-meta';
import type { MessageService } from './message-service';

export interface ChatVoteProposalFlowDeps {
  channelService: Pick<ChannelService, 'get'>;
  roomService: {
    get(channelId: string): { archivedAt: number | null } | null;
    listMembers(channelId: string): Array<{ providerId: string; displayName: string }>;
  };
  proposals: Pick<ChatVoteProposalRepository, 'insertOpen'>;
  /** Appends the observer-only failure notice when a proposal cannot be stored. */
  messageService: Pick<MessageService, 'append'>;
}

/**
 * AI vote proposals (spec 2026-10-21 unified-vote 6-1): every `[##question]`
 * in a public AI message of an open chat room becomes one proposal the user
 * may open as a vote. Nothing else makes proposals: user messages, whispers
 * and whisper replies and system rows are skipped, and vote calls store
 * no messages. Proposals are never part of any model input (6-2).
 *
 * Runs inside the message listener registered before the stream bridge
 * (`bootstrap/chat-event-bridges.ts`), so a proposal is stored before the
 * renderer hears about its message. It never throws: the message is already
 * stored, and a failure is logged and shown to the observer as the code
 * `vote_proposal_failed` (a `meta.chatError` row, which every model input
 * leaves out).
 */
export class ChatVoteProposalFlow {
  constructor(private readonly deps: ChatVoteProposalFlowDeps) {}

  onMessage(message: Message): void {
    if (message.visibility !== 'public' || message.authorKind !== 'member' || message.role !== 'assistant') return;
    const channel = this.deps.channelService.get(message.channelId);
    if (!channel) {
      tryGetLogger()?.warn({
        component: 'chat-vote-proposal-flow',
        action: 'channel-missing',
        result: 'failure',
        metadata: { channelId: message.channelId, messageId: message.id },
      });
      return;
    }
    if (channel.projectId !== null || channel.kind !== 'user') return;
    const room = this.deps.roomService.get(channel.id);
    if (!room || room.archivedAt !== null) return;
    const matches = parseDoubleHash(message.content);
    if (matches.length === 0) return;

    try {
      const proposer = this.deps.roomService.listMembers(channel.id)
        .find((member) => member.providerId === message.authorId);
      if (!proposer) throw new Error(`Vote proposer ${message.authorId} is not a member of room ${channel.id}`);
      const createdAt = Date.now();
      const added = this.deps.proposals.insertOpen(matches.map((match) => ({
        id: randomUUID(), channelId: channel.id, messageId: message.id,
        proposerProviderId: proposer.providerId, proposerName: proposer.displayName,
        question: match.body, createdAt,
      })));
      tryGetLogger()?.info({
        component: 'chat-vote-proposal-flow',
        action: 'proposals-stored',
        result: 'success',
        metadata: { channelId: channel.id, messageId: message.id, found: matches.length, added },
      });
    } catch (err) {
      tryGetLogger()?.warn({
        component: 'chat-vote-proposal-flow',
        action: 'store-failed',
        result: 'failure',
        metadata: {
          channelId: channel.id,
          messageId: message.id,
          error: err instanceof Error ? err.message : String(err),
        },
      });
      // Stores a code, never a sentence; the renderer translates it. A second
      // failure (the room closed meanwhile) is logged too: the message itself
      // is already stored and its delivery must not break.
      try {
        this.deps.messageService.append({
          channelId: channel.id, meetingId: null, authorId: 'system', authorKind: 'system',
          role: 'system', content: 'vote_proposal_failed',
          meta: buildChatErrorMeta({ code: 'vote_proposal_failed', scope: 'public_turn' }),
        });
      } catch (noticeErr) {
        tryGetLogger()?.warn({
          component: 'chat-vote-proposal-flow',
          action: 'notice-append-failed',
          result: 'failure',
          metadata: {
            channelId: channel.id,
            messageId: message.id,
            error: noticeErr instanceof Error ? noticeErr.message : String(noticeErr),
          },
        });
      }
    }
  }
}
