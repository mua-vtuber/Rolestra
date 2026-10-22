import type { IpcRequest, IpcResponse } from '../../../shared/ipc-types';
import type { MemberView } from '../../../shared/member-profile-types';
import type { MemberProfileService } from '../../members/member-profile-service';
import { getChatRoomServiceOrNull } from './room-handler';

let memberAccessor: (() => MemberProfileService) | null = null;

export function setChannelMemberServiceAccessor(
  fn: () => MemberProfileService,
): void {
  memberAccessor = fn;
}

function getMemberSvc(): MemberProfileService {
  if (!memberAccessor) throw new Error('channel handler: member service not initialized');
  return memberAccessor();
}

/**
 * A chat room's members from its persona snapshot, with each AI's live
 * avatar and status. The router admits chat rooms only
 * (`requireChatChannel`), so a missing room here is an error, not an empty list.
 */
export function handleChannelListMembers(
  data: IpcRequest<'channel:list-members'>,
): IpcResponse<'channel:list-members'> {
  const roomService = getChatRoomServiceOrNull();
  if (!roomService) throw new Error('channel handler: chat room service not initialized');
  const room = roomService.get(data.channelId);
  if (!room) throw new Error(`Chat channel not found: ${data.channelId}`);
  const members: MemberView[] = roomService.listMembers(data.channelId).map((member) => {
    let current: MemberView | null = null;
    try { current = getMemberSvc().getView(member.providerId); } catch { /* removed provider */ }
    return {
      providerId: member.providerId,
      displayName: member.displayName,
      characterSheet: member.characterSheet,
      avatarKind: current?.avatarKind ?? 'default',
      avatarData: current?.avatarData ?? null,
      statusOverride: current?.statusOverride ?? null,
      updatedAt: current?.updatedAt ?? room.createdAt,
      workStatus: current?.workStatus ?? 'offline-connection',
      connectionFailure: current?.connectionFailure ?? null,
      isRoomSnapshot: true,
      roomPersona: member.effectivePersona,
    };
  });
  return { members };
}
