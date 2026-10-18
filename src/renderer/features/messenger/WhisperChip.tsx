/**
 * WhisperChip — the whisper recipient in front of the composer input
 * (spec 2026-10-18 user-whispers 10-1). `@name` as one block with a remove
 * button; removing it turns the composer back into public input and keeps
 * the typed body. Colors come from the `whisper-*` theme tokens.
 */
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { LineIcon } from '../../components/shell/LineIcon';

export interface WhisperChipProps {
  name: string;
  disabled?: boolean;
  onRemove: () => void;
}

export function WhisperChip({ name, disabled = false, onRemove }: WhisperChipProps): ReactElement {
  const { t } = useTranslation();
  return (
    <span data-testid="composer-whisper-chip"
      className="flex h-11 max-w-48 shrink-0 items-center gap-1 border border-whisper-border bg-whisper-bg px-2 text-sm font-semibold text-whisper-fg [clip-path:var(--clip-control)]">
      <span className="truncate">@{name}</span>
      <button type="button" data-testid="composer-whisper-chip-remove" disabled={disabled}
        aria-label={t('messenger.composer.whisperChipRemove')} title={t('messenger.composer.whisperChipRemove')}
        onClick={onRemove}
        className="flex shrink-0 items-center text-whisper-fg hover:opacity-70 disabled:opacity-40">
        <LineIcon name="x" size={12} stroke={2} />
      </button>
    </span>
  );
}
