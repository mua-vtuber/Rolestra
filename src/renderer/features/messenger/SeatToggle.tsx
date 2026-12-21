/**
 * SeatToggle — room-header toggle switching the user between player and
 * spectator (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-1, §6-3).
 */
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { notifyError } from '../../components/ErrorBoundary';
import { invoke } from '../../ipc/invoke';
import { roomControlErrorKey } from '../rooms/room-control-errors';
import { seatToggleReason, type RoomControlInputs } from './room-control-state';

export interface SeatToggleProps {
  channelId: string;
  inputs: RoomControlInputs;
  onGoToVote?: () => void;
}

export function SeatToggle({ channelId, inputs, onGoToVote }: SeatToggleProps): ReactElement | null {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);

  if (inputs.archived || inputs.room.seatError !== null || inputs.room.userSeat === null) {
    return null;
  }

  const currentSeat = inputs.room.userSeat;
  const nextSeat = currentSeat === 'player' ? 'spectator' : 'player';
  const reason = seatToggleReason(inputs);
  const disabled = pending || reason !== null;

  const toggle = async (): Promise<void> => {
    if (disabled || submitting.current) return;
    submitting.current = true;
    setPending(true);
    try {
      await invoke('room:set-user-seat', { channelId, seat: nextSeat });
    } catch (error) {
      const key = roomControlErrorKey('seat', error);
      notifyError(key !== null ? t(key) : t('rooms.actionFailed'));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  return (
    <div className="inline-flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        data-testid="room-seat-toggle"
        data-seat={currentSeat}
        aria-label={t('room.seat.toggle')}
        title={t('room.seat.label')}
        disabled={disabled}
        onClick={() => { void toggle(); }}
        className={`inline-flex h-7 items-center gap-1 border px-2 text-meta transition-colors [clip-path:var(--clip-control)] disabled:cursor-not-allowed disabled:opacity-50 ${
          currentSeat === 'spectator'
            ? 'border-brand bg-brand/15 text-brand-text'
            : 'border-border-soft text-fg-muted hover:text-fg'
        }`}
      >
        {currentSeat === 'spectator' ? t('room.seat.spectator') : t('room.seat.player')}
      </button>
      {reason !== null ? (
        <span data-testid="room-seat-disabled-reason" className="text-micro text-fg-muted">
          {t(reason.key)}
        </span>
      ) : null}
      {reason?.key === 'room.seat.disabled.votePending' && onGoToVote ? (
        <button
          type="button"
          data-testid="room-seat-go-to-vote"
          onClick={onGoToVote}
          className="text-micro font-medium text-brand-text hover:underline"
        >
          {t('room.seat.goToVote')}
        </button>
      ) : null}
    </div>
  );
}
