/**
 * The user's name in the "name seats" of the screen (spec 2026-10-22
 * user-nickname 8-1 / 8-3): the member panel row, the retro log's own lines
 * and the vote panel's own ballot row all show `<name> (나)` through this one
 * helper. UI chrome (the "나>" prompt, the "나 → X" whisper route, the chat
 * list preview) keeps its plain "나" and does not use it.
 *
 * `<name>` is what the AIs see: the nickname, or main's default name while
 * none is chosen. A failed read shows the failure text instead of any name.
 */
import { useTranslation } from 'react-i18next';

import { useUserProfileStore } from '../stores/user-profile-store';

export type UserDisplayName =
  | { status: 'loading'; text: string }
  | { status: 'failed'; text: string; cause: string }
  | { status: 'ready'; text: string; nickname: string | null; modelName: string };

export function useUserDisplayName(): UserDisplayName {
  const { t } = useTranslation();
  const state = useUserProfileStore((store) => store.state);
  const error = useUserProfileStore((store) => store.error);
  if (error !== null) return { status: 'failed', text: t('messenger.me.nameLoadFailed'), cause: error };
  if (state === null) return { status: 'loading', text: t('messenger.me.loading') };
  return {
    status: 'ready',
    text: t('messenger.me.named', { name: state.modelName }),
    nickname: state.nickname,
    modelName: state.modelName,
  };
}
