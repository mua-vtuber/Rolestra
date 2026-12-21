/**
 * One-way read-only probe of per-room runtime activity (spec §2-2).
 *
 * Services built before `RoomAutoResponder` / `AutoRoundRunner` receive a
 * {@link LateBoundActivityProbe}; calling any method before bootstrap binds
 * it throws a named error rather than returning a silent `false`.
 */
import type { AutoRunState } from '../../shared/auto-run-types';

export interface RoomActivityProbe {
  /** True while a chat round is running or queued behind one. */
  isRoundActive(channelId: string): boolean;
  /** True while at least one AI reply to a user whisper is running. */
  hasUserWhisperReplyRunning(channelId: string): boolean;
  /** Current automatic progression state of the room. */
  autoRunState(channelId: string): AutoRunState['kind'];
  /** True while a vote with `status = 'running'` exists (AI running or waiting for user). */
  hasRunningVote(channelId: string): boolean;
  /** True while a running or interrupted vote still has a `pending` user ballot. */
  hasPendingUserBallot(channelId: string): boolean;
}

export interface RoomActivityProbeParts {
  rounds: Pick<RoomActivityProbe, 'isRoundActive' | 'hasUserWhisperReplyRunning'>;
  autoRun: Pick<RoomActivityProbe, 'autoRunState'>;
  votes: Pick<RoomActivityProbe, 'hasRunningVote' | 'hasPendingUserBallot'>;
}

export interface LateBoundActivityProbe extends RoomActivityProbe {
  bind(parts: RoomActivityProbeParts): void;
}

function notBound(method: keyof RoomActivityProbe): never {
  throw new Error(`RoomActivityProbe not bound: ${method}`);
}

export function createLateBoundActivityProbe(): LateBoundActivityProbe {
  let bound: RoomActivityProbeParts | null = null;
  return {
    bind(parts: RoomActivityProbeParts): void {
      if (bound !== null) {
        throw new Error('RoomActivityProbe already bound');
      }
      bound = parts;
    },
    isRoundActive(channelId: string): boolean {
      if (bound === null) notBound('isRoundActive');
      return bound.rounds.isRoundActive(channelId);
    },
    hasUserWhisperReplyRunning(channelId: string): boolean {
      if (bound === null) notBound('hasUserWhisperReplyRunning');
      return bound.rounds.hasUserWhisperReplyRunning(channelId);
    },
    autoRunState(channelId: string): AutoRunState['kind'] {
      if (bound === null) notBound('autoRunState');
      return bound.autoRun.autoRunState(channelId);
    },
    hasRunningVote(channelId: string): boolean {
      if (bound === null) notBound('hasRunningVote');
      return bound.votes.hasRunningVote(channelId);
    },
    hasPendingUserBallot(channelId: string): boolean {
      if (bound === null) notBound('hasPendingUserBallot');
      return bound.votes.hasPendingUserBallot(channelId);
    },
  };
}
