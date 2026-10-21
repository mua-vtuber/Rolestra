/**
 * Opinion 도메인 타입 — migration 019-opinion-tables 컬럼과 1:1 camelCase 매핑.
 *
 * 지금 이 표의 행은 방 투표의 질문 보관용으로만 쓴다 (`kind='user-raised'`,
 * `meetingId` NULL — `main/meetings/chat-vote-repository.ts`, 명세
 * 2026-10-21 unified-vote D1). 옛 의견 카드(`self-raised`·`user-raised`),
 * 가벼운 표(`light`), 회의 종류 값(`root` 등)과 회의 투표 라운드 값은 전환
 * 이전·옛 DB 기록과 CHECK 제약, 옛 메시지 메타를 읽기 위해 타입에만 남는다.
 *
 * spec docs/superpowers/specs/2026-05-01-rolestra-channel-roles-design.md
 *  - §5  데이터 모델 (opinion + opinion_vote)
 */

// ── enum (DB CHECK 제약과 정합) ──────────────────────────────────────────

/**
 * 의견 종류:
 * - `root`        전환 이전 회의 step 1 의견 (parent 없음)
 * - `revise`      자유 토론 수정안 (parent 있음)
 * - `block`       자유 토론 반대안 (parent 있음)
 * - `addition`    자유 토론 보강안 (parent 있음)
 * - `self-raised` 채팅방 AI 발화 [##본문] (회의 X)
 * - `user-raised` 채팅방 사용자 발화 [##본문] 또는 의견 게시 모달
 */
export type OpinionKind =
  | 'root'
  | 'revise'
  | 'block'
  | 'addition'
  | 'self-raised'
  | 'user-raised';

/**
 * 의견 status. 채팅방 카드는 항상 `pending` 이고, 나머지 값은 전환 이전
 * 회의 기록에만 있다:
 * - `pending`   초기값 (의견 제시 / 자유 토론 진입 시)
 * - `agreed`    합의 도달 (만장일치 quick_vote 또는 자유 토론 종결)
 * - `rejected`  명시적 반대 다수 → 회의록 [제외]
 * - `excluded`  논의 후 수용 가능 — 회의록 [제외] + 사용자 재발화 안내
 */
export type OpinionStatus = 'pending' | 'agreed' | 'rejected' | 'excluded';

/** 투표 값 — 사용자 light 표와 전환 이전 회의 표가 함께 쓴다. */
export type OpinionVoteValue = 'agree' | 'oppose' | 'abstain';

/**
 * 투표 라운드 종류 (`opinion_vote.round_kind` CHECK 제약):
 * - `quick_vote`       step 2.5 일괄 동의 투표 (의견 list 통째 한 번에)
 * - `free_discussion`  step 3 자유 토론 (의견 1 건씩 round-by-round)
 * - `light`            R12-C2 P4 T21 — 채팅방 가벼운 동의/반대 (회의 X)
 *                      voter_provider_id NULL (사용자 1 인) / round 0 / comment NULL
 */
export type OpinionRoundKind = 'quick_vote' | 'free_discussion' | 'light';

// ── DB row 매핑 ─────────────────────────────────────────────────────────

/** opinion 테이블 row 의 camelCase 매핑. */
export interface Opinion {
  id: string;
  parentId: string | null;
  /** NULL = 채팅방 [##] 카드 (회의 없이 등록). */
  meetingId: string | null;
  channelId: string;
  kind: OpinionKind;
  /** NULL = 사용자 의견, 또는 AI 삭제 후에도 보존된 의견 (author_label 로 식별). */
  authorProviderId: string | null;
  /** 회의 단위 발화 카운터 — 형식 `<provider>_<n>` (예 `codex_1`). */
  authorLabel: string;
  title: string | null;
  content: string | null;
  rationale: string | null;
  status: OpinionStatus;
  /** status='rejected'/'excluded' 시 회의록 제외 사유 (모더레이터 작성). */
  exclusionReason: string | null;
  round: number;
  createdAt: number;
  updatedAt: number;
}

/** opinion_vote 테이블 row 의 camelCase 매핑. */
export interface OpinionVote {
  id: string;
  /** 투표 대상 의견 UUID. opinion.id FK. */
  targetId: string;
  /** NULL = 사용자 표, 또는 AI 삭제 후에도 보존된 투표 row. */
  voterProviderId: string | null;
  vote: OpinionVoteValue;
  comment: string | null;
  round: number;
  roundKind: OpinionRoundKind;
  createdAt: number;
}
