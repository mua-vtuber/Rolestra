import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS } from '../../../shared/config-types';
import { __resetNotificationLocaleForTests, resolveNotificationLabel } from '../../notifications/notification-labels';
import { __resetMainLocaleForTests, getMainLocale } from '../main-locale';
import { applyMainLocale, readSavedLocale } from '../saved-locale';

const configWith = (language: string) => ({ getSettings: () => ({ ...DEFAULT_SETTINGS, language }) });

afterEach(() => {
  __resetMainLocaleForTests();
  __resetNotificationLocaleForTests();
});

describe('readSavedLocale', () => {
  it.each(['ko', 'en'] as const)('returns the saved %s', (language) => {
    expect(readSavedLocale(configWith(language))).toBe(language);
  });

  it('throws with the saved value instead of turning it into Korean', () => {
    expect(() => readSavedLocale(configWith('fr'))).toThrow('settings.language "fr" is not a supported language (ko, en)');
  });
});

describe('applyMainLocale', () => {
  it('switches the main locale and the notification labels together', () => {
    applyMainLocale('en');
    expect(getMainLocale()).toBe('en');
    expect(resolveNotificationLabel('test.title')).toBe(resolveNotificationLabel('test.title', undefined, 'en'));
    expect(resolveNotificationLabel('test.title')).not.toBe(resolveNotificationLabel('test.title', undefined, 'ko'));
  });
});
