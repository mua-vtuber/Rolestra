/**
 * WhisperRecipientList — the room participants shown above the composer
 * after a leading "@" (spec 2026-10-18 user-whispers 10-1). The composer
 * owns the filter, the highlight and the keys (arrows, Enter, Tab, Escape);
 * this list only draws them and reports a click. A pick never sends.
 */
import { clsx } from 'clsx';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import type { WhisperCandidate } from './whisper-input';

export interface WhisperRecipientListProps {
  candidates: readonly WhisperCandidate[];
  highlightIndex: number;
  onPick: (candidate: WhisperCandidate) => void;
}

export function WhisperRecipientList({
  candidates,
  highlightIndex,
  onPick,
}: WhisperRecipientListProps): ReactElement {
  const { t } = useTranslation();
  return (
    <ul role="listbox" data-testid="composer-whisper-list" aria-label={t('messenger.composer.whisperRecipientList')}
      className="flex max-h-48 flex-col overflow-y-auto border border-whisper-border [background:var(--color-panel-bg)]">
      {candidates.map((candidate, index) => {
        const selected = index === highlightIndex;
        return (
          <li key={candidate.providerId} role="option" aria-selected={selected}
            data-testid="composer-whisper-option" data-provider-id={candidate.providerId}
            // Keep focus in the textarea so typing continues after a click.
            onMouseDown={(event) => { event.preventDefault(); }}
            onClick={() => { onPick(candidate); }}
            className={clsx('cursor-pointer truncate px-3 py-1.5 text-sm',
              selected ? 'bg-whisper-bg font-semibold text-whisper-fg' : 'text-fg hover:bg-sunk')}>
            {candidate.displayName}
          </li>
        );
      })}
    </ul>
  );
}
