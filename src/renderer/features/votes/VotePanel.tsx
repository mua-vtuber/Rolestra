/**
 * VotePanel — the votes of a chat room, under the member list (spec
 * 2026-10-21 unified-vote 8-3).
 *
 * Header "votes" + count, then the open AI proposals (writable room only),
 * then the votes newest first. A failed read shows its cause; it never reads
 * as an empty list. An archived room shows the record only: no proposals,
 * buttons or ballot form. `MemberPanel` mounts it with `key={channelId}`, and
 * the hooks keep every answer with its own room as well.
 */
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { Card, CardBody, CardHeader } from '../../components/primitives';
import { useRoomVotes } from '../../hooks/use-room-votes';
import { useVoteProposals } from '../../hooks/use-vote-proposals';
import type { ChatVoteProposal } from '../../../shared/chat-vote-types';
import { OpenVoteDialog } from './OpenVoteDialog';
import { ProposalList } from './ProposalList';
import { VoteItem } from './VoteItem';

export interface VotePanelProps {
  channelId: string;
  readOnly: boolean;
}

export function VotePanel({ channelId, readOnly }: VotePanelProps): ReactElement {
  const { t } = useTranslation();
  const { votes, error, perform } = useRoomVotes(channelId);
  const proposals = useVoteProposals(readOnly ? null : channelId);
  const [openFrom, setOpenFrom] = useState<ChatVoteProposal | null>(null);

  return (
    <Card data-testid="vote-panel" data-channel-id={channelId} className="flex min-h-0 flex-col">
      <CardHeader heading={t('messenger.vote.heading')} action={votes !== null ? (
        <span data-testid="vote-panel-count" className="text-xs text-fg-muted">
          {t('messenger.vote.voteCount', { count: votes.length })}
        </span>
      ) : undefined} />
      <CardBody className="flex min-h-0 flex-col gap-2 overflow-y-auto">
        {!readOnly ? (
          <ProposalList proposals={proposals.proposals} error={proposals.error}
            onOpen={setOpenFrom} dismiss={proposals.dismiss} />
        ) : null}
        {error !== null ? (
          <p data-testid="vote-panel-error" role="alert" className="text-xs text-danger-text">
            {t('messenger.vote.error', { message: error.message })}
          </p>
        ) : null}
        {votes === null && error === null ? (
          <p data-testid="vote-panel-loading" className="text-xs text-fg-muted">{t('messenger.vote.loading')}</p>
        ) : null}
        {votes !== null && votes.length === 0 ? (
          <p data-testid="vote-panel-empty" className="text-xs text-fg-muted">
            {readOnly ? t('messenger.vote.emptyArchived') : t('messenger.vote.empty')}
          </p>
        ) : null}
        {votes !== null && votes.length > 0 ? (
          <ul data-testid="vote-list" className="flex flex-col gap-1.5">
            {votes.map((vote) => (
              <VoteItem key={vote.questionId} vote={vote} readOnly={readOnly} perform={perform} />
            ))}
          </ul>
        ) : null}
      </CardBody>
      {!readOnly && openFrom !== null ? (
        <OpenVoteDialog key={openFrom.id} open channelId={channelId}
          proposal={{ id: openFrom.id, proposerName: openFrom.proposerName, question: openFrom.question }}
          onOpenChange={(next) => { if (!next) setOpenFrom(null); }} />
      ) : null}
    </Card>
  );
}
