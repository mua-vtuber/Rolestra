/**
 * UserBallotForm — the user's own ballot in a vote they joined (spec
 * 2026-10-21 unified-vote 5-3, 5-4, 8-3). Shown only while the ballot is
 * waiting, the vote is running and the room is writable.
 *
 * One of agree / oppose / abstain, an optional reason (blank sends `null`,
 * anything else is trimmed; over `CHAT_VOTE_USER_REASON_MAX_CHARS` keeps the
 * submit button off), then "submit" or "end without my ballot". A ballot
 * cannot be changed once sent. A refusal from main
 * (`vote_ballot_rejected:<code>`) reads as that code's sentence; any other
 * failure shows the generic ballot error.
 */
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { ChoiceGroup, ChoiceItem } from '../../components/primitives/choice-group';
import {
  CHAT_VOTE_USER_REASON_MAX_CHARS, CHAT_VOTE_VALUES, voteBallotRejectionOf,
  type ChatVoteValue,
} from '../../../shared/chat-vote-types';
import { roomControlRejectionOf } from '../../../shared/room-control-types';
import type { VoteAction } from '../../hooks/use-room-votes';
import { roomControlErrorKey } from '../rooms/room-control-errors';

export interface UserBallotFormProps {
  questionId: string;
  perform: (questionId: string, action: VoteAction) => Promise<void>;
}

type BallotFailure = { reason: string; key: string | null };

export function UserBallotForm({ questionId, perform }: UserBallotFormProps): ReactElement {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<ChatVoteValue | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<'submit' | 'skip' | null>(null);
  const [failure, setFailure] = useState<BallotFailure | null>(null);
  const running = useRef(false);

  const reasonLength = reason.trim().length;
  const reasonTooLong = reasonLength > CHAT_VOTE_USER_REASON_MAX_CHARS;

  const run = async (kind: 'submit' | 'skip', action: VoteAction): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setBusy(kind);
    setFailure(null);
    try {
      await perform(questionId, action);
    } catch (error) {
      const rejection = voteBallotRejectionOf(error);
      if (rejection !== null) {
        setFailure({ reason: rejection, key: `messenger.vote.ballotRejected.${rejection}` });
      } else {
        const controlKey = roomControlErrorKey('ballot', error);
        setFailure(
          controlKey !== null
            ? { reason: roomControlRejectionOf(error) ?? 'unknown', key: controlKey }
            : { reason: 'unknown', key: null },
        );
      }
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  const submit = (): void => {
    if (choice === null || reasonTooLong) return;
    void run('submit', { kind: 'submitBallot', vote: choice, reason: reasonLength > 0 ? reason.trim() : null });
  };

  return (
    <form data-testid="vote-ballot-form" data-question-id={questionId}
      className="flex flex-col gap-1.5 rounded border border-brand bg-elev px-1.5 py-1.5"
      onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <p className="text-[11px] font-semibold text-fg">{t('messenger.vote.ballot.heading')}</p>
      <ChoiceGroup value={choice ?? ''} disabled={busy !== null}
        aria-label={t('messenger.vote.ballot.choiceAria')} className="gap-1"
        onValueChange={(value) => {
          const picked = CHAT_VOTE_VALUES.find((entry) => entry === value);
          if (picked) setChoice(picked);
        }}>
        {CHAT_VOTE_VALUES.map((value) => (
          <ChoiceItem key={value} value={value} data-testid={`vote-ballot-choice-${value}`}
            className="h-7 px-2 text-[11px]">
            {t(`messenger.vote.choice.${value}`)}
          </ChoiceItem>
        ))}
      </ChoiceGroup>
      <label className="flex flex-col gap-0.5">
        <span className="text-[10px] text-fg-muted">{t('messenger.vote.ballot.reasonLabel')}</span>
        <textarea data-testid="vote-ballot-reason" value={reason} rows={2} disabled={busy !== null}
          placeholder={t('messenger.vote.ballot.reasonPlaceholder')} aria-invalid={reasonTooLong}
          onChange={(event) => setReason(event.target.value)}
          className="resize-y rounded border border-border bg-canvas px-1.5 py-1 text-[11px] text-fg focus:outline-none focus:ring-1 focus:ring-brand" />
        <span data-testid="vote-ballot-reason-count"
          className={`self-end text-[10px] ${reasonTooLong ? 'text-danger-text' : 'text-fg-muted'}`}>
          {t('messenger.vote.ballot.reasonCount', { length: reasonLength, max: CHAT_VOTE_USER_REASON_MAX_CHARS })}
        </span>
      </label>
      {failure !== null ? (
        <p data-testid="vote-ballot-error" data-reason={failure.reason} role="alert" className="text-xs text-danger-text">
          {failure.key !== null ? t(failure.key) : t('messenger.vote.ballotError')}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-1">
        <button type="button" data-testid="vote-ballot-skip" disabled={busy !== null}
          onClick={() => { void run('skip', { kind: 'skipBallot' }); }}
          className="rounded border border-border px-2 py-0.5 text-[11px] text-fg-muted disabled:opacity-50">
          {busy === 'skip' ? t('messenger.vote.ballot.skipping') : t('messenger.vote.ballot.skip')}
        </button>
        <button type="submit" data-testid="vote-ballot-submit" disabled={busy !== null || choice === null || reasonTooLong}
          className="rounded border border-brand px-2 py-0.5 text-[11px] font-semibold text-brand-text disabled:opacity-50">
          {busy === 'submit' ? t('messenger.vote.ballot.submitting') : t('messenger.vote.ballot.submit')}
        </button>
      </div>
    </form>
  );
}
