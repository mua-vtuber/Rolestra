/**
 * Spectator narration validation (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-4).
 *
 * Length is counted in Unicode code points (`[...value].length`, plan D-14 / Q-B)
 * and forbidden characters reuse `hasForbiddenDisplayCharacter` so nicknames and
 * narration lines follow one character rule.
 */
import { hasForbiddenDisplayCharacter } from './user-profile-types';

export const NARRATION_MAX_CHARS = 500;

export function validateNarrationText(raw: string): { ok: true; value: string } | { ok: false } {
  const value = raw.trim();
  if (value.length === 0) return { ok: false };
  if ([...value].length > NARRATION_MAX_CHARS) return { ok: false };
  if (hasForbiddenDisplayCharacter(value)) return { ok: false };
  return { ok: true, value };
}
