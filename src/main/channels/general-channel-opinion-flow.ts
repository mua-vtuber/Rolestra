/**
 * GeneralChannelOpinionFlow — R12-C2 P4 T20.
 *
 * 프로젝트 없는 보관 전 채팅방(`channel.kind === 'user'`,
 * `projectId === null`, 방 행이 있고 `archivedAt === null`) 메시지에 들어
 * 있는 `[##본문]` segment 를 자동 파싱해 의견 카드 (opinion row,
 * `meetingId=null`) 로 등록한다. 전역 일반 채널은 2026-10-20 에 사라졌고
 * (명세 2026-10-20 6-1), 옛 일반 채널 행은 여기서 카드를 만들지
 * 않는다. 클래스·메서드 이름(`postFromGeneralChannel`)은 옛 이름 그대로다.
 *
 * spec docs/specs/2026-05-01-rolestra-channel-roles-design.md
 *  - §4 `[##본문]` 강제, 한 메시지 안 여러 개 가능
 *  - §11.13 `kind='self-raised'` (직원) / `'user-raised'` (사용자) 카드
 *
 * 책임 분리:
 *   - {@link DmAutoResponder} — 채팅방 AI 차례 응답. AI 가 응답하면 그
 *     응답 메시지가 다시 'message' 이벤트로 들어와 본 flow 가 자동으로
 *     `kind='self-raised'` 카드를 등록한다 (응답 안에 [##본문] 이 있으면).
 *
 * 동작 룰:
 *   1. `message.authorKind` 가 'user' 또는 'member' 일 때만 처리.
 *      'system' 메시지는 skip — 자동 카드 등록 대상 X.
 *   2. 채널 lookup 실패 → 로그 + skip (silent fallback X — 채널 부재는 race
 *      또는 데이터 불일치를 의미).
 *   3. 보관 전 채팅방이 아니면 skip.
 *   4. parser 결과 0 건 → silent skip (잡담만 있는 메시지 = 정상 흐름).
 *   5. parser 결과 1+ 건 → 한 batch 로 OpinionService 호출. 실패 시 로그 +
 *      관전자 알림, throw 하지 않음 (listener context 라 'message' 이벤트
 *      catch 흐름이 message 영속을 깨면 안 됨).
 *
 * authorProviderId 매핑:
 *   - `authorKind='user'` → `null` (kind='user-raised')
 *   - `authorKind='member'` → `message.authorId` (provider id 그대로,
 *     kind='self-raised')
 */

import type { Message } from '../../shared/message-types';
import { parseDoubleHash } from '../../shared/parsers/double-hash-parser';
import { tryGetLogger } from '../log/logger-accessor';
import type { OpinionService } from '../meetings/opinion-service';
import type { ChannelService } from './channel-service';
import type { MessageService } from './message-service';

export interface GeneralChannelOpinionFlowDeps {
  channelService: Pick<ChannelService, 'get'>;
  opinionService: Pick<OpinionService, 'postFromGeneralChannel'>;
  /**
   * B3 — used to append an observer-visible `meta.chatError` notice when
   * `postFromGeneralChannel` throws, so the failure is not only logged
   * but also visible to the user (see the `onMessage` catch block).
   */
  messageService: Pick<MessageService, 'append'>;
  roomService: { get(channelId: string): { archivedAt: number | null } | null };
}

export class GeneralChannelOpinionFlow {
  constructor(private readonly deps: GeneralChannelOpinionFlowDeps) {}

  /**
   * MessageService 'message' 이벤트 핸들러. listener context — throw 금지
   * (caller (index.ts) 가 별도 catch 하긴 하지만, message 영속 흐름을
   * 어차피 막지 않도록 본 method 안에서 swallow + 로그).
   */
  onMessage(message: Message): void {
    if (message.visibility === 'whisper') return;
    // 'system' authorKind 는 카드 등록 대상 X — 인계 / 회의 시작 알림 등
    // 자동 메시지가 [##] 본문을 우연히 포함해도 잡지 않는다.
    if (message.authorKind !== 'user' && message.authorKind !== 'member') {
      return;
    }

    const channel = this.deps.channelService.get(message.channelId);
    if (!channel) {
      tryGetLogger()?.warn({
        component: 'general-channel-opinion-flow',
        action: 'channel-missing',
        result: 'failure',
        metadata: { channelId: message.channelId, messageId: message.id },
      });
      return;
    }
    if (channel.projectId !== null || channel.kind !== 'user' ||
      this.deps.roomService.get(channel.id)?.archivedAt !== null) return;

    const matches = parseDoubleHash(message.content);
    if (matches.length === 0) return;

    const authorProviderId =
      message.authorKind === 'user' ? null : message.authorId;
    const parts = matches.map((m) => ({
      title: null as string | null,
      content: m.body,
    }));

    try {
      const result = this.deps.opinionService.postFromGeneralChannel({
        channelId: channel.id,
        authorProviderId,
        parts,
      });
      tryGetLogger()?.info({
        component: 'general-channel-opinion-flow',
        action: 'post-from-general',
        result: 'success',
        metadata: {
          channelId: channel.id,
          messageId: message.id,
          inserted: result.inserted.length,
          authorKind: message.authorKind,
        },
      });
    } catch (err) {
      // Listener swallow — message 자체는 이미 persist 됐으므로 카드 등록
      // 실패가 사용자 입력을 막아선 안 된다. 로그 loudly.
      tryGetLogger()?.warn({
        component: 'general-channel-opinion-flow',
        action: 'post-failed',
        result: 'failure',
        metadata: {
          channelId: channel.id,
          messageId: message.id,
          error: err instanceof Error ? err.message : String(err),
        },
      });
      // B3 — the failure must also be visible to the user, not only
      // logged. Stores a code (never a sentence, per CLAUDE.md); the
      // renderer's `chat-notice.ts` translates it. This is an
      // observer-only notice (`message-visibility.ts` excludes any row
      // carrying `meta.chatError` from every model input path), so it
      // cannot leak into an AI's context. A second failure appending the
      // notice itself (e.g. the channel closed in the meantime) is
      // swallowed the same way — the original card-registration failure
      // is already logged above and message persistence must not break.
      try {
        this.deps.messageService.append({
          channelId: channel.id,
          meetingId: null,
          authorId: 'system',
          authorKind: 'system',
          role: 'system',
          content: 'opinion_registration_failed',
          meta: { chatError: 'opinion_registration_failed' },
        });
      } catch (noticeErr) {
        tryGetLogger()?.warn({
          component: 'general-channel-opinion-flow',
          action: 'notice-append-failed',
          result: 'failure',
          metadata: {
            channelId: channel.id,
            messageId: message.id,
            error: noticeErr instanceof Error ? noticeErr.message : String(noticeErr),
          },
        });
      }
    }
  }
}
