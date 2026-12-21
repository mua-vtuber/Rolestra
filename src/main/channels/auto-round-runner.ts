/**
 * Automatic round progression (`room:auto-run-start`, `room:auto-run-pause`,
 * spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-6).
 *
 * State lives in memory only so every room starts `idle` after an app restart
 * and never spends tokens without explicit user playback.
 */
import { EventEmitter } from 'node:events';
import type {
  AutoRunState,
  AutoRunStopReason,
  AutoRunStreamStopReason,
} from '../../shared/auto-run-types';
import type { RoomGameOwner } from '../../shared/room-seat-types';
import { tryGetLogger } from '../log/logger-accessor';
import type { AutoRunStopNotice } from './auto-run-stop-notice';
import type { ChatRoomService } from './chat-room-service';
import type { RoomActivityProbe } from './room-activity-probe';
import type { RoomContextQueries } from './room-context-queries';
import { RoomControlRejectedError } from './room-control-errors';
import type { RoomOptionsService } from './room-options-service';
import type { RoomRoundControl, RoundFinishedEvent } from './room-round-queue';
import type { RoundTriggerRegistry } from './round-trigger';
import { GameInProgressError } from './round-trigger-errors';

export const AUTO_RUN_EVENT = 'auto-run' as const;

export interface AutoRunEventPayload {
  channelId: string;
  state: AutoRunState;
  stopReason?: AutoRunStreamStopReason;
}

export interface AutoRoundRunnerDeps {
  rooms: Pick<ChatRoomService, 'get'>;
  options: Pick<RoomOptionsService, 'getOptions'>;
  trigger: Pick<RoundTriggerRegistry, 'assertNoGameOwner' | 'startRound'>;
  control: RoomRoundControl;
  probe: Pick<RoomActivityProbe, 'isRoundActive' | 'hasRunningVote'>;
  context: Pick<RoomContextQueries, 'hasModelVisibleRow'>;
  roundMemberCount(channelId: string): number;
  stopNotice: AutoRunStopNotice;
  newRunId(): string;
}

const IDLE_STATE: AutoRunState = { kind: 'idle' };

export class AutoRoundRunner extends EventEmitter {
  private readonly states = new Map<string, AutoRunState>();

  constructor(private readonly deps?: AutoRoundRunnerDeps) {
    super();
  }

  state(channelId: string): AutoRunState {
    return this.states.get(channelId) ?? IDLE_STATE;
  }

  /** Starts a fresh run from `idle` or resumes a `paused` run (`room:auto-run-start`). */
  start(channelId: string): AutoRunState {
    const deps = this.requireDeps();
    this.requireOpenRoom(deps, channelId);
    deps.trigger.assertNoGameOwner(channelId);
    const options = deps.options.getOptions(channelId);
    if (options.progressionMode !== 'auto') {
      throw new RoomControlRejectedError('progression_not_auto', channelId);
    }
    const current = this.state(channelId);
    if (current.kind === 'running' || current.kind === 'pausing') {
      throw new RoomControlRejectedError('auto_run_already_running', channelId);
    }
    if (deps.probe.isRoundActive(channelId)) {
      throw new RoomControlRejectedError('round_running', channelId);
    }
    if (deps.probe.hasRunningVote(channelId)) {
      throw new RoomControlRejectedError('auto_run_vote_running', channelId);
    }
    if (!deps.context.hasModelVisibleRow(channelId)) {
      throw new RoomControlRejectedError('round_no_context', channelId);
    }
    if (deps.roundMemberCount(channelId) === 0) {
      throw new RoomControlRejectedError('no_participants', channelId);
    }

    const next: AutoRunState = current.kind === 'paused'
      ? { kind: 'running', runId: current.runId, roundsDone: current.roundsDone, limit: current.limit }
      : { kind: 'running', runId: deps.newRunId(), roundsDone: 0, limit: options.autoRoundLimit };
    this.setState(channelId, next);
    this.startNext(channelId);
    return this.state(channelId);
  }

  /** Requests a pause of a `running` room (`room:auto-run-pause`). */
  pause(channelId: string): AutoRunState {
    const deps = this.requireDeps();
    this.requireOpenRoom(deps, channelId);
    deps.trigger.assertNoGameOwner(channelId);
    const current = this.state(channelId);
    if (current.kind !== 'running') {
      throw new RoomControlRejectedError('auto_run_not_running', channelId);
    }
    return this.beginPause(channelId, current);
  }

  /** Resets a `paused` (or active) room to `idle` and emits the transition when changed. */
  reset(channelId: string): void {
    const current = this.states.get(channelId);
    if (!current || current.kind === 'idle') return;
    this.states.delete(channelId);
    this.emit(AUTO_RUN_EVENT, { channelId, state: IDLE_STATE } satisfies AutoRunEventPayload);
  }

  onRoundFinished(event: RoundFinishedEvent): void {
    const { channelId } = event;
    const current = this.state(channelId);
    if (current.kind === 'idle') return;

    if (event.endReason === 'closed') {
      this.states.delete(channelId);
      this.emit(AUTO_RUN_EVENT, { channelId, state: IDLE_STATE } satisfies AutoRunEventPayload);
      return;
    }

    // Queued user/narration rounds running while paused do not affect the paused run (S2).
    if (current.kind === 'paused') return;

    if (
      event.endReason === 'error' ||
      event.endReason === 'no_member' ||
      event.outcomes.includes('failed')
    ) {
      this.stopWithNotice(channelId, 'round_failed', current.roundsDone, current.limit);
      return;
    }

    if (event.endReason === 'stopped') {
      this.setState(channelId, {
        kind: 'paused',
        runId: current.runId,
        roundsDone: current.roundsDone,
        limit: current.limit,
      });
      return;
    }

    // `completed`: counts any round started before pause (including user/narration rounds, S3).
    const nextDone = current.roundsDone + 1;
    if (event.outcomes.length > 0 && event.outcomes.every((outcome) => outcome === 'silent')) {
      this.stopWithNotice(channelId, 'all_silent', nextDone, current.limit);
      return;
    }
    if (nextDone >= current.limit) {
      this.stopWithNotice(channelId, 'limit_reached', nextDone, current.limit);
      return;
    }
    if (current.kind === 'pausing') {
      this.setState(channelId, {
        kind: 'paused',
        runId: current.runId,
        roundsDone: nextDone,
        limit: current.limit,
      });
      return;
    }

    this.setState(channelId, {
      kind: 'running',
      runId: current.runId,
      roundsDone: nextDone,
      limit: current.limit,
    });
    this.startNext(channelId);
  }

  onGameOwnerChanged(channelId: string, owner: RoomGameOwner | null): void {
    if (owner !== null) this.reset(channelId);
  }

  onOptionsChanged(channelId: string): void {
    this.reset(channelId);
  }

  onVoteOpened(channelId: string): void {
    const current = this.state(channelId);
    if (current.kind !== 'running') return;
    this.beginPause(channelId, current);
  }

  onRoomClosed(channelId: string): void {
    this.states.delete(channelId);
  }

  shutdown(): void {
    this.states.clear();
  }

  private beginPause(
    channelId: string,
    current: Extract<AutoRunState, { kind: 'running' }>,
  ): AutoRunState {
    const deps = this.requireDeps();
    if (!deps.probe.isRoundActive(channelId)) {
      const paused: AutoRunState = {
        kind: 'paused',
        runId: current.runId,
        roundsDone: current.roundsDone,
        limit: current.limit,
      };
      this.setState(channelId, paused);
      return paused;
    }
    const pausing: AutoRunState = {
      kind: 'pausing',
      runId: current.runId,
      roundsDone: current.roundsDone,
      limit: current.limit,
    };
    this.setState(channelId, pausing);
    deps.control.stopAfterCurrentTurn(channelId);
    return pausing;
  }

  private startNext(channelId: string): void {
    const deps = this.requireDeps();
    const current = this.state(channelId);
    if (current.kind !== 'running') return;
    if (deps.control.queuedRoundCount(channelId) > 0 || deps.probe.isRoundActive(channelId)) {
      return;
    }
    try {
      deps.trigger.startRound(channelId, { kind: 'auto', runId: current.runId });
    } catch (error) {
      if (
        error instanceof GameInProgressError ||
        (error instanceof RoomControlRejectedError && error.code === 'game_in_progress')
      ) {
        tryGetLogger()?.error({
          component: 'auto-round-runner',
          action: 'start-next-game-in-progress',
          result: 'failure',
          metadata: { channelId },
        });
        this.states.delete(channelId);
        this.emit(AUTO_RUN_EVENT, { channelId, state: IDLE_STATE } satisfies AutoRunEventPayload);
        return;
      }
      tryGetLogger()?.error({
        component: 'auto-round-runner',
        action: 'start-next-failed',
        result: 'failure',
        metadata: { channelId, error: error instanceof Error ? error.message : String(error) },
      });
      this.stopWithNotice(channelId, 'round_failed', current.roundsDone, current.limit);
    }
  }

  private stopWithNotice(
    channelId: string,
    reason: AutoRunStopReason,
    roundsDone: number,
    limit: number,
  ): void {
    const deps = this.requireDeps();
    const written = deps.stopNotice.append(channelId, reason, roundsDone, limit);
    this.states.delete(channelId);
    const payload: AutoRunEventPayload = written
      ? { channelId, state: IDLE_STATE }
      : { channelId, state: IDLE_STATE, stopReason: 'notice_write_failed' };
    this.emit(AUTO_RUN_EVENT, payload);
  }

  private setState(channelId: string, next: AutoRunState): void {
    if (next.kind === 'idle') this.states.delete(channelId);
    else this.states.set(channelId, next);
    this.emit(AUTO_RUN_EVENT, { channelId, state: next } satisfies AutoRunEventPayload);
  }

  private requireOpenRoom(deps: AutoRoundRunnerDeps, channelId: string): void {
    const room = deps.rooms.get(channelId);
    if (!room) throw new RoomControlRejectedError('room_not_found', channelId);
    if (room.archivedAt !== null || room.readOnly) {
      throw new RoomControlRejectedError('room_archived', channelId);
    }
  }

  private requireDeps(): AutoRoundRunnerDeps {
    if (!this.deps) {
      throw new Error('AutoRoundRunner deps not initialized');
    }
    return this.deps;
  }
}
