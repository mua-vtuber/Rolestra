/**
 * Asks main to provision the default chat room whenever the chat view opens
 * (spec 2026-10-20 4-5). One request at a time; the outcome lands in
 * `useDefaultRoomStore` so the App can show a band or an honest empty state.
 */
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { DEFAULT_LOCALE } from '../i18n';
import { invoke } from '../ipc/invoke';
import { useActiveChannelStore } from '../stores/active-channel-store';
import { useDefaultRoomStore } from '../stores/default-room-store';
import { APP_LOCALES, type AppLocale } from '../../shared/locale-types';
import { notifyChannelsChanged } from './channel-invalidation-bus';

/**
 * Narrows i18n's language (`ko-KR`, or undefined before init) to a supported
 * locale. Not a hidden fallback: the UI itself renders in this same resolved
 * language, so the default room name matches what the user sees.
 */
export function resolveRequestLocale(language: string | undefined): AppLocale {
  if (language !== undefined) {
    const exact = APP_LOCALES.find((locale) => locale === language);
    if (exact !== undefined) return exact;
    const primary = language.split('-')[0];
    const byPrimary = APP_LOCALES.find((locale) => locale === primary);
    if (byPrimary !== undefined) return byPrimary;
  }
  return DEFAULT_LOCALE;
}

export function useEnsureDefaultRoom(active: boolean): void {
  const { i18n } = useTranslation();
  const inFlight = useRef(false);

  useEffect(() => {
    if (!active || inFlight.current) return;
    inFlight.current = true;
    const { setStatus, setFailed } = useDefaultRoomStore.getState();
    setStatus('pending');
    // A room the user opens while this request is in flight outranks the
    // late `created` result; automatic landing selection does not.
    const selectionsAtStart = useActiveChannelStore.getState().userSelectionCount;
    void (async () => {
      try {
        const response = await invoke('room:ensure-default', {
          language: resolveRequestLocale(i18n.language),
        });
        if (response.status === 'created') {
          await notifyChannelsChanged();
          const channelStore = useActiveChannelStore.getState();
          if (channelStore.userSelectionCount === selectionsAtStart) {
            channelStore.setGlobalChannelId(response.room.id);
          }
        }
        setStatus(response.status);
      } catch (reason: unknown) {
        // Main logs the cause too; the failed band shows it to the user.
        setFailed(reason instanceof Error ? reason.message : String(reason));
      } finally {
        inFlight.current = false;
      }
    })();
  }, [active, i18n]);
}
