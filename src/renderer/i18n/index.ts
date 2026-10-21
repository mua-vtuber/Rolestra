import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from './locales/en.json';
import ko from './locales/ko.json';
import { APP_LOCALES, type AppLocale } from '../../shared/locale-types';

export const DEFAULT_LOCALE = 'ko' as const;
/** Same list as main's request schemas and name lookups (`shared/locale-types.ts`). */
export const SUPPORTED_LOCALES = APP_LOCALES;

export type SupportedLocale = AppLocale;

// Start-up language only: `SavedLanguageGate` applies the user's saved
// language before the app mounts.
void i18next.use(initReactI18next).init({
  resources: {
    ko: { translation: ko },
    en: { translation: en },
  },
  lng: DEFAULT_LOCALE,
  fallbackLng: DEFAULT_LOCALE,
  interpolation: { escapeValue: false },
  returnNull: false,
});

export { i18next };
