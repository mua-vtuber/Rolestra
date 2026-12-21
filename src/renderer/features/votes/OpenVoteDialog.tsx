/**
 * OpenVoteDialog — opens a vote in a chat room (spec 2026-10-21 unified-vote
 * 8-2). The room menu, the chat-list menu and an AI proposal all use it; a
 * proposal fills the question in, and the user may still change it.
 *
 * The question is counted after trimming, the way main checks it: empty or
 * over `CHAT_VOTE_QUESTION_MAX_CHARS` keeps the start button off (over the
 * limit also says to shorten it — nothing is cut quietly). "Take part" is
 * off by default (§14 Q3). A refusal from main (`vote_open_rejected:<code>`)
 * reads as that code's sentence; any other failure shows the generic text
 * and keeps the dialog and its input. After a success the room's vote panel
 * is told to read its votes and proposals again.
 */
import * as Dialog from '@radix-ui/react-dialog';
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { notifyVotesChanged } from '../../hooks/vote-invalidation-bus';
import { invoke } from '../../ipc/invoke';
import { roomAutoRunStateOf, useRoomAutoRunStore } from '../../stores/room-auto-run-store';
import { useRoomStateStore } from '../../stores/room-state-store';
import {
  CHAT_VOTE_QUESTION_MAX_CHARS, voteOpenRejectionOf,
} from '../../../shared/chat-vote-types';
import { roomControlRejectionOf } from '../../../shared/room-control-types';
import { roomControlErrorKey } from '../rooms/room-control-errors';

/** The proposal a dialog was opened from. */
export interface OpenVoteProposal {
  id: string;
  proposerName: string;
  question: string;
}

export interface OpenVoteDialogProps {
  open: boolean;
  channelId: string;
  onOpenChange: (open: boolean) => void;
  proposal?: OpenVoteProposal | null;
}

type OpenFailure = { reason: string; key: string | null };

export function OpenVoteDialog({ open, channelId, onOpenChange, proposal = null }: OpenVoteDialogProps): ReactElement {
  const { t } = useTranslation();
  const [question, setQuestion] = useState(proposal?.question ?? '');
  const [participate, setParticipate] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<OpenFailure | null>(null);
  const submitting = useRef(false);
  const opened = useRef(false);

  const isSpectator = useRoomStateStore((state) => state.rooms[channelId]?.userSeat === 'spectator');
  const autoRun = useRoomAutoRunStore((state) => roomAutoRunStateOf(state.byRoom, channelId));
  const autoRunBusy = autoRun.kind === 'running' || autoRun.kind === 'pausing';
  const effectiveParticipate = isSpectator ? false : participate;

  const length = question.trim().length;
  const tooLong = length > CHAT_VOTE_QUESTION_MAX_CHARS;
  const valid = length > 0 && !tooLong;

  const submit = async (): Promise<void> => {
    if (!valid || submitting.current || opened.current) return;
    submitting.current = true;
    setPending(true);
    setFailure(null);
    try {
      await invoke('vote:open', {
        channelId, question: question.trim(), participate: effectiveParticipate, proposalId: proposal?.id ?? null,
      });
      opened.current = true;
      notifyVotesChanged(channelId);
      onOpenChange(false);
    } catch (reason) {
      const rejection = voteOpenRejectionOf(reason);
      if (rejection !== null) {
        setFailure({ reason: rejection, key: `messenger.vote.openRejected.${rejection}` });
        // The proposal list on screen is stale: read it again so the closed one leaves.
        if (rejection === 'proposal_closed') notifyVotesChanged(channelId);
      } else {
        const controlKey = roomControlErrorKey('voteOpen', reason);
        setFailure(
          controlKey !== null
            ? { reason: roomControlRejectionOf(reason) ?? 'unknown', key: controlKey }
            : { reason: 'unknown', key: null },
        );
      }
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content data-testid="open-vote-dialog" data-channel-id={channelId}
          data-proposal-id={proposal?.id ?? ''}
          {...(proposal === null ? { 'aria-describedby': undefined } : {})}
          className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-panel border border-border bg-canvas p-5 text-fg shadow-panel">
          <Dialog.Title className="font-display text-base font-semibold">{t('messenger.vote.open.title')}</Dialog.Title>
          {proposal !== null ? (
            <Dialog.Description data-testid="open-vote-from-proposal" className="mt-1 text-xs text-fg-muted">
              {t('messenger.vote.open.fromProposal', { name: proposal.proposerName })}
            </Dialog.Description>
          ) : null}
          <form className="mt-4 flex flex-col gap-3"
            onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{t('messenger.vote.open.questionLabel')}</span>
              <textarea data-testid="open-vote-question" value={question} rows={3} disabled={pending} autoFocus
                placeholder={t('messenger.vote.open.questionPlaceholder')}
                aria-invalid={tooLong}
                onChange={(event) => { setQuestion(event.target.value); setFailure(null); }}
                className="resize-y rounded-panel border border-border bg-elev px-3 py-2 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-brand" />
              <span data-testid="open-vote-count"
                className={`self-end text-xs ${tooLong ? 'text-danger-text' : 'text-fg-muted'}`}>
                {t('messenger.vote.open.questionCount', { length, max: CHAT_VOTE_QUESTION_MAX_CHARS })}
              </span>
              {tooLong ? (
                <span data-testid="open-vote-too-long" role="alert" className="text-xs text-danger-text">
                  {t('messenger.vote.open.questionTooLong', { max: CHAT_VOTE_QUESTION_MAX_CHARS })}
                </span>
              ) : null}
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" data-testid="open-vote-participate" checked={effectiveParticipate}
                disabled={pending || isSpectator}
                onChange={(event) => setParticipate(event.target.checked)}
                className="mt-0.5 accent-brand" />
              <span className="flex flex-col gap-0.5">
                <span>{t('messenger.vote.open.participate')}</span>
                <span className="text-xs text-fg-muted">{t('messenger.vote.open.participateHelp')}</span>
                {isSpectator ? (
                  <span data-testid="open-vote-participate-disabled-spectator" className="text-xs text-fg-muted">
                    {t('messenger.vote.open.participateDisabledSpectator')}
                  </span>
                ) : null}
              </span>
            </label>
            {autoRunBusy ? (
              <p data-testid="open-vote-pauses-auto-run" className="text-xs text-fg-muted">
                {t('messenger.vote.open.pausesAutoRun')}
              </p>
            ) : null}
            {failure !== null ? (
              <p data-testid="open-vote-error" data-reason={failure.reason} role="alert" className="text-sm text-danger-text">
                {failure.key !== null ? t(failure.key) : t('messenger.vote.open.generic')}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <button type="button" data-testid="open-vote-cancel" disabled={pending} onClick={() => onOpenChange(false)}
                className="rounded-panel px-3 py-2 text-sm">{t('messenger.vote.open.cancel')}</button>
              <button type="submit" data-testid="open-vote-submit" disabled={!valid || pending}
                className="rounded-panel bg-brand px-3 py-2 text-sm text-brand-fg disabled:opacity-40">
                {pending ? t('messenger.vote.open.submitting') : t('messenger.vote.open.submit')}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
