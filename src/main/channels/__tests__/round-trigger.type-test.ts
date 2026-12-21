/**
 * Compile-time contract test (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-5):
 * `GameRoundTrigger` must NOT expose `startRound` — a game runs its own turns
 * and never triggers chat rounds. Verified by `npm run typecheck`.
 */
import type { GameRoundTrigger } from '../round-trigger';

export function assertGameTriggerHasNoStartRound(trigger: GameRoundTrigger): void {
  // @ts-expect-error GameRoundTrigger intentionally omits startRound
  trigger.startRound('room-1', { kind: 'advance' });
}
