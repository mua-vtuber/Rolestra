/**
 * 사용자 귓속말 보내기 (spec 2026-10-18 user-whispers 7-5) 의 거절 사유 코드. main 은
 * 문장이 아니라 이 코드를 오류 메시지에 담아 던지고, 화면은 번역 문구로 보인다.
 * `chat-pass-types.ts` 와 같은 모양이다.
 *
 * - `not_room`: 채팅방이 아닌 대화(일반 채널·DM·그 밖).
 * - `room_archived`: 보관됐거나 읽기 전용이거나 보관 처리 중인 방.
 * - `recipient_not_in_room`: 받는 사람이 그 방 참가자가 아님.
 * - `recipient_unavailable`: 받는 사람의 AI 등록이 지워짐.
 */
export const USER_WHISPER_REJECTION_CODES = [
  'not_room', 'room_archived', 'recipient_not_in_room', 'recipient_unavailable',
] as const;
export type UserWhisperRejectionCode = (typeof USER_WHISPER_REJECTION_CODES)[number];

/** 거절 오류 메시지의 머리말. IPC 를 건너며 앞에 다른 글이 붙어도 찾을 수 있다. */
const USER_WHISPER_REJECTED_PREFIX = 'user_whisper_rejected:';

export function userWhisperRejectedMessage(code: UserWhisperRejectionCode): string {
  return `${USER_WHISPER_REJECTED_PREFIX}${code}`;
}

/** IPC 오류에서 거절 코드를 읽는다. 거절 오류가 아니면 null. */
export function userWhisperRejectionOf(error: unknown): UserWhisperRejectionCode | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const start = message.indexOf(USER_WHISPER_REJECTED_PREFIX);
  if (start < 0) return null;
  const rest = message.slice(start + USER_WHISPER_REJECTED_PREFIX.length);
  return USER_WHISPER_REJECTION_CODES.find((code) => rest.startsWith(code)) ?? null;
}
