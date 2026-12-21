/**
 * Channel Message 도메인 타입 — migrations/005-messages.ts 컬럼과 1:1 camelCase 매핑.
 *
 * 주의: shared/provider-types.ts의 Message(프로바이더 I/O 용)와 이름이 겹치지만
 * 서로 다른 도메인이므로 둘 다 유지한다. import 시 별칭으로 구분한다.
 */

import type { AutoRunStopReason } from './auto-run-types';
import type { ChatVoteResult } from './chat-vote-types';
import type { PlanningDesignCheckCardMeta } from './planning-design-check-types';
import type { ProviderFailureCause } from './provider-failure-types';
import type { RoomSeat } from './room-seat-types';
import type {
  MinutesCardMeta, OpinionCardMeta, ReviewGateCardMeta, WireframeCheckpointCardMeta,
} from './legacy-message-card-types';

export type { PlanningDesignCheckCardMeta } from './planning-design-check-types';
export {
  hasMinutesMeta, hasOpinionMeta, hasPlanningDesignCheckMeta, hasReviewGateMeta, hasWireframeCheckpointMeta,
  type MinutesCardMeta, type OpinionCardMeta, type ReviewGateCardMeta, type WireframeCheckpointCardMeta,
} from './legacy-message-card-types';

export type MessageAuthorKind = 'user' | 'member' | 'system';
export type MessageRole = 'user' | 'assistant' | 'system' | 'tool';
export type MessageViewer =
  | { kind: 'public' }
  | { kind: 'observer' }
  /** Screen viewer for a hidden-whisper room (spec 2026-12-10 §3-1). */
  | { kind: 'user-player' }
  | { kind: 'provider'; providerId: string }
  /**
   * Public rows after this AI's room join boundary, no whisper at all, no
   * stored system row. Vote context only (spec 2026-10-20 7-4, 8).
   */
  | { kind: 'member-public'; providerId: string };

/**
 * Who receives a whisper (migration 041): an AI (`'member'`) or the user
 * (`'user'`, whose recipient id is {@link USER_AUTHOR_LITERAL}). Every stored
 * whisper carries one; the recipient id alone cannot tell the two apart.
 */
export type WhisperRecipientKind = 'member' | 'user';

export interface WhisperDetails {
  recipientId: string;
  recipientKind: WhisperRecipientKind;
  senderName: string;
  recipientName: string;
  sourceMessageId: string;
  /** The thread's root whisper for every reply; null on the root itself. */
  replyToMessageId: string | null;
  /**
   * Position in the whisper thread (migration 035): the root is 1, replies
   * are 2, 3, ... and alternate direction — even positions go from the root
   * recipient back to the root sender, odd ones the other way.
   */
  threadSeq: number;
}

/**
 * Spec §7.5 — `messages.author_id` for the sole end-user is the literal
 * string `'user'`. Both the service-level guard
 * (`UserAuthorMismatchError`) and the SQLite trigger
 * `messages_author_fk_check` enforce this invariant. Renderer-side
 * optimistic inserts MUST use the same constant so the row submitted
 * via `message:append` round-trips against the same contract.
 */
export const USER_AUTHOR_LITERAL = 'user' as const;

/**
 * 채팅 응답 실패 알림 코드. main 은 문장 대신 이 코드만 저장하고, 화면 문구는
 * renderer 가 `messenger.whisper.errors.<code>` 번역으로 만든다.
 */
export const CHAT_ERROR_CODES = [
  'invalid_response', 'provider_unavailable', 'provider_error', 'usage_limit', 'timeout', 'whisper_limit',
  'opinion_registration_failed', 'recipient_unavailable',
  // 방 안 두 참가자의 불투명 별칭이 겹쳐 귓속말 상대를 가릴 수 없어 차례를 건너뜀.
  'participant_alias_collision',
  // 합의 폴더 설정이 앱 데이터 폴더를 품고 있어 CLI 지시문 파일을 그 밖에 둘 수 없음.
  'consensus_folder_contains_app_data',
  // 앱이 다시 시작되어 진행 중이던 사용자 귓속말 답장 호출이 끊김.
  'reply_interrupted',
  // AI 공개 발언 속 [##질문] 투표 제안을 저장하지 못함 (명세 2026-10-21 unified-vote 6-1).
  // 옛 'opinion_registration_failed' 는 옛 알림 행을 읽으려고 위 목록에 남는다.
  'vote_proposal_failed',
  // 내 이름(닉네임, 없으면 User)이 이 대화의 AI 이름과 같아 차례를 건너뜀 (명세 2026-10-22 6-4).
  'user_name_in_use',
  // 설정 파일의 내 이름 값이 규칙에 맞지 않아 차례를 건너뜀 (명세 2026-10-22 4-2).
  'user_name_invalid',
] as const;
export type ChatErrorCode = (typeof CHAT_ERROR_CODES)[number];

/** Which chat action failed — determines whether a hidden-whisper room neutralises the notice (spec §3-1). */
export const CHAT_ERROR_SCOPES = ['public_turn', 'ai_whisper', 'user_whisper'] as const;
export type ChatErrorScope = (typeof CHAT_ERROR_SCOPES)[number];

export function isChatErrorCode(value: unknown): value is ChatErrorCode {
  return typeof value === 'string' && (CHAT_ERROR_CODES as readonly string[]).includes(value);
}

/**
 * 침묵 알림 코드 (2026-09-28 귓속말 규칙, 2026-10-01 F3). `turn_passed` 는 차례에서
 * 공개 발언도 귓속말도 하지 않은 경우, `reply_passed` 는 받은 귓속말에 답장하지 않은
 * 경우, `user_whisper_passed` 는 사용자가 보낸 귓속말에 답하지 않은 경우다.
 * `round_all_silent` 는 한 바퀴에서 모든 AI 의 정규 차례가 침묵이었다는
 * 바퀴 단위 알림이라 말한 사람이 없다. 오류가 아니다 — 화면은 흐린 한 줄로 보인다.
 */
const CHAT_SPEAKER_SILENCE_CODES = ['turn_passed', 'reply_passed', 'user_whisper_passed'] as const;
export type ChatSpeakerSilenceCode = (typeof CHAT_SPEAKER_SILENCE_CODES)[number];
export const CHAT_ROUND_SILENCE_CODE = 'round_all_silent' as const;

/**
 * 침묵 알림 메타. AI 한 명의 침묵은 이름을 저장 당시 스냅샷으로 담는다 (귓속말
 * 발신·수신 이름과 같은 방식). 바퀴 전체 침묵은 코드만 담는다.
 */
export type ChatSilenceNotice =
  | { code: ChatSpeakerSilenceCode; speakerName: string }
  | { code: typeof CHAT_ROUND_SILENCE_CODE };

export function isChatSilenceNotice(value: unknown): value is ChatSilenceNotice {
  if (value === null || typeof value !== 'object') return false;
  const notice = value as { code?: unknown; speakerName?: unknown };
  if (notice.code === CHAT_ROUND_SILENCE_CODE) return true;
  return typeof notice.speakerName === 'string' &&
    (CHAT_SPEAKER_SILENCE_CODES as readonly string[]).includes(notice.code as string);
}

/**
 * 넘기기 행 코드 (spec 2026-10-01 F1). 사용자가 글 없이 한 바퀴를 넘기면 사용자 쪽
 * 공개 행 하나를 저장하고, 그 행이 바퀴의 출처가 된다. 문장이 아니라 이 코드만
 * `content` 와 `meta.chatPass` 에 저장한다. 화면은 번역 문구로, 모델 입력은 main 의
 * 영어 한 줄로 바꿔 보인다. 검색 결과에는 나오지 않는다.
 */
export const CHAT_PASS_CODE = 'user_pass' as const;
export const CHAT_VOTE_RESULT_CODE = 'vote_result' as const;
export const CHAT_SEAT_CHANGED_CODE = 'seat_changed' as const;
export const CHAT_NARRATION_CODE = 'narration' as const;
export const CHAT_ROUND_ADVANCED_CODE = 'round_advanced' as const;
export const CHAT_AUTO_RUN_STOPPED_CODE = 'auto_run_stopped' as const;
export const CHAT_TURN_FAILED_NEUTRAL_CODE = 'turn_failed_neutral' as const;

function hasValidChatVoteResultMeta(meta: MessageMeta | null | undefined): meta is MessageMeta & { chatVoteResult: ChatVoteResult } {
  const result = meta?.chatVoteResult;
  return result != null && typeof result.voteId === 'string' && typeof result.title === 'string' &&
    result.counts != null && ['agree', 'oppose', 'abstain', 'failed'].every((key) => {
      const count = result.counts[key as keyof ChatVoteResult['counts']];
      return Number.isSafeInteger(count) && count >= 0;
    });
}

/** Matches only the player-sent (user public) vote result shape (`modelFacingBody`, spec 2026-12-10 §5-1). */
export function isUserVoteResultMessage(message: Pick<Message, 'authorKind' | 'role' | 'meta'>):
  message is Pick<Message, 'authorKind' | 'role' | 'meta'> & { meta: MessageMeta & { chatVoteResult: ChatVoteResult } } {
  return message.authorKind === 'user' && message.role === 'user' && hasValidChatVoteResultMeta(message.meta);
}

/** Matches both player-sent (user public) and spectator-sent (system public) vote result rows (spec 2026-12-10 §5-1). */
export function isChatVoteResultMessage(message: Pick<Message, 'authorKind' | 'role' | 'meta'>):
  message is Pick<Message, 'authorKind' | 'role' | 'meta'> & { meta: MessageMeta & { chatVoteResult: ChatVoteResult } } {
  const isUserOrSystem =
    (message.authorKind === 'user' && message.role === 'user') ||
    (message.authorKind === 'system' && message.role === 'system');
  return isUserOrSystem && hasValidChatVoteResultMeta(message.meta);
}

export function isChatPassMessage(message: Pick<Message, 'authorKind' | 'role' | 'meta'>): boolean {
  return message.authorKind === 'user' && message.role === 'user' &&
    message.meta !== null && message.meta.chatPass === CHAT_PASS_CODE;
}

/**
 * 초대 알림 코드 (spec 2026-10-20 7-9). 방에 AI 를 초대하면 한 명마다 system 행 하나를
 * 저장한다. `content` 에는 이 코드만, `meta.chatMemberInvited` 에는 초대한 AI 의 id 와
 * 초대 순간 스냅샷 이름을 담는다. 화면 문장은 번역으로 만든다. 2026-10-22 명세 7-2 부터
 * 이 행은 system 행 중 유일하게 모델 입력에도 들어간다(들어온 경계 이후, 표시 이름만):
 * main 이 영어 한 줄(`memberJoinedModelLine`)로 바꿔 보낸다.
 */
export const CHAT_MEMBER_INVITED_CODE = 'member_invited' as const;

/** 초대 알림의 meta: 초대한 AI 와 초대 순간 방 스냅샷 이름. */
export interface ChatMemberInvitedNotice {
  providerId: string;
  displayName: string;
}

export function isChatMemberInvitedMessage(message: Pick<Message, 'authorKind' | 'role' | 'meta'>): boolean {
  const notice = message.meta?.chatMemberInvited;
  return message.authorKind === 'system' && message.role === 'system' &&
    notice != null && typeof notice.providerId === 'string' && typeof notice.displayName === 'string';
}

/**
 * 관전자 전용 알림을 표시하는 meta 키. 이 키가 있는 system 행은 사람 화면에만
 * 보이고 어떤 모델 입력에도 들어가지 않는다(`message-visibility.ts`). 초대 알림
 * (`chatMemberInvited`)은 모델에게도 보이므로 이 목록에 없다(명세 2026-10-22 7-2) —
 * 화면에서 알림 줄로 보이는 것은 `authorKind === 'system'` 조건이 맡는다.
 */
export const OBSERVER_NOTICE_META_KEYS = ['chatError', 'chatSilence', 'chatErrorNeutral'] as const;

export function isObserverNotice(message: Pick<Message, 'role' | 'meta'>): boolean {
  const meta = message.meta;
  return message.role === 'system' && meta !== null &&
    OBSERVER_NOTICE_META_KEYS.some((key) => meta[key] !== undefined && meta[key] !== null);
}

export interface MessageMeta {
  toolCalls?: unknown[];
  approvalRef?: string;
  mentions?: string[];
  /**
   * 전환 이전(업무 자동화 앱) 카드 메타 — 옛 의견·회의록·검토 안내·와이어프레임
   * 확인·기획 검수 카드 (`legacy-message-card-types.ts`). 지금 앱은 쓰지도
   * 보이지도 않고, 옛 행의 모양을 위해 키만 남긴다.
   */
  opinion?: OpinionCardMeta;
  minutes?: MinutesCardMeta;
  reviewGate?: ReviewGateCardMeta;
  wireframeCheckpoint?: WireframeCheckpointCardMeta;
  planningDesignCheck?: PlanningDesignCheckCardMeta;
  /**
   * 채팅 응답 실패 알림 (role='system'). 사람(관전자) 화면에만 보이고 어떤
   * 모델 입력에도 들어가지 않는다 (`message-visibility.ts`).
   */
  chatError?: ChatErrorCode;
  /** Which action failed: `public_turn`, `ai_whisper`, or `user_whisper` (spec 2026-12-10 §3-1). */
  chatErrorScope?: ChatErrorScope;
  /** 실패 원인 코드. chatError === 'provider_error' 일 때만. */
  chatErrorCause?: ProviderFailureCause;
  /** 원인의 짧은 표식(HTTP 503, ENOTFOUND, claude, 모델 이름). 제공자 글·키 값은 절대 없음. */
  chatErrorCauseDetail?: string;
  /** 사용량 소진 알림에 표시할 등록 이름의 스냅샷. */
  chatErrorSpeakerName?: string;
  /**
   * 침묵 알림 (role='system'). 오류 알림과 같이 관전자 화면에만 보이고 어떤
   * 모델 입력에도 들어가지 않는다.
   */
  chatSilence?: ChatSilenceNotice;
  /** 넘기기 행 표시 (spec 2026-10-01 F1). {@link CHAT_PASS_CODE} 만 담는다. */
  chatPass?: typeof CHAT_PASS_CODE;
  /** A user-shared public tally, rendered as a notice and visible to models. */
  chatVoteResult?: ChatVoteResult;
  /**
   * 초대 알림 (role='system', spec 2026-10-20 7-9). 화면에는 알림 줄로 보이고, 모델
   * 입력에는 입장 알림 한 줄로 들어간다(명세 2026-10-22 7-2).
   * {@link CHAT_MEMBER_INVITED_CODE} 를 `content` 로 쓴다.
   */
  chatMemberInvited?: ChatMemberInvitedNotice;
  /** User seat change notice (`role='system'`, spec 2026-12-10 §1-2). */
  chatSeatChanged?: { seat: RoomSeat };
  /** Spectator narration (`role='system'`, spec 2026-12-10 §1-4). */
  chatNarration?: { text: string };
  /** Hidden system source row for advance/auto rounds (`role='system'`, spec 2026-12-10 §1-3). */
  chatRoundAdvanced?: Record<string, never>;
  /** Auto-run stop notice (`role='system'`, spec 2026-12-10 §1-6). */
  chatAutoRunStopped?: { reason: AutoRunStopReason; roundsDone: number; limit: number };
  /** Neutralised failure row projected for a hidden-whisper screen viewer (spec 2026-12-10 §3-1). */
  chatErrorNeutral?: true;
  [k: string]: unknown;
}

export interface Message {
  id: string;
  channelId: string;
  meetingId: string | null;
  authorId: string;               // providerId 또는 literal 'user'
  authorKind: MessageAuthorKind;
  role: MessageRole;
  content: string;
  meta: MessageMeta | null;
  createdAt: number;
  /** Missing on legacy values means public. Persisted whispers always set both fields. */
  visibility?: 'public' | 'whisper';
  whisper?: WhisperDetails;
}

export interface MessageSearchResult extends Message {
  /** FTS rank (작을수록 정밀), SQLite bm25 음수값 */
  rank: number;
}

/**
 * Recent message summary (spec §7.5), written for the removed R4 dashboard
 * widget.
 *
 * Joins `messages` with `channels` (for name) and `providers` (for sender
 * label) so the widget renders a row without extra IPC lookups. `excerpt`
 * is the first N chars of `content` (see RECENT_MESSAGE_EXCERPT_LEN in
 * `src/shared/constants.ts`).
 */
export interface RecentMessage {
  id: string;
  channelId: string;
  channelName: string;
  /** `providers.id` for member/system authors; literal `'user'` for user. */
  senderId: string;
  senderKind: MessageAuthorKind;
  /** Human label — provider.display_name for member, `'user'` literal for user. */
  senderLabel: string;
  /** First N chars of `content`; trailing ellipsis when truncated. */
  excerpt: string;
  createdAt: number;
}
