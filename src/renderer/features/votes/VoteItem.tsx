/**
 * VoteItem — one vote in the room's vote panel (spec 2026-10-21 unified-vote
 * 8-3).
 *
 * Shows the question (an old card vote adds the card body), the phase from
 * `chatVotePhase`, the counts, the user's row when they joined, and one row
 * per AI.
 *
 * Hiding (§14 Q2): in a vote the user joined, while their ballot is still
 * `pending`, each AI row shows only submitted / waiting / failed and the
 * counts show only submitted / waiting / failed — no agree / oppose /
 * abstain, no reasons. Everything shows once the user submits or skips. A
 * watched vote is never hidden. This is screen-only: `vote:get` /
 * `vote:list` carry everything, since this is the user's own screen.
 *
 * Buttons (writable room only): the ballot form, "start again" for an
 * interrupted vote, "send result" for a completed one. An archived room
 * shows the record only.
 */
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import {
  chatVotePhase, voteOpenRejectionOf, type ChatVote,
} from '../../../shared/chat-vote-types';
import type { VoteAction } from '../../hooks/use-room-votes';
import { useUserDisplayName } from '../../hooks/use-user-display-name';
import { failureCauseText } from '../messenger/failure-cause-text';
import { roomControlErrorKey } from '../rooms/room-control-errors';
import { UserBallotForm } from './UserBallotForm';

export interface VoteItemProps {
  vote: ChatVote;
  readOnly: boolean;
  perform: (questionId: string, action: VoteAction) => Promise<void>;
}

/** True while the user's own ballot hides the AI choices of this vote. */
export function hidesAiChoices(vote: Pick<ChatVote, 'userBallot'>): boolean {
  return vote.userBallot?.status === 'pending';
}

const BUTTON_CLASS =
  'rounded border border-brand px-2 py-0.5 text-[11px] font-semibold text-brand-text disabled:opacity-50';

export function VoteItem({ vote, readOnly, perform }: VoteItemProps): ReactElement {
  const { t } = useTranslation();
  const phase = chatVotePhase(vote);
  const hidden = hidesAiChoices(vote);
  const ballot = vote.userBallot;
  const userName = useUserDisplayName();
  const [busy, setBusy] = useState<'restart' | 'sendResult' | null>(null);
  // A refused restart keeps main's reason code (another vote running, no AI
  // left), so the row can say why instead of only "try again".
  const [failure, setFailure] = useState<
    { kind: 'restart' | 'sendResult'; key: string | null } | null
  >(null);
  const running = useRef(false);

  const run = async (kind: 'restart' | 'sendResult'): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setBusy(kind);
    setFailure(null);
    try {
      await perform(vote.questionId, { kind });
    } catch (error) {
      // The action failed: the row says so and the button stays for a retry.
      let key: string | null = null;
      if (kind === 'restart') {
        const rejection = voteOpenRejectionOf(error);
        key = rejection !== null
          ? `messenger.vote.openRejected.${rejection}`
          : roomControlErrorKey('voteRestart', error);
      } else {
        key = roomControlErrorKey('voteSendResult', error);
      }
      setFailure({ kind, key });
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  const submitted = vote.counts.agree + vote.counts.oppose + vote.counts.abstain;
  const shownCounts = hidden
    ? { submitted, pending: vote.counts.pending, failed: vote.counts.failed }
    : { agree: vote.counts.agree, oppose: vote.counts.oppose, abstain: vote.counts.abstain,
      pending: vote.counts.pending, failed: vote.counts.failed };
  const countParts = Object.entries(shownCounts)
    .map(([key, count]) => ({ key, text: t(`messenger.vote.count.${key}`, { count }) }));

  return (
    <li data-testid="vote-item" data-question-id={vote.questionId} data-vote-id={vote.id} data-phase={phase}
      data-hidden={hidden ? 'true' : 'false'}
      className="flex min-w-0 flex-col gap-1.5 rounded border border-border bg-elev px-2 py-1.5 text-[11px]">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span data-testid="vote-question" className="min-w-0 whitespace-pre-wrap break-words font-medium text-fg">
          {vote.question.trim() || t('messenger.vote.untitled')}
        </span>
        {vote.questionDetail ? (
          <div data-testid="vote-question-detail"
            className="max-h-32 min-w-0 overflow-auto whitespace-pre-wrap break-words text-fg-muted">
            {vote.questionDetail}
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span data-testid="vote-phase" className="text-[10px] text-fg-muted">{t(`messenger.vote.phase.${phase}`)}</span>
        {!readOnly && phase === 'interrupted' ? (
          <button type="button" data-testid="vote-restart" disabled={busy !== null}
            onClick={() => { void run('restart'); }} className={BUTTON_CLASS}>
            {busy === 'restart' ? t('messenger.vote.restarting') : t('messenger.vote.restart')}
          </button>
        ) : null}
        {!readOnly && phase === 'completed' ? (
          <button type="button" data-testid="vote-send-result"
            disabled={busy !== null || vote.resultMessageId !== null}
            onClick={() => { void run('sendResult'); }} className={BUTTON_CLASS}>
            {vote.resultMessageId !== null ? t('messenger.vote.sent')
              : busy === 'sendResult' ? t('messenger.vote.sending') : t('messenger.vote.sendResult')}
          </button>
        ) : null}
      </div>
      {failure !== null ? (
        <p data-testid="vote-action-error" role="alert" className="text-xs text-danger-text">
          {failure.key !== null ? t(failure.key)
            : failure.kind === 'restart' ? t('messenger.vote.restartError') : t('messenger.vote.sendError')}
        </p>
      ) : null}
      <div data-testid="vote-counts" className="flex flex-wrap gap-x-2 text-[10px] text-fg-muted">
        {countParts.map((part) => <span key={part.key} data-count={part.key}>{part.text}</span>)}
        {!hidden && vote.counts.skipped > 0 ? <span>{t('messenger.vote.skippedLine')}</span> : null}
      </div>
      {hidden ? (
        <p data-testid="vote-hidden-note" className="text-[10px] text-fg-muted">{t('messenger.vote.hiddenUntilMyBallot')}</p>
      ) : null}
      {ballot !== null ? (
        <div data-testid="vote-user-row" data-status={ballot.status}
          className="rounded border border-border-soft bg-sunk px-1.5 py-1">
          <div className="flex justify-between gap-2 font-medium text-fg">
            <span data-testid="vote-user-name" data-user-name-status={userName.status}
              className="min-w-0 break-words">{userName.text}</span>
            <span>{ballot.status === 'submitted' && ballot.vote ? t(`messenger.vote.choice.${ballot.vote}`)
              : ballot.status === 'skipped' ? t('messenger.vote.skippedLine') : t('messenger.vote.meNotYet')}</span>
          </div>
          {ballot.reason ? (
            <p className="mt-0.5 min-w-0 whitespace-pre-wrap break-words text-fg-muted">{ballot.reason}</p>
          ) : null}
        </div>
      ) : null}
      {!readOnly && ballot?.status === 'pending' && vote.status === 'running' ? (
        <UserBallotForm questionId={vote.questionId} perform={perform} />
      ) : null}
      <ul className="space-y-1">
        {vote.participants.map((participant) => (
          <li key={participant.providerId} data-testid="vote-participant" data-provider-id={participant.providerId}
            data-status={participant.status}
            className="rounded border border-border-soft bg-sunk px-1.5 py-1">
            <div className="flex justify-between gap-2 font-medium text-fg">
              <span className="min-w-0 break-words">{participant.displayName}</span>
              <span data-testid="vote-participant-choice">{!hidden && participant.vote
                ? t(`messenger.vote.choice.${participant.vote}`)
                : t(`messenger.vote.participantStatus.${participant.status}`)}</span>
            </div>
            {!hidden && participant.opinion ? (
              <p className="mt-0.5 min-w-0 whitespace-pre-wrap break-words text-fg-muted">{participant.opinion}</p>
            ) : null}
            {participant.error ? (
              <p className="mt-0.5 text-danger-text">{t(`messenger.vote.failure.${participant.error}`)}</p>
            ) : null}
            {participant.errorCause ? (
              <p data-testid="vote-participant-cause" className="mt-0.5 text-[10px] text-fg-muted">
                {failureCauseText(t, participant.errorCause, participant.errorDetail)}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </li>
  );
}
