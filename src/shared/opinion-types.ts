/**
 * Opinion 도메인 타입 — migration 019-opinion-tables 컬럼과 1:1 camelCase 매핑.
 *
 * 지금 쓰는 것은 채팅방 의견 카드뿐이다 (`kind='self-raised'` /
 * `'user-raised'`, `meetingId` NULL). 회의 종류 값(`root` 등)과 회의 투표
 * 라운드 값은 전환 이전 DB 기록과 CHECK 제약을 읽기 위해 타입에만 남는다.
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

// ── 채팅방 [##본문] 카드 (T20 land — spec §4) ─────────────────────────

/**
 * 프로젝트 없는 채팅방 안에서 의견 카드 1+ 건을 등록하는 입력 (전역
 * 일반 채널은 2026-10-20 에 사라졌다, 이름만 옛 이름 그대로). caller (general-channel-opinion-flow 의 [##]
 * 자동 파싱, PostOpinionModal 의 사용자 입력 모달 두 가지) 가 동일한
 * surface 를 통해 호출.
 *
 * 룰 (T20, 2026-05-06):
 *   - `parts.length === 0` → ValidationError throw (caller 가 파서 결과
 *     0 건이면 호출 자체를 skip 해야 한다)
 *   - 각 part 는 opinion row 1 건이 된다 — kind 는 authorProviderId 로 결정:
 *     `null` = `'user-raised'`, 아니면 `'self-raised'`
 *   - parentId=null, meetingId=null, status='pending', round=0
 *   - authorLabel 자동 부여 — `${author}_${n}` (n = 채널 안 같은 author 의
 *     기존 카드 수 + 1, batch 안 incremental)
 *   - title null = service 가 content 첫 줄 / 80 자 cut 으로 derive
 */
export interface PostFromGeneralChannelInput {
  channelId: string;
  /** `null` = 사용자 발화. 아니면 그 AI 의 providerId. */
  authorProviderId: string | null;
  parts: Array<{
    /** `null` 이면 service 가 content 에서 derive. 아니면 그대로 저장. */
    title: string | null;
    /** 의견 본문 (parser 결과 body 또는 모달 본문). 빈 문자열 throw. */
    content: string;
  }>;
}

/** OpinionService.postFromGeneralChannel 결과. */
export interface PostFromGeneralChannelResult {
  channelId: string;
  /** 등장 순서대로 insert 된 opinion row N 개. */
  inserted: Opinion[];
}

// ── 채팅방 가벼운 투표 (T21 land — spec §11.13) ─────────────────────────

/**
 * 채팅방 의견 카드 1 건. T20 에서 영속된
 * `kind='self-raised' | 'user-raised'` opinion row 에 light vote 집계
 * (`agreeCount`/`opposeCount`) + 사용자 현재 투표 (`userVote`) 를 덧붙인
 * read-only projection. 회의 X — meetingId NULL row 만 대상.
 *
 * 정렬: `Opinion.createdAt` 오름차순 (등록 순서). 화면에서 최신을 위에
 * 두고 싶으면 renderer 가 reverse 한다 — backend 는 안정 정렬만 보장.
 */
export interface GeneralOpinionCard {
  /** opinion 도메인 row 통째 (kind/title/content/authorLabel 등). */
  opinion: Opinion;
  /** light round 의 'agree' 표 누적. light 표는 사용자만 넣는다. */
  agreeCount: number;
  /** light round 의 'oppose' 표 누적. */
  opposeCount: number;
  /**
   * 사용자 (voter_provider_id NULL) 의 현재 light 투표 — `null` = 미투표.
   * 사용자는 카드별 0 또는 1 row 만 유지 (service 가 toggle/replace 로 강제).
   */
  userVote: OpinionVoteValue | null;
}

/**
 * `opinion:listGeneralCards` IPC 결과 — 채팅방의 카드 N 건 + 카운터
 * 묶음. 화면이 한 번 호출 후 토글 시마다 refetch.
 */
export interface ListGeneralCardsResult {
  channelId: string;
  cards: GeneralOpinionCard[];
}

/**
 * `opinion:toggleLightVote` IPC 입력 — 사용자가 카드의 동의/반대 버튼
 * 토글. caller 는 같은 vote 재요청 (취소) / 다른 vote (대체) 둘 다
 * 같은 채널로 호출. backend 가 DELETE-or-REPLACE 로 1 row 미만 유지.
 *
 * `vote` semantics:
 *   - `'agree'` / `'oppose'` — 해당 vote 토글 (없으면 INSERT, 있으면 DELETE,
 *     반대 vote 가 있으면 REPLACE)
 *   - `'abstain'` 은 채팅방 light round 에서 사용 X (UI 미노출).
 *     IPC 측에서 zod 가 `'agree'` / `'oppose'` 만 허용.
 */
export interface ToggleLightVoteInput {
  /** 투표 대상 카드 UUID. opinion.id. meetingId 가 NULL 인 카드만 허용. */
  opinionId: string;
  /** 사용자가 클릭한 버튼 — 'agree' 또는 'oppose'. */
  vote: 'agree' | 'oppose';
}

/**
 * `OpinionService.toggleLightVote` / `opinion:toggleLightVote` 결과.
 *
 * 동작 결과 effect:
 *   - `'inserted'`  사용자가 처음 vote (이전 row 0 건)
 *   - `'removed'`   같은 vote 재클릭 (취소)
 *   - `'replaced'`  반대 vote 가 있어 교체 (이전 DELETE + 신규 INSERT)
 */
export type ToggleLightVoteEffect = 'inserted' | 'removed' | 'replaced';

export interface ToggleLightVoteResult {
  opinionId: string;
  effect: ToggleLightVoteEffect;
  /** 토글 후 사용자 vote — `'removed'` 면 `null`, 나머지는 input.vote 와 동일. */
  userVote: OpinionVoteValue | null;
  /** 토글 후 light round 의 카드 누적 카운터 (agree). */
  agreeCount: number;
  /** 토글 후 light round 의 카드 누적 카운터 (oppose). */
  opposeCount: number;
}
