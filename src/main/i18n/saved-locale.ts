/**
 * The user's saved display language (`settings.language`), checked against
 * the supported list. Read by `config:get-language` (the renderer applies it
 * before its first screen) and at boot to set main's own locale.
 */
import { APP_LOCALES, type AppLocale } from '../../shared/locale-types';
import { setNotificationLocale } from '../notifications/notification-labels';
import { setMainLocale } from './main-locale';

/**
 * Returns the saved language. A value outside `APP_LOCALES` (a hand-edited
 * settings file) throws with that value rather than turning into Korean.
 */
export function readSavedLocale(config: { getSettings(): { language: string } }): AppLocale {
  const saved = config.getSettings().language;
  const locale = APP_LOCALES.find((candidate) => candidate === saved);
  if (locale === undefined) {
    throw new Error(
      `settings.language "${saved}" is not a supported language (${APP_LOCALES.join(', ')})`,
    );
  }
  return locale;
}

/** Points every main-process dictionary at `locale` (same pair as `notification:set-locale`). */
export function applyMainLocale(locale: AppLocale): void {
  setNotificationLocale(locale);
  setMainLocale(locale);
}
