/**
 * The user's name for one chat call (spec 2026-10-22 user-nickname 6-1, 6-3,
 * 6-4). Every place that builds a call — a regular room turn, a whisper
 * reply, a user-whisper reply — reads the name once here and uses
 * that value for the recipient list, the hint line, the history labels and
 * the CLI session input, so one call never mixes two names.
 */
import type { ChatRoomMember } from '../../shared/chat-room-types';
import { userNameHintLine } from '../channels/chat-whisper-output';
import { assertUserNameFree } from './user-name-collision';

/**
 * Reads the user's model name and checks it against the AI names of the
 * conversation: every room snapshot name. Only chat rooms take turns (spec
 * 2026-10-22 dm-removal), so a call without room members is a wiring error.
 * Throws `InvalidUserNicknameSettingError` or `UserNameInUseError`; the
 * caller stores the turn's failure notice.
 */
export function readTurnUserName(readUserName: () => string,
  roomMembers: readonly ChatRoomMember[] | null): string {
  if (roomMembers === null) throw new Error('Chat room members missing for the user name check');
  return assertUserNameFree(readUserName(), roomMembers.map((member) => member.displayName));
}

/**
 * The per-call hint with the user-name line appended — the one place it is
 * added for every turn kind (6-3). The hint is never part of the CLI session
 * fingerprint, so a rename does not rebuild any session.
 */
export function withUserNameHint(hint: string, userName: string): string {
  return `${hint}\n${userNameHintLine(userName)}`;
}
