/**
 * UserMemberRow — the user's own row at the top of the member panel (spec
 * 2026-10-22 user-nickname 8-4): `<nickname> (나)`, or `User (나)` while no
 * nickname is chosen, with a "이름 정하기" link to settings › general. A
 * failed nickname read shows its failure instead of a name.
 *
 * Same theme split as `MemberRow`: tactical draws a `ProfileAvatar` (first
 * letter, the theme's avatar shape) before the name; retro shows the mono name
 * only (retro has no profiles). No status dot, profile drill-in or remove
 * button — the user is always here.
 */
import { clsx } from 'clsx';
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { notifyError } from '../../components/ErrorBoundary';
import { ProfileAvatar } from '../../components/shell/ProfileAvatar';
import { useUserDisplayName } from '../../hooks/use-user-display-name';
import { invoke } from '../../ipc/invoke';
import { channelHasActivity, useChatActivityStore } from '../../stores/chat-activity-store';
import { roomAutoRunStateOf, useRoomAutoRunStore } from '../../stores/room-auto-run-store';
import { useRoomStateStore } from '../../stores/room-state-store';
import { useTheme } from '../../theme/use-theme';
import { roomControlErrorKey } from '../rooms/room-control-errors';
import { seatToggleReason } from './room-control-state';

/** Avatar size of a member panel row; matches `MemberRow`. */
const USER_ROW_AVATAR_SIZE = 28;
/** The avatar's stable id: the user is never a provider. */
const USER_AVATAR_ID = 'user';

export interface UserMemberRowProps {
  /** Opens settings › general; offered while no nickname is chosen. */
  onSetNickname: () => void;
  channelId?: string | null;
  archived?: boolean;
  votePendingForUser?: boolean;
}

export function UserMemberRow({
  onSetNickname,
  channelId = null,
  archived = false,
  votePendingForUser = false,
}: UserMemberRowProps): ReactElement {
  const { themeKey, token } = useTheme();
  const { t } = useTranslation();
  const name = useUserDisplayName();
  const retro = themeKey === 'retro';
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);

  const roomControl = useRoomStateStore((state) => (channelId !== null ? state.rooms[channelId] ?? null : null));
  const autoRunEntry = useRoomAutoRunStore((state) => (channelId !== null ? state.byRoom[channelId] : undefined));
  const roundActive = useChatActivityStore((state) =>
    channelId !== null && (Boolean(state.activeRounds[channelId]) || channelHasActivity(state, channelId)));

  const seatReason = roomControl !== null
    ? seatToggleReason({
      room: roomControl,
      archived,
      autoRun: roomAutoRunStateOf(channelId !== null && autoRunEntry ? { [channelId]: autoRunEntry } : {}, channelId ?? ''),
      roundActive,
      votePendingForUser,
      voteRunning: false,
      hasModelContext: autoRunEntry?.hasModelContext ?? false,
    })
    : null;

  const isSpectator = roomControl?.userSeat === 'spectator';

  const toggleSeat = async (): Promise<void> => {
    if (channelId === null || roomControl === null || roomControl.userSeat === null) return;
    if (pending || seatReason !== null || submitting.current) return;
    submitting.current = true;
    setPending(true);
    try {
      const nextSeat = roomControl.userSeat === 'player' ? 'spectator' : 'player';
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
    <li data-testid="member-row-user" data-theme-variant={themeKey} data-status={name.status}
      className="flex items-center gap-2">
      {!retro && name.status === 'ready' ? (
        <ProfileAvatar member={{ id: USER_AVATAR_ID, name: name.modelName }}
          size={USER_ROW_AVATAR_SIZE} shape={token.avatarShape} className="shrink-0" />
      ) : null}
      <div className={clsx('flex min-w-0 flex-1 flex-col items-start', retro ? 'font-mono' : 'font-sans')}>
        {name.status === 'failed' ? (
          <span data-testid="member-row-user-error" role="alert" title={name.cause} className="text-sm text-danger-text">
            {t('messenger.memberPanel.nicknameLoadFailed')}
          </span>
        ) : (
          <div className="flex min-w-0 items-center gap-1.5">
            <span data-testid="member-row-user-name"
              className={clsx('truncate text-sm font-medium', name.status === 'ready' ? 'text-fg' : 'text-fg-muted')}>
              {name.text}
            </span>
            {isSpectator ? (
              <button
                type="button"
                data-testid="member-row-user-seat-badge"
                disabled={pending || seatReason !== null}
                title={seatReason !== null ? t(seatReason.key) : t('room.seat.toggle')}
                onClick={() => { void toggleSeat(); }}
                className="shrink-0 rounded border border-brand/50 bg-brand/10 px-1.5 py-0.5 text-[10px] font-medium text-brand-text disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t('room.seat.badgeSpectator')}
              </button>
            ) : null}
          </div>
        )}
        {name.status === 'ready' && name.nickname === null ? (
          <button type="button" data-testid="member-row-user-set-nickname" onClick={onSetNickname}
            className="text-xs text-brand-text hover:underline">
            {t('messenger.memberPanel.setNickname')}
          </button>
        ) : null}
      </div>
    </li>
  );
}
