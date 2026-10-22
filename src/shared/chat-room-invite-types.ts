/**
 * 방 초대 (spec 2026-10-20 7-7) 의 거절 사유 코드와 이름 겹침 규칙. main 은 문장이
 * 아니라 이 코드를 오류 메시지에 담아 던지고, 화면은 번역 문구로 보인다.
 * `chat-user-whisper-types.ts` 와 같은 모양이다.
 *
 * - `room_not_found`: 방이 없거나 채팅방이 아닌 대화(옛 일반 채널 행 등).
 * - `room_archived`: 보관됐거나 읽기 전용인 방.
 * - `already_member`: 그 AI 의 스냅샷이 이미 그 방에 있음(같은 요청 안의 중복 포함).
 * - `provider_unavailable`: 지금 등록된 AI 가 아님.
 * - `name_in_use`: 표시 이름이 방 안 스냅샷 이름(지워진 AI 포함)이나 같은 요청에서
 *   앞서 고른 이름과 겹침.
 * - `too_many`: 초대 뒤 참가자가 상한(`CHAT_ROOM_MAX_PARTICIPANTS`)을 넘음.
 */
export const ROOM_INVITE_REJECTION_CODES = [
  'room_not_found', 'room_archived', 'already_member', 'provider_unavailable', 'name_in_use', 'too_many',
] as const;
export type RoomInviteRejectionCode = (typeof ROOM_INVITE_REJECTION_CODES)[number];

/** 거절 오류 메시지의 머리말. IPC 를 건너며 앞에 다른 글이 붙어도 찾을 수 있다. */
const ROOM_INVITE_REJECTED_PREFIX = 'room_invite_rejected:';

export function roomInviteRejectedMessage(code: RoomInviteRejectionCode): string {
  return `${ROOM_INVITE_REJECTED_PREFIX}${code}`;
}

/** IPC 오류에서 거절 코드를 읽는다. 거절 오류가 아니면 null. */
export function roomInviteRejectionOf(error: unknown): RoomInviteRejectionCode | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const start = message.indexOf(ROOM_INVITE_REJECTED_PREFIX);
  if (start < 0) return null;
  const rest = message.slice(start + ROOM_INVITE_REJECTED_PREFIX.length);
  return ROOM_INVITE_REJECTION_CODES.find((code) => rest.startsWith(code)) ?? null;
}

/**
 * 방 안 이름 비교용 정규화: 앞뒤 공백을 떼고 소문자로 바꾼다. main 의 초대 검사와
 * 화면의 초대 창이 같은 함수를 쓴다(spec 7-2, 7-6). AI 등록의 이름 중복 규칙과는
 * 따로다.
 */
export function normalizeRoomMemberName(name: string): string {
  return name.trim().toLowerCase();
}

/** `name` 이 `snapshotNames` 중 하나와 정규화 뒤 같으면 true. */
export function isRoomMemberNameTaken(name: string, snapshotNames: readonly string[]): boolean {
  const wanted = normalizeRoomMemberName(name);
  return snapshotNames.some((taken) => normalizeRoomMemberName(taken) === wanted);
}
