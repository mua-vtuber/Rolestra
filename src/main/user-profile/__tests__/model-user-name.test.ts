import { describe, expect, it } from 'vitest';
import type { SettingsConfig } from '../../../shared/config-types';
import {
  InvalidUserNicknameSettingError, modelUserNameOf, readModelUserName, readStoredUserNickname,
} from '../model-user-name';

const configWith = (userNickname: unknown) => ({
  getSettings: () => ({ userNickname }) as unknown as SettingsConfig,
});

describe('readModelUserName (spec 2026-10-22 user-nickname 4-2)', () => {
  it('reads "User" while no nickname is chosen, and the nickname once one is', () => {
    expect(readModelUserName(configWith(null))).toBe('User');
    expect(readStoredUserNickname(configWith(null))).toBeNull();
    expect(readModelUserName(configWith('Mina'))).toBe('Mina');
    expect(modelUserNameOf(null)).toBe('User');
  });

  it('reads the settings on every call, so a saved change shows up at once', () => {
    const settings = { userNickname: 'Mina' as string | null };
    const config = { getSettings: () => settings as unknown as SettingsConfig };
    expect(readModelUserName(config)).toBe('Mina');
    settings.userNickname = 'Rin';
    expect(readModelUserName(config)).toBe('Rin');
  });

  it.each([
    ['33 characters', 'a'.repeat(33)],
    ['a number', 42],
    ['a line break', 'Mi\nna'],
    ['an empty string', ''],
    ['surrounding spaces the save path never writes', ' Mina '],
    ['a missing key', undefined],
  ])('throws a named error for %s instead of falling back to the default name', (_label, value) => {
    expect(() => readModelUserName(configWith(value))).toThrow(InvalidUserNicknameSettingError);
  });

  it('names the settings key in the error, never the stored value', () => {
    let caught: unknown;
    try {
      readModelUserName(configWith('SECRET_NAME\n'));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidUserNicknameSettingError);
    expect((caught as Error).message).toContain('userNickname');
    expect((caught as Error).message).not.toContain('SECRET_NAME');
  });
});
