/**
 * Late-bound bootstrap glue for room control dependencies (plan D-6, Task 2 / 9 / 16).
 *
 * Services created in `createChatServices` run before `wireChatMessageFlows`
 * constructs `RoomAutoResponder`, `RoundTriggerRegistry` and `AutoRoundRunner`.
 * Calling any guard before binding throws a named error rather than silently
 * allowing the action.
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { AutoRoundRunner } from '../channels/auto-round-runner';
import { createAutoRunStopNotice } from '../channels/auto-run-stop-notice';
import { ChatAdvanceRoundService } from '../channels/chat-advance-round-service';
import type { ChatWhisperRoundRepository } from '../channels/chat-whisper-round-repository';
import { NarrationService } from '../channels/narration-service';
import { ROUND_FINISHED_EVENT, type RoomAutoResponder, type RoundFinishedEvent } from '../channels/room-auto-responder';
import { RoomContextQueries } from '../channels/room-context-queries';
import type { RoomInputGuards } from '../channels/room-input-guards';
import { OPTIONS_CHANGED_EVENT, type RoomOptionsChangedEvent } from '../channels/room-options-service';
import { GAME_OWNER_CHANGED_EVENT, RoundTriggerRegistry } from '../channels/round-trigger';
import { SeatChangeService } from '../channels/seat-change-service';
import { VOTE_OPENED_EVENT } from '../meetings/chat-vote-service';
import type { ChatServices } from './chat-services';

export interface LateBoundRoomInputGuards extends RoomInputGuards {
  bindGameOwner(assertNoGameOwner: (channelId: string) => void): void;
}

export function createLateBoundRoomInputGuards(
  seatGuards: Pick<RoomInputGuards, 'assertUserCanSpeak' | 'assertUserCanVote'>,
): LateBoundRoomInputGuards {
  let gameOwnerCheck: ((channelId: string) => void) | null = null;
  return {
    bindGameOwner(assertNoGameOwner: (channelId: string) => void): void {
      if (gameOwnerCheck !== null) {
        throw new Error('RoomInputGuards already bound: assertNoGameOwner');
      }
      gameOwnerCheck = assertNoGameOwner;
    },
    assertNoGameOwner(channelId: string): void {
      if (gameOwnerCheck === null) {
        throw new Error('RoomInputGuards not bound: assertNoGameOwner');
      }
      gameOwnerCheck(channelId);
    },
    assertUserCanSpeak(channelId: string): void {
      seatGuards.assertUserCanSpeak(channelId);
    },
    assertUserCanVote(channelId: string): void {
      seatGuards.assertUserCanVote(channelId);
    },
  };
}

export interface LateBoundVoteResultRoundStarter {
  bind(startRound: (channelId: string, messageId: string) => void): void;
  startVoteResultRound(channelId: string, messageId: string): void;
}

export function createLateBoundVoteResultRoundStarter(): LateBoundVoteResultRoundStarter {
  let starter: ((channelId: string, messageId: string) => void) | null = null;
  return {
    bind(startRound: (channelId: string, messageId: string) => void): void {
      if (starter !== null) {
        throw new Error('VoteResultRoundStarter already bound');
      }
      starter = startRound;
    },
    startVoteResultRound(channelId: string, messageId: string): void {
      if (starter === null) {
        throw new Error('VoteResultRoundStarter not bound');
      }
      starter(channelId, messageId);
    },
  };
}

export interface RoomControlRuntime {
  roundTrigger: RoundTriggerRegistry;
  autoRoundRunner: AutoRoundRunner;
  advanceRoundService: ChatAdvanceRoundService;
  seatChangeService: SeatChangeService;
  narrationService: NarrationService;
  roomContextQueries: RoomContextQueries;
}

/**
 * Constructs `RoundTriggerRegistry`, `AutoRoundRunner`, `RoomContextQueries` and
 * `ChatAdvanceRoundService`, and binds the late-bound `activityProbe` and
 * `roomInputGuards` before IPC handlers register.
 */
export function wireRoomControlRuntime(
  db: Database.Database,
  services: ChatServices,
  responder: RoomAutoResponder,
  claims: Pick<ChatWhisperRoundRepository, 'claim'>,
): RoomControlRuntime {
  const roomContextQueries = new RoomContextQueries(db);
  let autoRoundRunnerRef: AutoRoundRunner | null = null;

  if (services.activityProbe && services.chatVoteRepository) {
    services.activityProbe.bind({
      rounds: {
        isRoundActive: (channelId) => responder.isRoundActive(channelId),
        hasUserWhisperReplyRunning: (channelId) => responder.hasUserWhisperReplyRunning(channelId),
      },
      autoRun: {
        autoRunState: (channelId) => autoRoundRunnerRef?.state(channelId).kind ?? 'idle',
      },
      votes: {
        hasRunningVote: (channelId) => services.chatVoteRepository.hasRunningVote(channelId),
        hasPendingUserBallot: (channelId) => services.chatVoteRepository.hasPendingUserBallot(channelId),
      },
    });
  }

  const roundTrigger = new RoundTriggerRegistry({
    seats: services.roomSeatService,
    messages: services.messageService,
    channels: services.channelService,
    rooms: services.chatRoomService,
    claims,
    enqueuer: responder,
    probe: services.activityProbe,
    now: () => Date.now(),
  });

  services.roomInputGuards?.bindGameOwner((channelId) => roundTrigger.assertNoGameOwner(channelId));
  services.voteResultRoundStarter?.bind((channelId, messageId) => {
    roundTrigger.startRound(channelId, { kind: 'vote_result', messageId });
  });

  const stopNotice = createAutoRunStopNotice({
    messages: services.messageService,
    isChannelClosed: (channelId) => {
      const room = services.chatRoomService.get(channelId);
      return !room || room.archivedAt !== null || room.readOnly;
    },
  });
  const autoRoundRunner = new AutoRoundRunner({
    rooms: services.chatRoomService,
    options: services.roomOptionsService,
    trigger: roundTrigger,
    control: responder,
    probe: services.activityProbe,
    context: roomContextQueries,
    roundMemberCount: (channelId) => services.chatRoomService.listMembers(channelId).length,
    stopNotice,
    newRunId: () => randomUUID(),
  });
  autoRoundRunnerRef = autoRoundRunner;

  services.chatRoomService.on('closed', ({ channelId }: { channelId: string }) => {
    autoRoundRunner.onRoomClosed(channelId);
  });
  responder.on(ROUND_FINISHED_EVENT, (event: RoundFinishedEvent) => {
    autoRoundRunner.onRoundFinished(event);
  });
  roundTrigger.on(GAME_OWNER_CHANGED_EVENT, ({ channelId, gameOwner }) => {
    autoRoundRunner.onGameOwnerChanged(channelId, gameOwner);
  });
  services.roomOptionsService?.on(OPTIONS_CHANGED_EVENT, (event: RoomOptionsChangedEvent) => {
    if (event.progressionChanged) autoRoundRunner.onOptionsChanged(event.channelId);
  });
  services.chatVoteService?.on(VOTE_OPENED_EVENT, ({ channelId }: { channelId: string }) => {
    autoRoundRunner.onVoteOpened(channelId);
  });

  const advanceRoundService = new ChatAdvanceRoundService({
    rooms: services.chatRoomService,
    seats: services.roomSeatService,
    options: services.roomOptionsService,
    trigger: roundTrigger,
    probe: services.activityProbe,
    context: roomContextQueries,
    roundMembers: (channelId) => services.chatRoomService.listMembers(channelId).length,
  });

  const seatChangeService = new SeatChangeService({
    db,
    rooms: services.chatRoomService,
    seats: services.roomSeatService,
    messages: services.messageService,
    probe: services.activityProbe,
    guards: services.roomInputGuards,
    resetAutoRun: (channelId) => autoRoundRunner.reset(channelId),
  });

  const narrationService = new NarrationService({
    rooms: services.chatRoomService,
    seats: services.roomSeatService,
    messages: services.messageService,
    trigger: roundTrigger,
  });

  return {
    roundTrigger,
    autoRoundRunner,
    advanceRoundService,
    seatChangeService,
    narrationService,
    roomContextQueries,
  };
}
