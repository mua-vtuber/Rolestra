import * as Dialog from '@radix-ui/react-dialog';
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useMembers } from '../../hooks/use-members';
import { notifyChannelsChanged } from '../../hooks/channel-invalidation-bus';
import { invoke } from '../../ipc/invoke';
import {
  AUTO_ROUND_LIMIT_DEFAULT,
  AUTO_ROUND_LIMIT_MAX,
  type ProgressionMode,
} from '../../../shared/room-options-types';
import type { RoomSeat } from '../../../shared/room-seat-types';
import {
  ParticipantPicker, isParticipantChoiceValid, participantRequests, type ParticipantDraft,
} from './ParticipantPicker';

interface Props { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (id: string) => void }

export function CreateRoom({ open, onOpenChange, onCreated }: Props): ReactElement {
  const { t } = useTranslation();
  // A failed AI list read shows its cause and a retry; it is never left looking
  // like a load that is still running.
  const { members, error: membersError, refresh: refreshMembers } = useMembers();
  const [name, setName] = useState('');
  const [userSeat, setUserSeat] = useState<RoomSeat>('player');
  const [progressionMode, setProgressionMode] = useState<ProgressionMode>('manual');
  const [autoLimitText, setAutoLimitText] = useState(String(AUTO_ROUND_LIMIT_DEFAULT));
  const [participants, setParticipants] = useState<Record<string, ParticipantDraft>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const submitting = useRef(false);
  const created = useRef(false);
  const entries = Object.entries(participants);
  const parsedLimit = Number(autoLimitText);
  const limitValid = progressionMode === 'manual'
    || (Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= AUTO_ROUND_LIMIT_MAX);
  const valid = name.trim().length > 0 && isParticipantChoiceValid(entries) && limitValid;

  const submit = async (): Promise<void> => {
    if (!valid || submitting.current || created.current) return;
    submitting.current = true;
    setPending(true);
    setError(false);
    try {
      const { room } = await invoke('room:create', {
        name: name.trim(),
        participants: participantRequests(entries),
        userSeat,
        progressionMode,
        ...(progressionMode === 'auto' ? { autoRoundLimit: parsedLimit } : {}),
      });
      created.current = true;
      await notifyChannelsChanged();
      onCreated(room.id);
      onOpenChange(false);
    } catch {
      setError(true);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content data-testid="room-create-dialog"
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-panel border border-border bg-canvas p-5 text-fg shadow-panel">
          <Dialog.Title className="font-display text-base font-semibold">{t('rooms.createTitle')}</Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-fg-muted">{t('rooms.personaSnapshotHint')}</Dialog.Description>
          <div className="mt-3 min-h-0 flex-1 overflow-y-auto pr-1">
            <label className="block text-sm">{t('rooms.name')}
              <input data-testid="room-create-name" value={name} maxLength={100} disabled={pending}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-panel border border-border bg-sunk p-2" />
            </label>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <fieldset className="space-y-1.5" disabled={pending}>
                <legend className="text-sm font-semibold">{t('room.seat.createLabel')}</legend>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    data-testid="room-create-seat-player"
                    aria-pressed={userSeat === 'player'}
                    onClick={() => setUserSeat('player')}
                    className={`flex-1 rounded-panel border px-2 py-1.5 text-sm ${
                      userSeat === 'player'
                        ? 'border-brand bg-brand/15 font-medium text-brand-text'
                        : 'border-border text-fg-muted'
                    }`}
                  >
                    {t('room.seat.player')}
                  </button>
                  <button
                    type="button"
                    data-testid="room-create-seat-spectator"
                    aria-pressed={userSeat === 'spectator'}
                    onClick={() => setUserSeat('spectator')}
                    className={`flex-1 rounded-panel border px-2 py-1.5 text-sm ${
                      userSeat === 'spectator'
                        ? 'border-brand bg-brand/15 font-medium text-brand-text'
                        : 'border-border text-fg-muted'
                    }`}
                  >
                    {t('room.seat.spectator')}
                  </button>
                </div>
              </fieldset>
              <fieldset className="space-y-1.5" disabled={pending}>
                <legend className="text-sm font-semibold">{t('room.options.progression.label')}</legend>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    data-testid="room-create-progression-manual"
                    aria-pressed={progressionMode === 'manual'}
                    onClick={() => setProgressionMode('manual')}
                    className={`flex-1 rounded-panel border px-2 py-1.5 text-sm ${
                      progressionMode === 'manual'
                        ? 'border-brand bg-brand/15 font-medium text-brand-text'
                        : 'border-border text-fg-muted'
                    }`}
                  >
                    {t('room.options.progression.manual')}
                  </button>
                  <button
                    type="button"
                    data-testid="room-create-progression-auto"
                    aria-pressed={progressionMode === 'auto'}
                    onClick={() => setProgressionMode('auto')}
                    className={`flex-1 rounded-panel border px-2 py-1.5 text-sm ${
                      progressionMode === 'auto'
                        ? 'border-brand bg-brand/15 font-medium text-brand-text'
                        : 'border-border text-fg-muted'
                    }`}
                  >
                    {t('room.options.progression.auto')}
                  </button>
                </div>
              </fieldset>
            </div>
            {progressionMode === 'auto' ? (
              <label className="mt-2.5 flex flex-col gap-1 text-sm">
                <span>{t('room.options.autoLimit.label')}</span>
                <input
                  type="number"
                  data-testid="room-create-auto-limit"
                  min={1}
                  max={AUTO_ROUND_LIMIT_MAX}
                  step={1}
                  value={autoLimitText}
                  disabled={pending}
                  onChange={(e) => setAutoLimitText(e.target.value)}
                  className="rounded-panel border border-border bg-sunk p-2 text-sm"
                />
                <span className="text-xs text-fg-muted">
                  {t('room.options.autoLimit.help', { max: AUTO_ROUND_LIMIT_MAX })}
                </span>
              </label>
            ) : null}
            <fieldset className="mt-3 space-y-3" disabled={pending}>
              <legend className="mb-2 text-sm font-semibold">{t('rooms.participants')}</legend>
              {membersError !== null ? (
                <div data-testid="room-create-load-failed" role="alert" className="mb-2 text-sm text-danger-text">
                  <p>{t('rooms.membersLoadFailed', { message: membersError.message })}</p>
                  <button type="button" data-testid="room-create-load-retry" onClick={() => { void refreshMembers(); }}
                    className="mt-1 text-xs text-brand-text hover:underline">
                    {t('rooms.membersRetry')}
                  </button>
                </div>
              ) : null}
              {members === null ? (membersError === null ? <p className="text-xs text-fg-muted">{t('rooms.loading')}</p> : null) : !members.length ? (
                <p className="text-xs text-fg-muted">{t('rooms.noMembers')}</p>
              ) : (
                <ParticipantPicker testIdPrefix="room" disabled={pending} value={participants} onChange={setParticipants}
                  candidates={members.map((member) => ({ member, disabledReason: null }))} />
              )}
            </fieldset>
          </div>
          {error ? <p data-testid="room-create-error" role="alert" className="mt-3 shrink-0 text-sm text-danger-text">{t('rooms.createFailed')}</p> : null}
          <div className="mt-4 flex shrink-0 justify-end gap-2">
            <button type="button" disabled={pending} onClick={() => onOpenChange(false)} className="rounded-panel px-3 py-2 text-sm">{t('rooms.cancel')}</button>
            <button type="button" data-testid="room-create-submit" disabled={!valid || pending} onClick={() => { void submit(); }}
              className="rounded-panel bg-brand px-3 py-2 text-sm text-white disabled:opacity-40">{t('rooms.create')}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
