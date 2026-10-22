/**
 * `[##본문]` 파서 — AI 투표 제안 표시 추출 (명세 2026-10-21 unified-vote 6-1).
 *
 * 채팅방 AI 의 공개 발언 안에 `[##...]` 으로 감싼 segment 하나가 사용자에게
 * 보이는 투표 제안 하나가 된다. 그 외 텍스트는 일반 대화다. 사용자가 직접 쓴
 * `[##...]` 은 아무것도 만들지 않는다 — 어떤 메시지를 읽을지는 caller 가 정한다.
 *
 * 룰 (단순 / 결정적):
 *   1. 패턴 = `[##` 시작, 첫 `]` 종결 (중첩 disallow — 첫 닫힘 우선).
 *   2. 본문 trim. trim 결과 빈 문자열이면 skip (의미 없는 빈 제안 차단).
 *   3. 닫히지 않은 `[##` (closing `]` 없음) 은 skip — 사용자가 입력 도중
 *      엔터 친 경우 / 잘못된 마크업 모두 노이즈로 간주.
 *   4. 한 메시지 안 N 회 등장 가능 — 등장 순서 유지해 배열 반환.
 *   5. `]` 가 본문 안에 들어가야 하는 경우 escape 룰 X (간단함 우선) —
 *      필요 시 사용자가 두 segment 로 나눠 작성.
 *
 * 본 파서는 *순수 함수* — IO / DB / IPC 의존 X. caller (main 측
 * `chat-vote-proposal-flow.ts`) 가 매칭 결과를 제안 행으로 저장한다.
 */

/** 단일 `[##본문]` 매칭 결과. */
export interface DoubleHashMatch {
  /** trim 한 본문 (제안 질문). 빈 문자열은 본 배열에 등장 X. */
  body: string;
  /** 원본 텍스트 안 `[##` 의 시작 인덱스 (UTF-16 단위). */
  start: number;
  /** 원본 텍스트 안 `]` 의 종료 인덱스 (exclusive, UTF-16 단위). */
  end: number;
}

/** `[##` 시작 + `]` 가 아닌 문자 0+ + `]` — 전역 매칭. */
const DOUBLE_HASH_PATTERN = /\[##([^\]]*)\]/g;

/**
 * 메시지 본문에서 `[##...]` segment 를 모두 추출한다.
 *
 * @param text 메시지 content (Message.content). `null` / `undefined` 는
 *             caller 가 차단 — 본 함수는 string 만 받는다.
 * @returns 매칭 0+ 개. 빈 배열 = 제안 없음 (일반 대화).
 */
export function parseDoubleHash(text: string): DoubleHashMatch[] {
  const matches: DoubleHashMatch[] = [];
  for (const m of text.matchAll(DOUBLE_HASH_PATTERN)) {
    const rawBody = m[1];
    const start = m.index;
    const rawMatch = m[0];
    if (
      rawBody === undefined ||
      start === undefined ||
      rawMatch === undefined
    ) {
      continue;
    }
    const body = rawBody.trim();
    if (body.length === 0) continue;
    matches.push({
      body,
      start,
      end: start + rawMatch.length,
    });
  }
  return matches;
}
