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
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { ProfileAvatar } from '../../components/shell/ProfileAvatar';
import { useUserDisplayName } from '../../hooks/use-user-display-name';
import { useTheme } from '../../theme/use-theme';

/** Avatar size of a member panel row; matches `MemberRow`. */
const USER_ROW_AVATAR_SIZE = 28;
/** The avatar's stable id: the user is never a provider. */
const USER_AVATAR_ID = 'user';

export interface UserMemberRowProps {
  /** Opens settings › general; offered while no nickname is chosen. */
  onSetNickname: () => void;
}

export function UserMemberRow({ onSetNickname }: UserMemberRowProps): ReactElement {
  const { themeKey, token } = useTheme();
  const { t } = useTranslation();
  const name = useUserDisplayName();
  const retro = themeKey === 'retro';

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
          <span data-testid="member-row-user-name"
            className={clsx('truncate text-sm font-medium', name.status === 'ready' ? 'text-fg' : 'text-fg-muted')}>
            {name.text}
          </span>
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
