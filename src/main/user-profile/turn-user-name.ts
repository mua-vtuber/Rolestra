/**
 * The user's name for one chat call (spec 2026-10-22 user-nickname 6-1, 6-3,
 * 6-4). Every place that builds a call — a regular room turn, a whisper
 * reply, a user-whisper reply, a DM turn — reads the name once here and uses
 * that value for the recipient list, the hint line, the history labels and
 * the CLI session input, so one call never mixes two names.
 */
import type { ChatRoomMember } from '../../shared/chat-room-types';
import { userNameHintLine } from '../channels/chat-whisper-output';
import { assertUserNameFree } from './user-name-collision';

/**
 * Reads the user's model name and checks it against the AI names of the
 * conversation: every room snapshot name in a room, the AI's registered name
 * in a DM (an unregistered DM AI has no name to collide with; its call fails
 * as `provider_unavailable`). Throws `InvalidUserNicknameSettingError` or
 * `UserNameInUseError`; the caller stores the turn's failure notice.
 */
export function readTurnUserName(readUserName: () => string, roomMembers: readonly ChatRoomMember[] | null,
  dmProviderName: string | undefined): string {
  const aiNames = roomMembers !== null
    ? roomMembers.map((member) => member.displayName)
    : dmProviderName !== undefined ? [dmProviderName] : [];
  return assertUserNameFree(readUserName(), aiNames);
}

/**
 * The per-call hint with the user-name line appended — the one place it is
 * added for every turn kind (6-3). The hint is never part of the CLI session
 * fingerprint, so a rename does not rebuild any session.
 */
export function withUserNameHint(hint: string, userName: string): string {
  return `${hint}\n${userNameHintLine(userName)}`;
}
