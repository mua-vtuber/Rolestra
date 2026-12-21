import type { IpcRequest, IpcResponse } from '../../../shared/ipc-types';
import type { ChatRoomInviteService } from '../../channels/chat-room-invite-service';
import type { ChatRoomService } from '../../channels/chat-room-service';
import type { DefaultRoomService } from '../../channels/default-room-service';
import type { RoundTriggerRegistry } from '../../channels/round-trigger';

let accessor: (() => ChatRoomService) | null = null;
let inviteAccessor: (() => ChatRoomInviteService) | null = null;
let defaultRoomAccessor: (() => DefaultRoomService) | null = null;
let archiveRoundTriggerAccessor: (() => Pick<RoundTriggerRegistry, 'endGameForArchive'>) | null = null;

export function setRoomArchiveRoundTriggerAccessor(
  fn: () => Pick<RoundTriggerRegistry, 'endGameForArchive'>,
): void {
  archiveRoundTriggerAccessor = fn;
}

export function setChatRoomServiceAccessor(fn: () => ChatRoomService): void {
  accessor = fn;
}

export function getChatRoomService(): ChatRoomService {
  if (!accessor) throw new Error('room handler: service not initialized');
  return accessor();
}

export function getChatRoomServiceOrNull(): ChatRoomService | null {
  return accessor?.() ?? null;
}

export function handleRoomCreate(data: IpcRequest<'room:create'>): IpcResponse<'room:create'> {
  return { room: getChatRoomService().create(data) };
}

export function handleRoomList(): IpcResponse<'room:list'> {
  return { rooms: getChatRoomService().list() };
}

export function handleRoomArchive(data: IpcRequest<'room:archive'>): IpcResponse<'room:archive'> {
  if (!archiveRoundTriggerAccessor) {
    throw new Error('room handler: archive round trigger not initialized');
  }
  archiveRoundTriggerAccessor().endGameForArchive(data.channelId);
  return { room: getChatRoomService().archive(data.channelId) };
}

export function handleRoomDelete(data: IpcRequest<'room:delete'>): IpcResponse<'room:delete'> {
  getChatRoomService().delete(data.channelId);
  return { success: true };
}

export function handleRoomGetMembers(data: IpcRequest<'room:get-members'>): IpcResponse<'room:get-members'> {
  return { members: getChatRoomService().listMembers(data.channelId) };
}

export function setChatRoomInviteServiceAccessor(fn: () => ChatRoomInviteService): void {
  inviteAccessor = fn;
}

function getChatRoomInviteService(): ChatRoomInviteService {
  if (!inviteAccessor) throw new Error('room handler: invite service not initialized');
  return inviteAccessor();
}

/** room:invite (spec 2026-10-20 7-7). The router already checked that the channel is a chat channel. */
export function handleRoomInvite(data: IpcRequest<'room:invite'>): IpcResponse<'room:invite'> {
  return { members: getChatRoomInviteService().invite(data.channelId, data.participants) };
}

export function setDefaultRoomServiceAccessor(fn: () => DefaultRoomService): void {
  defaultRoomAccessor = fn;
}

function getDefaultRoomService(): DefaultRoomService {
  if (!defaultRoomAccessor) throw new Error('room handler: default room service not initialized');
  return defaultRoomAccessor();
}

/** room:ensure-default (spec 2026-10-20 4-5). Failures propagate as IPC errors. */
export function handleRoomEnsureDefault(
  data: IpcRequest<'room:ensure-default'>,
): IpcResponse<'room:ensure-default'> {
  return getDefaultRoomService().provisionIfDue(data.language);
}
