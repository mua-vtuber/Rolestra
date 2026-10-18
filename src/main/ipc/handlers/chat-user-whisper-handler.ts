/**
 * chat:send-whisper IPC handler (spec 2026-10-18 section 9). The router has
 * already checked that the channel is a chat channel; the user whisper service
 * decides whether this whisper may be sent and throws a named refusal
 * otherwise.
 */
import type { IpcRequest, IpcResponse } from '../../../shared/ipc-types';
import type { UserWhisperService } from '../../channels/user-whisper-service';

let whisperAccessor: (() => UserWhisperService) | null = null;

export function setUserWhisperServiceAccessor(fn: () => UserWhisperService): void {
  whisperAccessor = fn;
}

function getService(): UserWhisperService {
  if (!whisperAccessor) throw new Error('chat user whisper handler: service not initialized');
  return whisperAccessor();
}

/** chat:send-whisper */
export function handleChatSendWhisper(data: IpcRequest<'chat:send-whisper'>): IpcResponse<'chat:send-whisper'> {
  return { message: getService().send(data) };
}
