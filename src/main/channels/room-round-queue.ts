/**
 * Per-room FIFO round queue, queued-behind counter, early round-signal
 * tracking, and soft-stop flags (`stopAfterCurrentTurn`, spec 2026-12-10 §1-6).
 *
 * Split out of `room-auto-responder.ts` to keep each file focused and small.
 */

import type { Channel } from '../../shared/channel-types';
import type { Message as ChannelMessage } from '../../shared/message-types';
import type { RoomTurnOutcome, RoundSourceKind } from './chat-room-turn-types';

/**
 * Emitted exactly once on every exit path of `enqueueRound`
 * (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-6, §2-2).
 */
export const ROUND_FINISHED_EVENT = 'round-finished' as const;
export type RoundEndReason = 'completed' | 'no_member' | 'closed' | 'stopped' | 'error';

export interface RoundFinishedEvent {
  channelId: string;
  source: { messageId: string; kind: RoundSourceKind };
  outcomes: RoomTurnOutcome[];
  endReason: RoundEndReason;
}

/** Control surface exposed to `AutoRoundRunner` (spec §1-6). */
export interface RoomRoundControl {
  stopAfterCurrentTurn(channelId: string): void;
  queuedRoundCount(channelId: string): number;
}

/** Round enqueue entry point used exclusively by `RoundTrigger.startRound`. */
export interface RoundEnqueuer {
  enqueueRound(channel: Channel, source: ChannelMessage, sourceKind: RoundSourceKind): Promise<void>;
  isRoundActive(channelId: string): boolean;
}

export interface RoundResult {
  endReason: RoundEndReason;
  outcomes: RoomTurnOutcome[];
}

export class RoundExecutionError extends Error {
  constructor(readonly cause: unknown, readonly outcomes: RoomTurnOutcome[]) {
    super('Round execution failed');
  }
}

export class RoomRoundQueue {
  private readonly pendingByRoom = new Map<string, Promise<void>>();
  /** Number of rounds queued behind the currently executing round (excludes the running one). */
  private readonly queuedBehind = new Map<string, number>();
  /** Channels currently executing a round (between start of `run` and its `finally`). */
  private readonly runningRooms = new Set<string>();
  /** Closed rooms whose round already reported `false` while their last promise settles. */
  private readonly roundEndedEarly = new Set<string>();
  /** Rooms where `stopAfterCurrentTurn` was requested for an active auto/advance round. */
  private readonly stopRequested = new Set<string>();

  hasActive(channelId: string): boolean {
    return this.pendingByRoom.has(channelId);
  }

  activeChannelIds(): string[] {
    return [...this.pendingByRoom.keys()].filter((channelId) => !this.roundEndedEarly.has(channelId));
  }

  queuedRoundCount(channelId: string): number {
    return this.queuedBehind.get(channelId) ?? 0;
  }

  requestStop(channelId: string): void {
    this.stopRequested.add(channelId);
  }

  isStopRequested(channelId: string): boolean {
    return this.stopRequested.has(channelId);
  }

  clearStop(channelId: string): void {
    this.stopRequested.delete(channelId);
  }

  /** Marks a closed room's round signal already ended; returns true if the caller should emit `false`. */
  markEndedEarly(channelId: string): boolean {
    if (!this.pendingByRoom.has(channelId) || this.roundEndedEarly.has(channelId)) return false;
    this.roundEndedEarly.add(channelId);
    return true;
  }

  allPending(): Promise<void>[] {
    return [...this.pendingByRoom.values()];
  }

  /**
   * Serialises `run` per room. Reports round start (`onRoundStart`) when the
   * room transitions from idle to active, and round end (`onRoundIdle`) when
   * the tail settles (unless already reported via `markEndedEarly`).
   */
  async enqueue(
    channelId: string,
    run: () => Promise<void>,
    callbacks: { onRoundStart: () => void; onRoundIdle: () => void },
  ): Promise<void> {
    const prior = this.pendingByRoom.get(channelId);
    const isQueuedBehind = prior !== undefined || this.runningRooms.has(channelId);
    if (isQueuedBehind) {
      this.queuedBehind.set(channelId, (this.queuedBehind.get(channelId) ?? 0) + 1);
    }

    const current = (prior ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        if (isQueuedBehind) {
          const next = Math.max(0, (this.queuedBehind.get(channelId) ?? 1) - 1);
          if (next === 0) this.queuedBehind.delete(channelId);
          else this.queuedBehind.set(channelId, next);
        }
        this.runningRooms.add(channelId);
        try {
          await run();
        } finally {
          this.runningRooms.delete(channelId);
        }
      });

    this.pendingByRoom.set(channelId, current);
    if (prior === undefined) callbacks.onRoundStart();

    try {
      await current;
    } finally {
      if (this.pendingByRoom.get(channelId) === current) {
        this.pendingByRoom.delete(channelId);
        this.queuedBehind.delete(channelId);
        if (!this.roundEndedEarly.delete(channelId)) callbacks.onRoundIdle();
      }
    }
  }
}
