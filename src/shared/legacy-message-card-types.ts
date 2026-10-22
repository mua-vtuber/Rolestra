/**
 * Message meta of the work-automation era (before the 2026-09 chat pivot):
 * opinion, minutes, review-gate, wireframe-checkpoint and planning-design-check
 * cards. Split out of `message-types.ts` (which re-exports it); the keys stay
 * on `MessageMeta` so old rows keep their shape. Nothing in the chat app
 * writes or renders these cards any more.
 */

import type { OpinionKind } from './opinion-types';
import type { MeetingReviewGateKind, MeetingReviewGateStatus } from './meeting-review-types';
import type { DesignCheckpointKind, DesignCheckpointStatus } from './design-checkpoint-types';
import type { PlanningDesignCheckCardMeta } from './planning-design-check-types';
import type { ChannelRole } from './channel-role-types';
import type { MessageMeta } from './message-types';

/**
 * 옛 의견 카드 메타 (전환 이전 회의 기능). 모든 필드는 DB opinion row + 당시
 * 재구성된 화면 ID 의 미러였다. 지금 코드는 이 메타를 쓰지 않는다.
 */
export interface OpinionCardMeta {
  /** opinion.id (UUID). 후속 vote/handoff IPC 의 진실 키. */
  opinionRef: string;
  /** opinion.kind — 'root' | 'revise' | 'block' | 'addition' | 'self-raised' | 'user-raised'. */
  opinionKind: OpinionKind;
  /** 화면 ID — 'ITEM_001' / 'ITEM_001_01' / 'ITEM_001_01_01'. */
  opinionScreenId: string;
  /** 회의 안 발화 ID — 'codex_1' 형식. opinion.author_label 미러. */
  authorLabel: string;
  /** opinion.title (NULL 가능). */
  opinionTitle?: string | null;
  /** opinion.rationale (NULL 가능). */
  opinionRationale?: string | null;
}

/**
 * 옛 회의록 카드 메타 (전환 이전 MeetingMinutesService.compose 결과의 미러).
 */
export interface MinutesCardMeta {
  /** ArenaRoot 봉인 안 절대 경로 — `<root>/consensus/meetings/<meetingId>/minutes.md`. */
  minutesPath: string;
  /** 'moderator' / 'moderator-retry' / 'fallback' — 회의록 출처 audit. */
  minutesSource: 'moderator' | 'moderator-retry' | 'fallback';
  /** 회의록 작성자 provider id. fallback 출처면 null. */
  minutesProviderId?: string | null;
}

export interface ReviewGateCardMeta {
  id?: string;
  kind: MeetingReviewGateKind | 'idea_bundle';
  status: MeetingReviewGateStatus;
  sourceChannelId: string;
  targetChannelId?: string | null;
  targetRole?: ChannelRole;
  title?: string;
}

export interface WireframeCheckpointCardMeta {
  id: string;
  kind: DesignCheckpointKind;
  status: DesignCheckpointStatus;
  channelId: string;
  title?: string;
}

/** Type guard: 옛 의견 카드 메시지인가? */
export function hasOpinionMeta(
  meta: MessageMeta | null,
): meta is MessageMeta & { opinion: OpinionCardMeta } {
  if (meta === null || typeof meta !== 'object') return false;
  const op = meta.opinion;
  if (op === undefined || op === null || typeof op !== 'object') return false;
  return (
    typeof (op as OpinionCardMeta).opinionRef === 'string' &&
    typeof (op as OpinionCardMeta).opinionKind === 'string' &&
    typeof (op as OpinionCardMeta).opinionScreenId === 'string' &&
    typeof (op as OpinionCardMeta).authorLabel === 'string'
  );
}

/** Type guard: 옛 회의록 카드 메시지인가? */
export function hasMinutesMeta(
  meta: MessageMeta | null,
): meta is MessageMeta & { minutes: MinutesCardMeta } {
  if (meta === null || typeof meta !== 'object') return false;
  const m = meta.minutes;
  if (m === undefined || m === null || typeof m !== 'object') return false;
  return (
    typeof (m as MinutesCardMeta).minutesPath === 'string' &&
    typeof (m as MinutesCardMeta).minutesSource === 'string'
  );
}

export function hasReviewGateMeta(
  meta: MessageMeta | null,
): meta is MessageMeta & { reviewGate: ReviewGateCardMeta & { id: string } } {
  if (meta === null || typeof meta !== 'object') return false;
  const gate = meta.reviewGate;
  if (gate === undefined || gate === null || typeof gate !== 'object') {
    return false;
  }
  return (
    typeof (gate as ReviewGateCardMeta).id === 'string' &&
    typeof (gate as ReviewGateCardMeta).kind === 'string' &&
    typeof (gate as ReviewGateCardMeta).status === 'string' &&
    typeof (gate as ReviewGateCardMeta).sourceChannelId === 'string'
  );
}

export function hasWireframeCheckpointMeta(
  meta: MessageMeta | null,
): meta is MessageMeta & { wireframeCheckpoint: WireframeCheckpointCardMeta } {
  if (meta === null || typeof meta !== 'object') return false;
  const checkpoint = meta.wireframeCheckpoint;
  if (
    checkpoint === undefined ||
    checkpoint === null ||
    typeof checkpoint !== 'object'
  ) {
    return false;
  }
  return (
    typeof (checkpoint as WireframeCheckpointCardMeta).id === 'string' &&
    typeof (checkpoint as WireframeCheckpointCardMeta).kind === 'string' &&
    typeof (checkpoint as WireframeCheckpointCardMeta).status === 'string' &&
    typeof (checkpoint as WireframeCheckpointCardMeta).channelId === 'string'
  );
}

export function hasPlanningDesignCheckMeta(
  meta: MessageMeta | null,
): meta is MessageMeta & { planningDesignCheck: PlanningDesignCheckCardMeta } {
  if (meta === null || typeof meta !== 'object') return false;
  const check = meta.planningDesignCheck;
  if (check === undefined || check === null || typeof check !== 'object') {
    return false;
  }
  return (
    typeof (check as PlanningDesignCheckCardMeta).id === 'string' &&
    typeof (check as PlanningDesignCheckCardMeta).status === 'string' &&
    typeof (check as PlanningDesignCheckCardMeta).returnCount === 'number' &&
    typeof (check as PlanningDesignCheckCardMeta).sourceDesignMeetingId ===
      'string' &&
    typeof (check as PlanningDesignCheckCardMeta).designChannelId === 'string' &&
    typeof (check as PlanningDesignCheckCardMeta).planningChannelId === 'string'
  );
}
