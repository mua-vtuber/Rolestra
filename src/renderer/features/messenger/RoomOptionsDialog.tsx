/**
 * RoomOptionsDialog — updates progression mode and auto-round limit for a chat
 * room (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §6-3).
 * Whisper visibility is intentionally absent here (edited only via the header
 * toggle).
 */
import * as Dialog from '@radix-ui/react-dialog';
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import {
  AUTO_ROUND_LIMIT_DEFAULT,
  AUTO_ROUND_LIMIT_MAX,
  type ProgressionMode,
} from '../../../shared/room-options-types';
import { invoke } from '../../ipc/invoke';
import { roomControlErrorKey } from '../rooms/room-control-errors';
import { optionsSaveReason, type RoomControlInputs } from './room-control-state';

export interface RoomOptionsDialogProps {
  open: boolean;
  channelId: string;
  inputs: RoomControlInputs;
  onOpenChange: (open: boolean) => void;
}

export function RoomOptionsDialog({
  open,
  channelId,
  inputs,
  onOpenChange,
}: RoomOptionsDialogProps): ReactElement {
  const { t } = useTranslation();
  const [progressionMode, setProgressionMode] = useState<ProgressionMode>(
    inputs.room.options.progressionMode,
  );
  const [limitText, setLimitText] = useState(
    String(
      inputs.room.options.progressionMode === 'auto'
        ? inputs.room.options.autoRoundLimit
        : AUTO_ROUND_LIMIT_DEFAULT,
    ),
  );
  const [pending, setPending] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const submitting = useRef(false);

  const parsedLimit = Number(limitText);
  const limitValid = progressionMode === 'manual'
    || (Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= AUTO_ROUND_LIMIT_MAX);
  const reason = optionsSaveReason(inputs);
  const canSave = !pending && reason === null && limitValid;

  const submit = async (): Promise<void> => {
    if (!canSave || submitting.current) return;
    submitting.current = true;
    setPending(true);
    setErrorKey(null);
    try {
      await invoke('room:update-options', {
        channelId,
        progressionMode,
        ...(progressionMode === 'auto' ? { autoRoundLimit: parsedLimit } : {}),
      });
      onOpenChange(false);
    } catch (error) {
      setErrorKey(roomControlErrorKey('options', error) ?? 'rooms.actionFailed');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content
          data-testid="room-options-dialog"
          data-channel-id={channelId}
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-panel border border-border bg-canvas p-5 text-fg shadow-panel"
        >
          <Dialog.Title className="font-display text-base font-semibold">
            {t('room.options.title')}
          </Dialog.Title>
          <form
            className="mt-4 flex flex-col gap-4"
            onSubmit={(event) => { event.preventDefault(); void submit(); }}
          >
            <fieldset className="flex flex-col gap-2" disabled={pending}>
              <legend className="text-sm font-medium">{t('room.options.progression.label')}</legend>
              <div className="flex gap-2">
                <button
                  type="button"
                  data-testid="room-options-progression-manual"
                  aria-pressed={progressionMode === 'manual'}
                  onClick={() => { setProgressionMode('manual'); setErrorKey(null); }}
                  className={`flex-1 rounded-panel border px-3 py-2 text-sm ${
                    progressionMode === 'manual'
                      ? 'border-brand bg-brand/15 font-medium text-brand-text'
                      : 'border-border text-fg-muted'
                  }`}
                >
                  {t('room.options.progression.manual')}
                </button>
                <button
                  type="button"
                  data-testid="room-options-progression-auto"
                  aria-pressed={progressionMode === 'auto'}
                  onClick={() => { setProgressionMode('auto'); setErrorKey(null); }}
                  className={`flex-1 rounded-panel border px-3 py-2 text-sm ${
                    progressionMode === 'auto'
                      ? 'border-brand bg-brand/15 font-medium text-brand-text'
                      : 'border-border text-fg-muted'
                  }`}
                >
                  {t('room.options.progression.auto')}
                </button>
              </div>
            </fieldset>

            {progressionMode === 'auto' ? (
              <label className="flex flex-col gap-1 text-sm">
                <span className="font-medium">{t('room.options.autoLimit.label')}</span>
                <input
                  type="number"
                  data-testid="room-options-auto-limit"
                  min={1}
                  max={AUTO_ROUND_LIMIT_MAX}
                  step={1}
                  disabled={pending}
                  value={limitText}
                  onChange={(event) => { setLimitText(event.target.value); setErrorKey(null); }}
                  className="rounded-panel border border-border bg-sunk px-3 py-2 text-sm text-fg"
                />
                <span className="text-xs text-fg-muted">
                  {t('room.options.autoLimit.help', { max: AUTO_ROUND_LIMIT_MAX })}
                </span>
              </label>
            ) : null}

            {reason !== null ? (
              <p data-testid="room-options-disabled-reason" className="text-xs text-fg-muted">
                {t(reason.key)}
              </p>
            ) : null}

            {errorKey !== null ? (
              <p data-testid="room-options-error" role="alert" className="text-sm text-danger-text">
                {errorKey === 'rooms.actionFailed' ? t('rooms.actionFailed') : t(errorKey)}
              </p>
            ) : null}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => onOpenChange(false)}
                className="rounded-panel px-3 py-2 text-sm"
              >
                {t('rooms.cancel')}
              </button>
              <button
                type="submit"
                data-testid="room-options-save"
                disabled={!canSave}
                className="rounded-panel bg-brand px-3 py-2 text-sm text-brand-fg disabled:opacity-40"
              >
                {t('room.options.save')}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
