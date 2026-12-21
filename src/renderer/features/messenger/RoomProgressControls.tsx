/**
 * RoomProgressControls — manual "next round" button for spectators and
 * play/pause/counter controls for auto-progression rooms (spec
 * `docs/specs/2026-12-10-participant-spectator-mode.md` §1-2, §1-6, §6-3).
 */
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { notifyError } from '../../components/ErrorBoundary';
import { invoke } from '../../ipc/invoke';
import { roomControlErrorKey } from '../rooms/room-control-errors';
import { progressView, type RoomControlInputs } from './room-control-state';

export interface RoomProgressControlsProps {
  channelId: string;
  inputs: RoomControlInputs;
}

export function RoomProgressControls({ channelId, inputs }: RoomProgressControlsProps): ReactElement | null {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const view = progressView(inputs);

  if (view.kind === 'hidden' || view.kind === 'none') return null;

  const run = async (action: () => Promise<unknown>): Promise<void> => {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    try {
      await action();
    } catch (error) {
      const key = roomControlErrorKey('progress', error);
      notifyError(key !== null ? t(key) : t('rooms.actionFailed'));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  if (view.kind === 'advance') {
    const disabled = pending || view.disabled !== null;
    return (
      <div className="inline-flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="room-advance-round"
          disabled={disabled}
          onClick={() => { void run(() => invoke('chat:advance-round', { channelId })); }}
          className="inline-flex h-7 items-center border border-brand bg-brand/15 px-2.5 text-meta font-medium text-brand-text [clip-path:var(--clip-control)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {t('room.progress.advance')}
        </button>
        {view.disabled !== null ? (
          <span data-testid="room-progress-reason" className="text-micro text-fg-muted">
            {t(view.disabled.key)}
          </span>
        ) : null}
      </div>
    );
  }

  const disabled = pending || view.disabled !== null;
  const buttonLabel = view.button === 'pause'
    ? t('room.progress.pause')
    : view.button === 'pausing'
      ? t('room.progress.pausing')
      : t('room.progress.play');

  const handleAutoClick = (): void => {
    if (view.button === 'pause') {
      void run(() => invoke('room:auto-run-pause', { channelId }));
    } else if (view.button === 'play') {
      void run(() => invoke('room:auto-run-start', { channelId }));
    }
  };

  return (
    <div className="inline-flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        data-testid="room-auto-run-toggle"
        data-state={view.button}
        disabled={disabled}
        onClick={handleAutoClick}
        className="inline-flex h-7 items-center border border-brand bg-brand/15 px-2.5 text-meta font-medium text-brand-text [clip-path:var(--clip-control)] disabled:cursor-not-allowed disabled:opacity-45"
      >
        {buttonLabel}
      </button>
      <span data-testid="room-auto-run-counter" className="font-mono text-micro text-fg-muted">
        {t('room.progress.counter', { done: view.counter.done, limit: view.counter.limit })}
      </span>
      {view.disabled !== null && view.button !== 'pausing' ? (
        <span data-testid="room-progress-reason" className="text-micro text-fg-muted">
          {t(view.disabled.key)}
        </span>
      ) : null}
    </div>
  );
}
