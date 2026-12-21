/**
 * Room-level visibility and progression options
 * (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-3, §1-6, §2-2).
 */
export const WHISPER_VISIBILITIES = ['visible', 'hidden'] as const;
export type WhisperVisibility = (typeof WHISPER_VISIBILITIES)[number];

export const PROGRESSION_MODES = ['manual', 'auto'] as const;
export type ProgressionMode = (typeof PROGRESSION_MODES)[number];

export type RoomOptions =
  | { whisperVisibility: WhisperVisibility; progressionMode: 'manual' }
  | { whisperVisibility: WhisperVisibility; progressionMode: 'auto'; autoRoundLimit: number };

/** Upper bound on automatic consecutive rounds per run (spec §1-6, Q10). */
export const AUTO_ROUND_LIMIT_MAX = 20;
/** Default value shown when selecting auto progression in CreateRoom (spec §1-6, Q10). */
export const AUTO_ROUND_LIMIT_DEFAULT = 5;

export interface RoomOptionColumns {
  whisperVisibility: string;
  progressionMode: string;
  autoRoundLimit: number | null;
}

export interface RoomOptionsPatch {
  whisperVisibility?: WhisperVisibility;
  progressionMode?: ProgressionMode;
  autoRoundLimit?: number;
}

function isWhisperVisibility(value: string): value is WhisperVisibility {
  return (WHISPER_VISIBILITIES as readonly string[]).includes(value);
}

function isValidAutoLimit(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= AUTO_ROUND_LIMIT_MAX;
}

/**
 * Validates the three stored option columns together.
 * Returns `null` on any violation; callers throw `room_options_invalid` rather than falling back.
 */
export function roomOptionsFromColumns(cols: RoomOptionColumns): RoomOptions | null {
  if (!isWhisperVisibility(cols.whisperVisibility)) return null;
  if (cols.progressionMode === 'manual') {
    if (cols.autoRoundLimit !== null) return null;
    return { whisperVisibility: cols.whisperVisibility, progressionMode: 'manual' };
  }
  if (cols.progressionMode === 'auto') {
    if (!isValidAutoLimit(cols.autoRoundLimit)) return null;
    return {
      whisperVisibility: cols.whisperVisibility,
      progressionMode: 'auto',
      autoRoundLimit: cols.autoRoundLimit,
    };
  }
  return null;
}

/**
 * Applies a partial option update to valid current options.
 * Switching to `manual` clears the limit (unless caller also passed a limit, which is invalid).
 * Switching to `auto` requires an explicit valid `autoRoundLimit` (or preserving an existing valid one).
 */
export function applyRoomOptionsPatch(current: RoomOptions, patch: RoomOptionsPatch): RoomOptions | null {
  const whisperVisibility = patch.whisperVisibility ?? current.whisperVisibility;
  if (!isWhisperVisibility(whisperVisibility)) return null;

  const progressionMode = patch.progressionMode ?? current.progressionMode;
  if (progressionMode === 'manual') {
    if (patch.autoRoundLimit !== undefined) return null;
    return { whisperVisibility, progressionMode: 'manual' };
  }
  if (progressionMode === 'auto') {
    const limit = patch.autoRoundLimit ?? (current.progressionMode === 'auto' ? current.autoRoundLimit : undefined);
    if (!isValidAutoLimit(limit)) return null;
    return { whisperVisibility, progressionMode: 'auto', autoRoundLimit: limit };
  }
  return null;
}

/** Converts valid `RoomOptions` back to the three DB column values. */
export function roomOptionsToColumns(options: RoomOptions): {
  whisperVisibility: WhisperVisibility;
  progressionMode: ProgressionMode;
  autoRoundLimit: number | null;
} {
  return options.progressionMode === 'auto'
    ? { whisperVisibility: options.whisperVisibility, progressionMode: 'auto', autoRoundLimit: options.autoRoundLimit }
    : { whisperVisibility: options.whisperVisibility, progressionMode: 'manual', autoRoundLimit: null };
}
