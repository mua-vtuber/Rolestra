/**
 * Auto-run per-room state store (initial slice for Task 9/14; full start/pause
 * loop lands in Task 16, spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-6).
 *
 * Every room starts in `{ kind: 'idle' }` after app boot because auto-run
 * state is intentionally in-memory only and never resumes across restarts.
 */
import { EventEmitter } from 'node:events';
import type { AutoRunState, AutoRunStreamStopReason } from '../../shared/auto-run-types';

export const AUTO_RUN_EVENT = 'auto-run' as const;

export interface AutoRunEventPayload {
  channelId: string;
  state: AutoRunState;
  stopReason?: AutoRunStreamStopReason;
}

const IDLE_STATE: AutoRunState = { kind: 'idle' };

export class AutoRoundRunner extends EventEmitter {
  protected readonly states = new Map<string, AutoRunState>();

  state(channelId: string): AutoRunState {
    return this.states.get(channelId) ?? IDLE_STATE;
  }

  /** Resets a `paused` (or `idle`) room to `idle` and emits the state transition when changed. */
  reset(channelId: string): void {
    const current = this.states.get(channelId);
    if (!current || current.kind === 'idle') return;
    this.states.delete(channelId);
    this.emit(AUTO_RUN_EVENT, { channelId, state: IDLE_STATE } satisfies AutoRunEventPayload);
  }

  onRoomClosed(channelId: string): void {
    this.states.delete(channelId);
  }

  shutdown(): void {
    this.states.clear();
  }
}
