/**
 * The user's name as models see it (spec 2026-10-22 user-nickname 4-2).
 *
 * Read fresh from the settings on every call: `getSettings()` returns the
 * settings store's in-memory copy, which a save updates together with the
 * file, so no disk read happens and no stale value survives. Nothing else in
 * main keeps its own copy of the nickname; the settings are the one source.
 *
 * This file imports only `config` types and `shared`, so `providers/`,
 * `channels/` and `meetings/` can all import it without a cycle.
 */
import { MODEL_USER_DEFAULT_NAME, validateUserNickname } from '../../shared/user-profile-types';
import type { ConfigServiceImpl } from '../config/config-service';

/** The settings reader every nickname read goes through. */
export type UserSettingsReader = Pick<ConfigServiceImpl, 'getSettings'>;

/** The settings key that holds the nickname; error messages name it, never its value. */
export const USER_NICKNAME_SETTINGS_KEY = 'userNickname';

/**
 * The stored nickname breaks the nickname rule (a hand-edited settings file,
 * a number, a line break, 33 characters). It is not replaced by the default
 * name: the turn fails with the `user_name_invalid` notice and the user
 * fixes it by saving a new name. The message names the key only.
 */
export class InvalidUserNicknameSettingError extends Error {
  constructor() {
    super(`Settings key '${USER_NICKNAME_SETTINGS_KEY}' holds a value that breaks the nickname rule; ` +
      'save a new name in Settings > General');
    this.name = 'InvalidUserNicknameSettingError';
  }
}

/**
 * The stored nickname, or null when none is chosen. The value must be
 * exactly what the save path writes: a string that passes
 * `validateUserNickname` unchanged (already trimmed).
 */
export function readStoredUserNickname(config: UserSettingsReader): string | null {
  const stored: unknown = config.getSettings().userNickname;
  if (stored === null) return null;
  if (typeof stored !== 'string') throw new InvalidUserNicknameSettingError();
  const checked = validateUserNickname(stored);
  if (!checked.ok || checked.value !== stored) throw new InvalidUserNicknameSettingError();
  return stored;
}

/** The name models see for a stored nickname (null = none chosen). */
export function modelUserNameOf(nickname: string | null): string {
  return nickname ?? MODEL_USER_DEFAULT_NAME;
}

/** The name models see: the nickname, or `MODEL_USER_DEFAULT_NAME` when none is chosen. */
export function readModelUserName(config: UserSettingsReader): string {
  return modelUserNameOf(readStoredUserNickname(config));
}
