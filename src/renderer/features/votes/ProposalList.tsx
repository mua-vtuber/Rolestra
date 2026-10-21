/**
 * ProposalList — the open AI vote proposals of a writable room (spec
 * 2026-10-21 unified-vote 6-3, 8-3). Newest first. Each one shows who
 * proposed it and its text, with "open as a vote" (the open dialog, filled
 * in) and "dismiss". Nothing is drawn while there is no open proposal; a
 * failed read is shown with its cause.
 */
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import type { ChatVoteProposal } from '../../../shared/chat-vote-types';

export interface ProposalListProps {
  proposals: ChatVoteProposal[] | null;
  error: Error | null;
  onOpen: (proposal: ChatVoteProposal) => void;
  dismiss: (proposalId: string) => Promise<void>;
}

export function ProposalList({ proposals, error, onOpen, dismiss }: ProposalListProps): ReactElement | null {
  const { t } = useTranslation();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);
  const running = useRef(false);

  const runDismiss = async (proposalId: string): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setBusyId(proposalId);
    setFailedId(null);
    try {
      await dismiss(proposalId);
    } catch {
      // The proposal stays on screen with the error beside it, ready for a retry.
      setFailedId(proposalId);
    } finally {
      running.current = false;
      setBusyId(null);
    }
  };

  if (error !== null) {
    return (
      <p data-testid="vote-proposals-error" role="alert" className="text-xs text-danger-text">
        {t('messenger.vote.error', { message: error.message })}
      </p>
    );
  }
  if (proposals === null || proposals.length === 0) return null;

  return (
    <section data-testid="vote-proposals" aria-label={t('messenger.vote.proposals.heading')}
      className="flex flex-col gap-1.5 text-[11px]">
      <p className="text-[10px] font-semibold text-fg-muted">{t('messenger.vote.proposals.heading')}</p>
      <ul className="flex flex-col gap-1.5">
        {proposals.map((proposal) => (
          <li key={proposal.id} data-testid="vote-proposal" data-proposal-id={proposal.id}
            className="flex min-w-0 flex-col gap-1 rounded border border-border-soft bg-sunk px-2 py-1.5">
            <span className="text-[10px] text-fg-muted">
              {t('messenger.vote.proposals.from', { name: proposal.proposerName })}
            </span>
            <span data-testid="vote-proposal-question" className="min-w-0 whitespace-pre-wrap break-words text-fg">
              {proposal.question}
            </span>
            {failedId === proposal.id ? (
              <p data-testid="vote-proposal-error" role="alert" className="text-xs text-danger-text">
                {t('messenger.vote.proposals.dismissError')}
              </p>
            ) : null}
            <div className="flex justify-end gap-1">
              <button type="button" data-testid="vote-proposal-dismiss" disabled={busyId !== null}
                onClick={() => { void runDismiss(proposal.id); }}
                className="rounded border border-border px-2 py-0.5 text-[11px] text-fg-muted disabled:opacity-50">
                {t('messenger.vote.proposals.dismiss')}
              </button>
              <button type="button" data-testid="vote-proposal-open" disabled={busyId !== null}
                onClick={() => onOpen(proposal)}
                className="rounded border border-brand px-2 py-0.5 text-[11px] font-semibold text-brand-text disabled:opacity-50">
                {t('messenger.vote.proposals.open')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
