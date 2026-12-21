/**
 * WhisperHideToggle — room-header toggle for hiding AI-to-AI whispers
 * (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-3, §6-3).
 */
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { notifyError } from '../../components/ErrorBoundary';
import { Tooltip } from '../../components/primitives/tooltip';
import { invoke } from '../../ipc/invoke';
import { roomControlErrorKey } from '../rooms/room-control-errors';
import { whisperToggleReason, type RoomControlInputs } from './room-control-state';

export interface WhisperHideToggleProps {
  channelId: string;
  inputs: RoomControlInputs;
}

export function WhisperHideToggle({ channelId, inputs }: WhisperHideToggleProps): ReactElement {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);

  const hidden = inputs.room.options.whisperVisibility === 'hidden';
  const reason = whisperToggleReason(inputs);
  const disabled = pending || reason !== null;

  const toggle = async (): Promise<void> => {
    if (disabled || submitting.current) return;
    submitting.current = true;
    setPending(true);
    try {
      await invoke('room:update-options', {
        channelId,
        whisperVisibility: hidden ? 'visible' : 'hidden',
      });
    } catch (error) {
      const key = roomControlErrorKey('options', error);
      notifyError(key !== null ? t(key) : t('rooms.actionFailed'));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  return (
    <div className="inline-flex shrink-0 items-center gap-1.5">
      <Tooltip content={t('room.whisperHide.tooltip')} side="bottom">
        <span className="inline-flex">
          <button
            type="button"
            data-testid="room-whisper-hide-toggle"
            aria-pressed={hidden}
            disabled={disabled}
            title={t('room.whisperHide.tooltip')}
            onClick={() => { void toggle(); }}
            className={`inline-flex h-7 items-center gap-1 border px-2 text-meta transition-colors [clip-path:var(--clip-control)] disabled:cursor-not-allowed disabled:opacity-50 ${
              hidden
                ? 'border-brand bg-brand/15 text-brand-text'
                : 'border-border-soft text-fg-muted hover:text-fg'
            }`}
          >
            {t('room.whisperHide.label')}
          </button>
        </span>
      </Tooltip>
      {reason !== null ? (
        <span data-testid="room-whisper-hide-reason" className="text-micro text-fg-muted">
          {t(reason.key)}
        </span>
      ) : null}
    </div>
  );
}
