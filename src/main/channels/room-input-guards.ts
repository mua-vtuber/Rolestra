/**
 * Injected input guards for chat/vote/room services so they never import
 * `round-trigger.ts` or `room-seat-service.ts` directly (spec §2-2).
 */
export interface RoomInputGuards {
  assertNoGameOwner(channelId: string): void;
  assertUserCanSpeak(channelId: string): void;
  assertUserCanVote(channelId: string): void;
}
