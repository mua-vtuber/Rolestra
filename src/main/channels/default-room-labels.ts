import type { AppLocale } from '../../shared/locale-types';

/**
 * Name the default chat room is stored under, by the screen language sent in
 * `room:ensure-default` (spec 2026-10-20 4-6). It is an ordinary room name
 * saved once at creation; the screen does not translate it afterwards. Main
 * does not use i18next (CLAUDE.md design decision 10), so the names live here.
 */
export const DEFAULT_ROOM_NAMES: Readonly<Record<AppLocale, string>> = {
  ko: '일반 대화방',
  en: 'General chat',
};
