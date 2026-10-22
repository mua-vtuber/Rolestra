/**
 * user:get-nickname / user:set-nickname (spec 2026-10-22 user-nickname §5).
 * The schema already checked the value with the shared nickname rule; the
 * service checks it again, refuses a name an AI uses, then saves.
 */
import type { IpcRequest, IpcResponse } from '../../../shared/ipc-types';
import type { UserNicknameService } from '../../user-profile/user-nickname-service';

let accessor: (() => UserNicknameService) | null = null;

export function setUserNicknameServiceAccessor(fn: () => UserNicknameService): void {
  accessor = fn;
}

function getUserNicknameService(): UserNicknameService {
  if (!accessor) throw new Error('user profile handler: nickname service not initialized');
  return accessor();
}

export function handleUserGetNickname(): IpcResponse<'user:get-nickname'> {
  return getUserNicknameService().get();
}

export function handleUserSetNickname(data: IpcRequest<'user:set-nickname'>): IpcResponse<'user:set-nickname'> {
  return getUserNicknameService().set(data.nickname);
}
