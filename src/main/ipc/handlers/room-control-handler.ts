/**
 * IPC handlers for participant/spectator room controls (`chat:advance-round`,
 * and later `room:update-options`, `room:set-user-seat`, `room:post-narration`,
 * `room:auto-run-*`).
 */
import type { IpcRequest, IpcResponse } from '../../../shared/ipc-types';
import type { ChatAdvanceRoundService } from '../../channels/chat-advance-round-service';

let advanceRoundAccessor: (() => ChatAdvanceRoundService) | null = null;

export function setChatAdvanceRoundServiceAccessor(fn: () => ChatAdvanceRoundService): void {
  advanceRoundAccessor = fn;
}

function getAdvanceRoundService(): ChatAdvanceRoundService {
  if (!advanceRoundAccessor) {
    throw new Error('room-control handler: advance-round service not initialized');
  }
  return advanceRoundAccessor();
}

/** chat:advance-round */
export function handleChatAdvanceRound(
  data: IpcRequest<'chat:advance-round'>,
): IpcResponse<'chat:advance-round'> {
  return getAdvanceRoundService().advance(data.channelId);
}
