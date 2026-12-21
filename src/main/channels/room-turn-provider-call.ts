/**
 * One provider call of a chat room turn (split out of
 * `room-auto-responder.ts`): provider checks → room persona → CLI session or
 * API stream → `turn.consume` checks and stores the output. Failures surface
 * as the room's code-only notice (`room-chat-notices.ts`); a room that closed
 * mid-call ends with `false` and no notice.
 *
 * The writing indicator and the call's lifetime belong to the responder
 * (`RoomAutoResponder.callTurn`); this module only reports when the provider
 * actually starts writing (`onWriting`).
 */

import type { ChatRoomMember } from '../../shared/chat-room-types';
import type { CompletionOptions, Message as ProviderMessage } from '../../shared/provider-types';
import { withChatRuntimeRules } from '../members/persona-builder';
import { consensusOnlyCliWorkspace } from '../providers/cli/cli-workspace';
import { CliProvider } from '../providers/cli/cli-provider';
import { isCliProvider } from '../providers/cli/is-cli-provider';
import { isSupportedChatCliCommand } from '../providers/factory';
import type { BaseProvider } from '../providers/provider-interface';
import { readTurnUserName } from '../user-profile/turn-user-name';
import type { ChatCallTracker, TrackedChatCall } from './chat-call-tracker';
import type { ChatTurnCallResult } from './chat-room-turn-types';
import { scopeForActivity } from './chat-error-meta';
import { CHAT_HISTORY_LIMIT, CHAT_RESPONSE_TIMEOUT_MS } from './chat-limits';
import type { ChatRoomService } from './chat-room-service';
import type { ChatSessionCoordinator } from './chat-session-coordinator';
import {
  InvalidChatOutputError, collectChatOutput, isEmptyChatOutput,
  roomOutputPersona, toModelInputMessage, turnPresenceLines,
} from './chat-whisper-output';
import type { MessageService } from './message-service';
import { participantAlias } from './participant-alias';
import type { RoomChatNotices } from './room-chat-notices';

export interface RoomTurnProviderCallDeps {
  messageService: Pick<MessageService, 'listByChannel'>;
  providerLookup: { get(id: string): BaseProvider | undefined };
  /**
   * 초기화가 끝난 합의 폴더 경로. 채팅방의 CLI 캐릭터는 여기서 실행된다.
   * 아직 초기화 전이면 throw 하는 함수를 넘긴다.
   */
  consensusPath: () => string;
  roomService?: Pick<ChatRoomService, 'getEffectivePersona'>;
  cliSessionCoordinator?: Pick<ChatSessionCoordinator, 'respond'>;
  readUserName: () => string;
  /** The responder's live calls; this call's abort controller is listed there while it runs. */
  calls: ChatCallTracker;
  notices: RoomChatNotices;
  isChannelClosed: (channelId: string) => boolean;
  assertChannelActive: (channelId: string) => void;
  /** The provider started writing: the writing indicator switches to `writing`. */
  onWriting: (call: TrackedChatCall) => void;
}

/** Abort reason used when a queued-but-unstarted turn is dropped by auto-run pause (plan D-12). */
export const ROUND_STOP_ABORT_REASON = 'round_stop_requested' as const;

export class RoomTurnProviderCall {
  constructor(private readonly deps: RoomTurnProviderCallDeps) {}

  /**
   * 단일 캐릭터의 provider 호출 1회. 실패 시 system error 알림으로 surface
   * (silent fallback 금지). 방이 닫혀 끝나면 알림 없이 'closed', 대기 중
   * 일시정지로 취소되면 알림 없이 'stopped'. 멤버별로 독립 — 한 명 실패가
   * 다음 멤버 응답 흐름을 막지 않는다.
   */
  async run(call: TrackedChatCall, provider: BaseProvider | undefined): Promise<ChatTurnCallResult> {
    const { turn } = call;
    const { channel, providerId, roomMembers } = turn;
    if (!provider) {
      this.deps.notices.appendSystemError(
        channel.id, providerId, 'provider_unavailable', scopeForActivity(turn.activity),
        undefined, turn.withinFailureNotice,
      );
      return 'failed';
    }

    const controller = new AbortController();
    this.deps.calls.addController(channel.id, controller, { stoppable: turn.stoppable === true });
    // The response clock covers this turn's own provider call only. A CLI turn
    // may first wait behind other rooms on the shared CLI queue; that wait is
    // not charged (the coordinator calls onStart when the turn leaves it).
    let started = false;
    let timedOut = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const startClock = (): void => {
      timeout = setTimeout(() => { timedOut = true; controller.abort(); }, CHAT_RESPONSE_TIMEOUT_MS);
    };
    const startWriting = (): void => {
      started = true;
      this.deps.calls.markStarted(channel.id, controller);
      startClock();
      this.deps.onWriting(call);
    };
    const wasStoppedBeforeStart = (): boolean =>
      !started && controller.signal.aborted && controller.signal.reason === ROUND_STOP_ABORT_REASON;
    try {
      if (
        provider.config?.type === 'cli' &&
        (!isSupportedChatCliCommand(provider.config.command) ||
          (provider instanceof CliProvider && provider.getPermissionAdapter() === null))
      ) {
        throw new Error('Unsupported chat CLI provider');
      }
      // The member's room persona snapshot, fixed when the room was made or
      // the member was invited (chat-room-service.ts).
      const basePersona = this.deps.roomService?.getEffectivePersona(channel.id, providerId);
      if (!basePersona) throw new Error('Chat persona unavailable');
      // Runtime rules join here, never the stored snapshot (spec 2026-10-01 F4-6).
      const persona = withChatRuntimeRules(roomOutputPersona(basePersona));
      const options = this.buildCompletionOptions(provider);
      // Seat-aware presence lines join every turn kind's hint here, the one place (spec 2026-12-10 §5-4).
      const hint = [turn.hint, ...turnPresenceLines(turn.userSeat, turn.userName)].join('\n');
      const persist = (raw: string): void => {
        this.deps.assertChannelActive(channel.id);
        if (!this.deps.providerLookup.get(providerId)) throw new Error('provider_unavailable');
        turn.consume(raw);
      };
      if (isCliProvider(provider)) {
        if (!this.deps.cliSessionCoordinator) throw new Error('Chat CLI session coordinator unavailable');
        const result = await this.deps.cliSessionCoordinator.respond({
          channelId: channel.id, provider, persona,
          options: options ?? {}, currentStateHint: hint,
          requiresNewInput: turn.requiresNewInput, userName: turn.userName,
          speakerName: (id) => this.speakerName(channel.id, id, roomMembers),
          assertActive: () => this.deps.assertChannelActive(channel.id),
          appendReply: persist,
          signal: controller.signal,
          onStart: startWriting,
        });
        if (wasStoppedBeforeStart()) return 'stopped';
        // A closed room is sorted out in the catch below; an open one gets a notice.
        if (result === null) throw new InvalidChatOutputError('empty_response');
      } else {
        const providerMessages = this.buildProviderMessages(channel.id, roomMembers, providerId, turn.userName);
        providerMessages.push({ role: 'system', content: hint });
        provider.resetConversationContext();
        started = true;
        this.deps.calls.markStarted(channel.id, controller);
        startClock();
        // Only API/local calls carry the output schema (spec 2026-10-08 F2):
        // a CLI cannot take one, and its session fingerprint stays untouched.
        const apiOptions = turn.structuredOutput
          ? { ...(options ?? {}), structuredOutput: turn.structuredOutput } : options;
        const fullContent = await collectChatOutput(provider.streamCompletion(
          providerMessages, persona, apiOptions, controller.signal,
        ), controller.signal);
        if (isEmptyChatOutput(fullContent)) throw new InvalidChatOutputError('empty_response');
        persist(fullContent);
      }
      return 'completed';
    } catch (err) {
      if (this.deps.isChannelClosed(channel.id)) return 'closed';
      if (wasStoppedBeforeStart()) return 'stopped';
      controller.abort();
      this.deps.notices.reportFailure(channel.id, providerId, err, {
        timedOut, action: 'generate-failed', scope: scopeForActivity(turn.activity),
        withinTransaction: turn.withinFailureNotice,
      });
      return 'failed';
    } finally {
      clearTimeout(timeout);
      this.deps.calls.removeController(channel.id, controller);
    }
  }

  /** The user's name for one call, checked against the conversation's AI names (spec 2026-10-22 6-4). */
  turnUserName(roomMembers: ChatRoomMember[] | null): string {
    return readTurnUserName(this.deps.readUserName, roomMembers);
  }

  /**
   * CLI 캐릭터의 실행 폴더를 정한다 — R12-X T4.
   *
   * Chat CLI always runs from the bounded consensus folder. Archived project
   * metadata must never expand a chat provider's filesystem or command
   * permissions.
   *
   * 여기서 나는 오류 (합의 폴더 미초기화) 는 호출자의
   * catch 를 타고 채팅방의 system 알림으로 나간다 — 삼키지 않는다.
   */
  private buildCompletionOptions(
    provider: BaseProvider,
  ): CompletionOptions | undefined {
    if (!isCliProvider(provider)) return undefined;

    const cliWorkspace = consensusOnlyCliWorkspace(this.deps.consensusPath());

    return { cliWorkspace };
  }

  /**
   * Reverse-chronological history → chronological provider input. Filters
   * out `tool` rows since the provider message shape only carries
   * user/assistant. Stored system rows must never arrive here (the provider
   * viewer excludes them in SQL: observer notices and legacy pre-pivot failure
   * lines alike), except the invite notice, which reads as a join line (spec
   * 2026-10-22 7-2); any other one is refused by {@link toModelInputMessage}
   * (`SystemRowInModelInputError`), which gives every other row its
   * model-facing labels without changing the stored DB content.
   */
  private buildProviderMessages(channelId: string, roomMembers: ChatRoomMember[] | null,
    providerId: string, userName: string): ProviderMessage[] {
    const recent = this.deps.messageService.listByChannel(channelId, {
      limit: CHAT_HISTORY_LIMIT,
    }, { kind: 'provider', providerId });
    return recent
      .slice()
      .reverse()
      .filter((m) => m.role !== 'tool')
      .map((m) => toModelInputMessage(m, (authorId) => this.speakerName(channelId, authorId, roomMembers), userName));
  }

  /**
   * Model-facing speaker label (API history and CLI input alike): the room
   * snapshot name, else the registered name, else the participant's opaque
   * alias — never the raw provider id, which on old installs names the
   * company or CLI (`claude` / `codex` / `gemini`, spec 2026-09-29 §C).
   */
  private speakerName(channelId: string, authorId: string, roomMembers: ChatRoomMember[] | null): string {
    return roomMembers?.find((member) => member.providerId === authorId)?.displayName
      ?? this.deps.providerLookup.get(authorId)?.displayName ?? participantAlias(channelId, authorId);
  }
}
