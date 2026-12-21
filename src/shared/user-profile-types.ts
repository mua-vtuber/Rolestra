/**
 * The human user's nickname (spec 2026-10-22 user-nickname §4).
 *
 * One nickname for the whole app, stored as `SettingsConfig.userNickname`
 * (`null` = not chosen). Every model input shows the user under the "model
 * name": the nickname, or {@link MODEL_USER_DEFAULT_NAME} when none is
 * chosen. The screen shows the same value, so what the user sees matches
 * what the AIs see.
 *
 * {@link validateUserNickname} is the single rule: the renderer input, the
 * IPC zod schema, the main save path and the main read path all call it.
 */

/** Longest nickname, in code points (user decision 8). */
export const USER_NICKNAME_MAX_LENGTH = 32;

/** The name models see while no nickname is chosen. Never translated: it is the real model-facing value. */
export const MODEL_USER_DEFAULT_NAME = 'User';

export type UserNicknameProblem = 'empty' | 'too_long' | 'invalid_character';

/**
 * Control characters (newline and tab included), line and paragraph
 * separators, and the bidirectional embedding / override / isolate marks.
 * Speaker labels are JSON-quoted, so quotes are safe; these characters
 * would still make one name look like another on screen or in logs.
 */
const FORBIDDEN_DISPLAY_CHARACTER = /[\p{Cc}\p{Zl}\p{Zp}‪-‮⁦-⁩]/u;

/** True when `value` contains control, line/paragraph separator or bidi override characters. */
export function hasForbiddenDisplayCharacter(value: string): boolean {
  return FORBIDDEN_DISPLAY_CHARACTER.test(value);
}

/** Trims, then checks. On success returns the trimmed value. */
export function validateUserNickname(raw: string):
  | { ok: true; value: string }
  | { ok: false; problem: UserNicknameProblem } {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, problem: 'empty' };
  if ([...value].length > USER_NICKNAME_MAX_LENGTH) return { ok: false, problem: 'too_long' };
  if (hasForbiddenDisplayCharacter(value)) return { ok: false, problem: 'invalid_character' };
  return { ok: true, value };
}

/** Response of `user:get-nickname` and `user:set-nickname`. */
export interface UserNicknameState {
  /** The stored nickname, or null when none is chosen. */
  nickname: string | null;
  /** The name models see: `nickname ?? MODEL_USER_DEFAULT_NAME`. */
  modelName: string;
}
