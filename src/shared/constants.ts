// Application constants shared between processes

import {
  MEETING_PHASE_ORDER,
  type MeetingPhase,
} from './meeting-flow-types';

export const APP_NAME = 'Rolestra';
export const APP_VERSION = '0.1.3';

/**
 * Ordered list of meeting phase strings — a leftover of the work-automation
 * app (before the 2026-09 chat pivot). The meeting engine and every screen
 * that drew a phase gauge from it are gone; nothing in the chat app reads
 * these three exports. The source of truth stays `meeting-flow-types.ts`
 * {@link MEETING_PHASE_ORDER}.
 */
export const SESSION_STATE_ORDER: readonly MeetingPhase[] = MEETING_PHASE_ORDER;

/** Total phase 수 (전환 이전 회의 화면의 진행 표시용). */
export const SESSION_STATE_COUNT: number = SESSION_STATE_ORDER.length;

/**
 * Map a phase name to its ordinal index in {@link SESSION_STATE_ORDER}.
 * Unknown state names (defensive — the column is a free-text string, not
 * a CHECK-constrained enum) fall back to `0`. The repository tolerates
 * drift between phase naming and the migration schema without crashing
 * the IPC call; the gauge will simply render at the first step.
 */
export function sessionStateToIndex(stateName: string): number {
  const idx = SESSION_STATE_ORDER.indexOf(stateName as MeetingPhase);
  return idx < 0 ? 0 : idx;
}

/**
 * Maximum excerpt length of `listRecent` (written for the removed R4
 * dashboard widget) — longer messages are truncated with an ellipsis.
 * 140 characters matches the spec §7.5 sample (one-line row).
 */
export const RECENT_MESSAGE_EXCERPT_LEN = 140;
