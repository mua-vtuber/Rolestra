/**
 * RoomAutoResponder — answers every public user row of an open chat room
 * (DMs are gone, spec 2026-10-22 dm-removal; this was `DmAutoResponder`).
 *
 * Wired up at startup by `bootstrap/chat-event-bridges.ts`, which receives
 * every channel message via `MessageService.on('message')` and forwards the
 * public user rows of open chat rooms here.
 *
 * Rooms run one round per user message; each member's
 * turn, its whispers and their threads of private replies live in
 * `chat-room-turns.ts`. A round in which every member stayed silent ends with
 * one observer-only `round_all_silent` notice (spec 2026-10-01 F3).
 *
 * One provider call of a turn lives in `room-turn-provider-call.ts`; its
 * code-only failure notices in `room-chat-notices.ts`. A room closed by
 * archive, delete, pause or shutdown ends the turn without a notice.
 *
 * A user whisper starts its recipient's reply call (`replyToUserWhisper`,
 * spec 2026-10-18 8-3) beside the round queue, so one room can have a round
 * turn and several reply calls running at once; `ChatCallTracker` keeps their
 * abort controllers and writing indicators apart by `callId` (8-4).
 */

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Channel } from '../../shared/channel-types';
import type { ChatRoomMember } from '../../shared/chat-room-types';
import type { Message as ChannelMessage } from '../../shared/message-types';
import type { RoomSeat } from '../../shared/room-seat-types';
import type {
  ChatActivityPhase, StreamChatActivityPayload, StreamChatRoundPayload,
} from '../../shared/stream-events';
import { tryGetLogger } from '../log/logger-accessor';
import type { BaseProvider } from '../providers/provider-interface';
import { isCliProvider } from '../providers/cli/is-cli-provider';
import type { ChannelService } from './channel-service';
import type { MessageService } from './message-service';
import type { ChatRoomService } from './chat-room-service';
import type { ChatSessionCoordinator } from './chat-session-coordinator';
import { ChatCallTracker, type TrackedChatCall } from './chat-call-tracker';
import type { ChatUserWhisperReplyRepository } from './chat-user-whisper-reply-repository';
import { ChatUserWhisperTurns } from './chat-user-whisper-turns';
import { ChatRoomTurns, type ChatRoundSource, type ChatTurnCall, type RoomTurnOutcome } from './chat-room-turns';
import { chatRoundSourceKindOf, type ChatTurnCallResult, type RoundSourceKind } from './chat-room-turn-types';
import { ROOM_RESPONDER_LOG_COMPONENT, RoomChatNotices } from './room-chat-notices';
import {
  ROUND_FINISHED_EVENT,
  RoomRoundQueue,
  RoundExecutionError,
  type RoomRoundControl,
  type RoundEnqueuer,
  type RoundFinishedEvent,
  type RoundResult,
} from './room-round-queue';
import { ROUND_STOP_ABORT_REASON, RoomTurnProviderCall } from './room-turn-provider-call';
import { RoomUserWhisperReplies } from './room-user-whisper-replies';

export { chatRoundSourceKindOf, type RoundSourceKind } from './chat-room-turn-types';
export {
  ROUND_FINISHED_EVENT,
  type RoomRoundControl,
  type RoundEndReason,
  type RoundEnqueuer,
  type RoundFinishedEvent,
} from './room-round-queue';

export interface RoomAutoResponderDeps {
  channelService: Partial<Pick<ChannelService, 'get'>>;
  messageService: Pick<MessageService, 'listByChannel' | 'append' | 'appendWhisper'>;
  providerLookup: { get(id: string): BaseProvider | undefined };
  /**
   * 초기화가 끝난 합의 폴더 경로. 채팅방의 CLI 캐릭터는 여기서 실행된다.
   * 아직 초기화 전이면 throw 하는 함수를 넘긴다.
   */
  consensusPath: () => string;
  roomService?: Pick<ChatRoomService, 'get' | 'listMembers' | 'listRoundMembers' | 'getEffectivePersona' | 'assertActive'>;
  cliSessionCoordinator?: Pick<ChatSessionCoordinator, 'respond' | 'closeRoom' | 'shutdown'>;
  roundRepository?: {
    claim(channelId: string, userMessageId: string): boolean;
    finish(channelId: string, userMessageId: string): void;
    interrupt(channelId: string, userMessageId: string): void;
    interruptChannel(channelId: string): void;
    interruptRunning(): void;
  };
  /** Reply-call state of user whispers (spec 2026-10-18 8-6). */
  userWhisperReplies: Pick<ChatUserWhisperReplyRepository, 'finish' | 'interruptChannel'>;
  /**
   * The user's current model name (`readModelUserName`, spec 2026-10-22
   * user-nickname 4-2): the nickname or `User`. Read once per call.
   */
  readUserName: () => string;
  /** Reads the user's effective seat for each turn call (spec 2026-12-10 §5-4). */
  readUserSeat: (channelId: string) => RoomSeat;
}

/**
 * Event name of the writing indicator (spec 2026-10-01 F5): every provider
 * call of a chat turn emits `queued` (a CLI turn waiting on the shared CLI
 * queue), `writing`, and always `idle` when it ends. Payload:
 * {@link StreamChatActivityPayload}. Nothing is stored; the stream bridge
 * forwards it to the renderer as `stream:chat-activity`.
 */
export const CHAT_ACTIVITY_EVENT = 'activity';

/**
 * Event name of the round signal (QA M1 on spec 2026-10-01 F1/F5): `true`
 * when a channel gets its first pending round, `false` when
 * the last one is gone — or at once when the room closes. Payload:
 * {@link StreamChatRoundPayload}; forwarded as `stream:chat-round`.
 */
export const CHAT_ROUND_EVENT = 'round';

export class RoomAutoResponder extends EventEmitter implements RoomRoundControl, RoundEnqueuer {
  private shuttingDown = false;
  private readonly queue = new RoomRoundQueue();
  private readonly currentRoundStoppable = new Map<string, boolean>();
  private readonly closedRooms = new Set<string>();
  private readonly closeTasks = new Set<Promise<void>>();
  /** Every provider call each channel has queued or writing, and their abort controllers. */
  private readonly calls = new ChatCallTracker();
  private readonly roomTurns: ChatRoomTurns;
  private readonly userWhisperReplies: RoomUserWhisperReplies;
  private readonly notices: RoomChatNotices;
  private readonly providerCall: RoomTurnProviderCall;
  constructor(private readonly deps: RoomAutoResponderDeps) {
    super();
    const isChannelClosed = (channelId: string): boolean => this.isChannelClosed(channelId);
    const assertChannelActive = (channelId: string): void => this.assertChannelActive(channelId);
    this.notices = new RoomChatNotices({
      messageService: deps.messageService, providerLookup: deps.providerLookup, isChannelClosed,
    });
    this.providerCall = new RoomTurnProviderCall({
      messageService: deps.messageService, providerLookup: deps.providerLookup,
      consensusPath: deps.consensusPath, roomService: deps.roomService,
      cliSessionCoordinator: deps.cliSessionCoordinator, readUserName: deps.readUserName,
      calls: this.calls, notices: this.notices, isChannelClosed, assertChannelActive,
      onWriting: (call) => this.reportActivity(call, 'writing'),
    });
    this.roomTurns = new ChatRoomTurns({
      roomService: deps.roomService,
      messageService: deps.messageService, providerLookup: deps.providerLookup,
      callTurn: (turn) => this.callTurn(turn),
      isChannelClosed,
      isStopRequested: (channelId) => this.queue.isStopRequested(channelId),
      assertChannelActive,
      reportWhisperFailure: (channelId, senderId, error, scope) =>
        this.notices.reportFailure(channelId, senderId, error, { timedOut: false, action: 'whisper-store-failed', scope }),
      reportTurnFailure: (channelId, senderId, error, scope) =>
        this.notices.reportFailure(channelId, senderId, error, { timedOut: false, action: 'turn-start-failed', scope }),
      turnUserName: (roomMembers) => this.providerCall.turnUserName(roomMembers),
      readUserSeat: deps.readUserSeat,
    });
    const userWhisperTurns = deps.roomService ? new ChatUserWhisperTurns({
      roomService: deps.roomService, messageService: deps.messageService,
      userWhisperReplies: deps.userWhisperReplies,
      callTurn: (turn) => this.callTurn(turn),
      isChannelClosed, assertChannelActive,
      turnUserName: (roomMembers) => this.providerCall.turnUserName(roomMembers),
      readUserSeat: deps.readUserSeat,
    }) : null;
    this.userWhisperReplies = new RoomUserWhisperReplies({
      userWhisperTurns, userWhisperReplies: deps.userWhisperReplies, notices: this.notices, isChannelClosed,
    });
  }

  /**
   * True while this channel has a round running or waiting
   * behind one. The pass button is refused then (spec 2026-10-01 F1-5).
   */
  hasActiveRound(channelId: string): boolean {
    return this.queue.hasActive(channelId);
  }

  isRoundActive(channelId: string): boolean {
    return this.queue.hasActive(channelId);
  }

  /** Requests a soft stop after the currently speaking turn of an `auto`/`advance` round. */
  stopAfterCurrentTurn(channelId: string): void {
    if (this.currentRoundStoppable.get(channelId) === false) return;
    this.queue.requestStop(channelId);
    this.calls.abortUnstarted(channelId, ROUND_STOP_ABORT_REASON);
  }

  /** Number of rounds queued behind the currently running round for `channelId`. */
  queuedRoundCount(channelId: string): number {
    return this.queue.queuedRoundCount(channelId);
  }

  /**
   * Channels whose round signal is on right now — what `stream:chat-round`
   * last reported for each (QA M1). A reloaded renderer starts from this.
   */
  activeRoundChannelIds(): string[] {
    return this.queue.activeChannelIds();
  }

  /**
   * Enqueues one round whose source row was already claimed by the caller
   * (`RoundTrigger.startRound`). Always emits `round-finished` exactly once
   * across every exit path.
   */
  async enqueueRound(channel: Channel, source: ChannelMessage, sourceKind: RoundSourceKind): Promise<void> {
    if (this.shuttingDown) {
      this.reportRoundFinished({
        channelId: channel.id,
        source: { messageId: source.id, kind: sourceKind },
        outcomes: [],
        endReason: 'closed',
      });
      return;
    }

    let result: RoundResult = { endReason: 'error', outcomes: [] };
    try {
      await this.queue.enqueue(
        channel.id,
        async () => {
          result = await this.handleNow(source, channel, sourceKind);
        },
        {
          onRoundStart: () => this.reportRound(channel.id, true),
          onRoundIdle: () => this.reportRound(channel.id, false),
        },
      );
    } catch (error) {
      if (error instanceof RoundExecutionError) {
        result = { endReason: 'error', outcomes: error.outcomes };
        throw error.cause;
      }
      throw error;
    } finally {
      this.reportRoundFinished({
        channelId: channel.id,
        source: { messageId: source.id, kind: sourceKind },
        outcomes: result.outcomes,
        endReason: result.endReason,
      });
    }
  }

  /**
   * Runs the reply call of a stored user whisper (spec 2026-10-18 8-3)
   * outside the round queue; see {@link RoomUserWhisperReplies.start}. Never rejects.
   */
  replyToUserWhisper(whisper: ChannelMessage, channel: Channel): Promise<void> {
    return this.userWhisperReplies.start(whisper, channel);
  }

  /** Resolves once the room has no user-whisper reply call left running. */
  whenUserWhisperRepliesSettled(channelId: string): Promise<void> {
    return this.userWhisperReplies.whenSettled(channelId);
  }

  /** True while `channelId` has any user-whisper reply call running (for `RoomActivityProbe`). */
  hasUserWhisperReplyRunning(channelId: string): boolean {
    return this.userWhisperReplies.hasRunning(channelId);
  }

  private async handleNow(
    source: ChannelMessage,
    channel: Channel,
    sourceKind: RoundSourceKind,
  ): Promise<RoundResult> {
    if (this.isChannelClosed(channel.id)) {
      this.deps.roundRepository?.interrupt(channel.id, source.id);
      return { endReason: 'closed', outcomes: [] };
    }
    try {
      this.assertChannelActive(channel.id);
      // Only chat rooms answer (spec 2026-10-22 dm-removal); anything else is a wiring error.
      const room = this.deps.roomService?.get(channel.id) ? this.deps.roomService : null;
      if (channel.kind !== 'user' || room === null) throw new Error(`Chat room not found: ${channel.id}`);
      const roomMembers = room.listMembers(channel.id);
      // Speaker names use every member; regular turns only round members (spec 2026-10-20 7-5).
      const members = room.listRoundMembers(channel.id, source.id);
      if (members.length === 0) {
        tryGetLogger()?.warn({
          component: ROOM_RESPONDER_LOG_COMPONENT,
          action: 'no-member',
          result: 'failure',
          metadata: { channelId: channel.id },
        });
        this.deps.roundRepository?.finish(channel.id, source.id);
        return { endReason: 'no_member', outcomes: [] };
      }

      return await this.runRound(channel, {
        messageId: source.id,
        kind: chatRoundSourceKindOf(sourceKind),
        roundSourceKind: sourceKind,
      }, members, roomMembers);
    } catch (error) {
      if (error instanceof RoundExecutionError) {
        throw error;
      }
      this.deps.roundRepository?.interrupt(channel.id, source.id);
      throw error;
    }
  }

  /**
   * One round of a room, bound to an already-claimed source row.
   * Every member takes one regular turn in order; each turn runs its whisper
   * threads to the end before the next member (`chat-room-turns.ts`).
   *
   * When every member's regular turn was an explicit silence, the observer
   * gets one code-only notice (spec 2026-10-01 F3). A failed turn, a stopped
   * auto round, or a room that closed during the round never produces it.
   */
  private async runRound(
    channel: Channel,
    source: ChatRoundSource,
    members: ReadonlyArray<{ providerId: string }>,
    roomMembers: ChatRoomMember[] | null,
  ): Promise<RoundResult> {
    const sourceMessageId = source.messageId;
    const stoppable = source.roundSourceKind === 'advance' || source.roundSourceKind === 'auto';
    this.currentRoundStoppable.set(channel.id, stoppable);
    const outcomes: RoomTurnOutcome[] = [];
    let stopped = false;
    try {
      for (const member of members) {
        if (this.isChannelClosed(channel.id)) break;
        if (stoppable && this.queue.isStopRequested(channel.id)) {
          stopped = true;
          break;
        }
        const outcome = await this.roomTurns.runTurn(channel, member.providerId, roomMembers, source);
        if (outcome === 'stopped') {
          stopped = true;
          break;
        }
        outcomes.push(outcome);
      }
      if (this.isChannelClosed(channel.id)) {
        this.deps.roundRepository?.interrupt(channel.id, sourceMessageId);
        return { endReason: 'closed', outcomes };
      }
      if (stopped) {
        this.queue.clearStop(channel.id);
        this.deps.roundRepository?.finish(channel.id, sourceMessageId);
        return { endReason: 'stopped', outcomes };
      }
      if (outcomes.length === members.length && outcomes.every((outcome) => outcome === 'silent')) {
        this.notices.appendRoundSilence(channel.id);
      }
      if (stoppable) this.queue.clearStop(channel.id);
      this.deps.roundRepository?.finish(channel.id, sourceMessageId);
      return { endReason: 'completed', outcomes };
    } catch (error) {
      this.deps.roundRepository?.interrupt(channel.id, sourceMessageId);
      throw new RoundExecutionError(error, outcomes);
    } finally {
      this.currentRoundStoppable.delete(channel.id);
    }
  }

  /**
   * 단일 캐릭터의 provider 호출 1회 (`room-turn-provider-call.ts`) 를 감싼다.
   *
   * Writing indicator (spec 2026-10-01 F5): a CLI call reports `queued`
   * until the shared CLI queue starts it (`onStart` → `writing`); any other
   * call reports `writing` at once. `idle` follows in `finally` on every
   * exit path — stored output, failure notice, missing provider, timeout
   * and closed room alike.
   */
  private async callTurn(turn: ChatTurnCall): Promise<ChatTurnCallResult> {
    this.assertChannelActive(turn.channel.id);
    const provider = this.deps.providerLookup.get(turn.providerId);
    const call: TrackedChatCall = { callId: randomUUID(), turn };
    this.reportActivity(call, provider !== undefined && isCliProvider(provider) ? 'queued' : 'writing');
    try {
      return await this.providerCall.run(call, provider);
    } finally {
      this.reportActivity(call, 'idle');
    }
  }

  /**
   * Reports one call's phase. A closed room never gets a new `queued` or
   * `writing` (a queued CLI turn of a closed room is dropped before it
   * starts); `idle` is reported once per call, possibly early by
   * {@link endChannelActivity} when the room closes.
   */
  private reportActivity(call: TrackedChatCall, phase: ChatActivityPhase): void {
    const channelId = call.turn.channel.id;
    if (phase === 'idle') {
      if (!this.calls.release(channelId, call.callId)) return;
    } else {
      if (this.isChannelClosed(channelId)) return;
      this.calls.markActive(channelId, call);
    }
    this.emitActivity(call, phase);
  }

  private emitActivity(call: TrackedChatCall, phase: ChatActivityPhase): void {
    const { turn } = call;
    this.emitSignal(CHAT_ACTIVITY_EVENT, {
      channelId: turn.channel.id, providerId: turn.providerId, callId: call.callId, phase, ...turn.activity,
    } satisfies StreamChatActivityPayload);
  }

  private reportRound(channelId: string, active: boolean): void {
    this.emitSignal(CHAT_ROUND_EVENT, { channelId, active } satisfies StreamChatRoundPayload);
  }

  private reportRoundFinished(event: RoundFinishedEvent): void {
    this.emitSignal(ROUND_FINISHED_EVENT, event);
  }

  /** Ends the writing indicator of every call of a channel whose room just closed or paused (QA m6). */
  private endChannelActivity(channelId: string): void {
    for (const call of this.calls.releaseChannel(channelId)) this.emitActivity(call, 'idle');
  }

  /** A listener failure is logged and never breaks the turn or round it reports on. */
  private emitSignal(
    event: string,
    payload: StreamChatActivityPayload | StreamChatRoundPayload | RoundFinishedEvent,
  ): void {
    try {
      this.emit(event, payload);
    } catch (error) {
      tryGetLogger()?.error({ component: ROOM_RESPONDER_LOG_COMPONENT, action: 'signal-listener-error',
        result: 'failure', metadata: { event, channelId: payload.channelId,
          error: error instanceof Error ? error.message : String(error) } });
    }
  }

  private assertChannelActive(channelId: string): void {
    if (this.isChannelClosed(channelId)) {
      throw new Error(`Chat channel closed: ${channelId}`);
    }
  }

  private isChannelClosed(channelId: string): boolean {
    if (this.shuttingDown) return true;
    if (this.closedRooms.has(channelId)) return true;
    if (this.deps.channelService.get && !this.deps.channelService.get(channelId)) return true;
    const room = this.deps.roomService?.get(channelId);
    return room !== undefined && room !== null && room.archivedAt !== null;
  }

  closeRoom(channelId: string): void {
    this.closedRooms.add(channelId);
    this.queue.clearStop(channelId);
    this.calls.abortChannel(channelId);
    // The observer stops seeing "writing" / "waiting" now, not when a queued
    // CLI turn of this room finally reaches the front of the shared queue.
    this.endChannelActivity(channelId);
    if (this.queue.markEndedEarly(channelId)) {
      this.reportRound(channelId, false);
    }
    // The round-repository interrupt must never block the CLI clone cleanup
    // below (D3): a stuck coordinator queue entry or leaked clone is worse
    // than an unrecorded round interrupt, and both must be attempted.
    try {
      this.deps.roundRepository?.interruptChannel(channelId);
    } catch (error) {
      tryGetLogger()?.error({ component: ROOM_RESPONDER_LOG_COMPONENT, action: 'interrupt-round',
        result: 'failure', metadata: { channelId, error: error instanceof Error ? error.message : String(error) } });
    }
    // Same rule for the room's running user-whisper replies (spec 2026-10-18 8-6).
    try {
      this.deps.userWhisperReplies.interruptChannel(channelId);
    } catch (error) {
      tryGetLogger()?.error({ component: ROOM_RESPONDER_LOG_COMPONENT, action: 'interrupt-user-whisper-replies',
        result: 'failure', metadata: { channelId, error: error instanceof Error ? error.message : String(error) } });
    }
    const closeTask = this.deps.cliSessionCoordinator?.closeRoom(channelId).catch((error: unknown) => {
      tryGetLogger()?.error({ component: ROOM_RESPONDER_LOG_COMPONENT, action: 'close-room',
        result: 'failure', metadata: { channelId, error: String(error) } });
    });
    if (closeTask) {
      this.closeTasks.add(closeTask);
      void closeTask.finally(() => this.closeTasks.delete(closeTask));
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.calls.abortAll();
    this.deps.roundRepository?.interruptRunning();
    // Reply-call states stay as they are: the next start interrupts them (spec 2026-10-18 8-6).
    await Promise.allSettled([...this.queue.allPending(), ...this.userWhisperReplies.pending()]);
    await Promise.allSettled([...this.closeTasks]);
    await this.deps.cliSessionCoordinator?.shutdown();
  }
}

