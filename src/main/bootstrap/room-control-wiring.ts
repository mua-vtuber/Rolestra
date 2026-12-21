/**
 * Late-bound bootstrap glue for room control dependencies (plan D-6, Task 2 / 9 / 16).
 *
 * Services created in `createChatServices` run before `wireChatMessageFlows`
 * constructs `RoomAutoResponder`, `RoundTriggerRegistry` and `AutoRoundRunner`.
 * Calling any guard before binding throws a named error rather than silently
 * allowing the action.
 */
import type { RoomInputGuards } from '../channels/room-input-guards';

export interface LateBoundRoomInputGuards extends RoomInputGuards {
  bindGameOwner(assertNoGameOwner: (channelId: string) => void): void;
}

export function createLateBoundRoomInputGuards(
  seatGuards: Pick<RoomInputGuards, 'assertUserCanSpeak' | 'assertUserCanVote'>,
): LateBoundRoomInputGuards {
  let gameOwnerCheck: ((channelId: string) => void) | null = null;
  return {
    bindGameOwner(assertNoGameOwner: (channelId: string) => void): void {
      if (gameOwnerCheck !== null) {
        throw new Error('RoomInputGuards already bound: assertNoGameOwner');
      }
      gameOwnerCheck = assertNoGameOwner;
    },
    assertNoGameOwner(channelId: string): void {
      if (gameOwnerCheck === null) {
        throw new Error('RoomInputGuards not bound: assertNoGameOwner');
      }
      gameOwnerCheck(channelId);
    },
    assertUserCanSpeak(channelId: string): void {
      seatGuards.assertUserCanSpeak(channelId);
    },
    assertUserCanVote(channelId: string): void {
      seatGuards.assertUserCanVote(channelId);
    },
  };
}
