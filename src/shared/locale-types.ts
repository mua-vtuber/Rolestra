/**
 * App display languages (spec 2026-10-20 4-5). One list shared by the
 * renderer's i18next setup, the `room:ensure-default` request schema and the
 * main-side default-room name lookup, so adding a language changes one place.
 */
export const APP_LOCALES = ['ko', 'en'] as const;

export type AppLocale = (typeof APP_LOCALES)[number];
