/**
 * The user and an AI must never share a name (spec 2026-10-22 user-nickname
 * 4-5, 6-4): `[Speaker: "Mina"]` could then belong to either. Names are
 * compared like room member names (`normalizeRoomMemberName`: trimmed,
 * lower case). The user side is always the name models actually see, so a
 * user without a nickname is `User`.
 */
import { isRoomMemberNameTaken } from '../../shared/chat-room-invite-types';
import type { IpcCausedError } from '../../shared/ipc-error';

/**
 * The user's model name equals an AI name. Thrown by `user:set-nickname`
 * (crossing IPC with its cause) and when a turn or vote is built for a
 * conversation whose AI already uses the name (the `user_name_in_use`
 * notice). Carries no AI id or name.
 */
export class UserNameInUseError extends Error implements IpcCausedError {
  readonly ipcCause = 'user-name-in-use' as const;

  constructor() {
    super("The user's name equals a name an AI uses");
    this.name = 'UserNameInUseError';
  }
}

/** True when `userName` equals one of `aiNames` after room-name normalization. */
export function isUserNameTaken(userName: string, aiNames: readonly string[]): boolean {
  return isRoomMemberNameTaken(userName, aiNames);
}

/**
 * Returns `userName` when no AI of the conversation uses it; otherwise
 * throws {@link UserNameInUseError}. Called once per turn or vote, where the
 * name for that call is read.
 */
export function assertUserNameFree(userName: string, aiNames: readonly string[]): string {
  if (isUserNameTaken(userName, aiNames)) throw new UserNameInUseError();
  return userName;
}
