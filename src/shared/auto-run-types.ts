/**
 * Automatic round progression state and stop reasons
 * (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-6).
 */
export type AutoRunState =
  | { kind: 'idle' }
  | { kind: 'running'; runId: string; roundsDone: number; limit: number }
  | { kind: 'pausing'; runId: string; roundsDone: number; limit: number }
  | { kind: 'paused'; runId: string; roundsDone: number; limit: number };

export const AUTO_RUN_STATE_KINDS = ['idle', 'running', 'pausing', 'paused'] as const;

export const AUTO_RUN_STOP_REASONS = ['limit_reached', 'round_failed', 'all_silent'] as const;
export type AutoRunStopReason = (typeof AUTO_RUN_STOP_REASONS)[number];

/** Carried on `stream:room-auto-run` only when writing the stop notice row failed. */
export const AUTO_RUN_STREAM_STOP_REASONS = ['notice_write_failed'] as const;
export type AutoRunStreamStopReason = (typeof AUTO_RUN_STREAM_STOP_REASONS)[number];
