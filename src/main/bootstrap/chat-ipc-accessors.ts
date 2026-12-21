import { setChannelMemberServiceAccessor } from '../ipc/handlers/channel-handler';
import { setArenaRootServiceAccessor } from '../ipc/handlers/arena-root-handler';
import { setChannelSummaryRepositoryAccessor } from '../ipc/handlers/channel-summary-handler';
import { setLoggerAccessor } from '../log/logger-accessor';
import {
  setAvatarStoreAccessor,
  setMemberProfileServiceAccessor,
} from '../ipc/handlers/member-handler';
import {
  setMessageServiceAccessor,
  setRoundTriggerRegistryAccessor,
  setScreenViewerResolverAccessor,
} from '../ipc/handlers/message-handler';
import {
  setAutoRunDepsAccessor,
  setChatAdvanceRoundServiceAccessor,
  setNarrationServiceAccessor,
  setRoomOptionsServiceAccessor,
  setRoomViewDepsAccessor,
  setSeatChangeServiceAccessor,
} from '../ipc/handlers/room-control-handler';
import { setChatPassServiceAccessor } from '../ipc/handlers/chat-pass-handler';
import { setChatRoundStateAccessor } from '../ipc/handlers/chat-round-handler';
import { setUserWhisperServiceAccessor } from '../ipc/handlers/chat-user-whisper-handler';
import { ChatPassService } from '../channels/chat-pass-service';
import { UserWhisperService } from '../channels/user-whisper-service';
import { providerRegistry } from '../providers/registry';
import type { AutoRoundRunner } from '../channels/auto-round-runner';
import type { ChatAdvanceRoundService } from '../channels/chat-advance-round-service';
import type { NarrationService } from '../channels/narration-service';
import type { RoomAutoResponder } from '../channels/room-auto-responder';
import type { RoomContextQueries } from '../channels/room-context-queries';
import type { RoundTriggerRegistry } from '../channels/round-trigger';
import type { SeatChangeService } from '../channels/seat-change-service';
import {
  setChatRoomInviteServiceAccessor,
  setChatRoomServiceAccessor,
  setDefaultRoomServiceAccessor,
  setRoomArchiveRoundTriggerAccessor,
} from '../ipc/handlers/room-handler';
import { setNotificationServiceAccessor } from '../ipc/handlers/notification-handler';
import { setProviderRestoreReportAccessor } from '../ipc/handlers/provider-handler';
import { setChatVoteServiceAccessor } from '../ipc/handlers/vote-handler';
import { setUserNicknameServiceAccessor } from '../ipc/handlers/user-profile-handler';
import { setStreamBridgeInstance } from '../streams/stream-bridge-accessor';
import type { StreamBridge } from '../streams/stream-bridge';
import type { createLogger } from '../log/structured-logger';
import type { ChatServices } from './chat-services';

export interface ChatAccessorsRuntime {
  responder: Pick<RoomAutoResponder, 'hasActiveRound' | 'activeRoundChannelIds' | 'replyToUserWhisper'>;
  roundTrigger: RoundTriggerRegistry;
  autoRoundRunner: AutoRoundRunner;
  advanceRoundService: ChatAdvanceRoundService;
  seatChangeService: SeatChangeService;
  narrationService: NarrationService;
  roomContextQueries: RoomContextQueries;
}

export function wireChatAccessors(
  services: ChatServices,
  logger: ReturnType<typeof createLogger>,
  streamBridge: StreamBridge,
  runtime: ChatAccessorsRuntime,
): void {
  const {
    responder, roundTrigger, autoRoundRunner, advanceRoundService,
    seatChangeService, narrationService, roomContextQueries,
  } = runtime;
  const userWhisperService = new UserWhisperService({
    channels: services.channelService, rooms: services.chatRoomService,
    providerLookup: providerRegistry, messages: services.messageService,
    replies: services.chatUserWhisperReplyRepository, responder,
    guards: services.roomInputGuards,
  });
  const chatPassService = new ChatPassService({
    channels: services.channelService, rooms: services.chatRoomService,
    messages: services.messageService, rounds: responder,
    guards: services.roomInputGuards,
  });
  setLoggerAccessor(() => logger);
  setArenaRootServiceAccessor(() => services.arenaRoot);
  setChannelSummaryRepositoryAccessor(() => services.channelSummaryRepository);
  setChannelMemberServiceAccessor(() => services.memberProfileService);
  setMessageServiceAccessor(() => services.messageService);
  setScreenViewerResolverAccessor(() => services.screenViewerResolver);
  setRoundTriggerRegistryAccessor(() => roundTrigger);
  setRoomArchiveRoundTriggerAccessor(() => roundTrigger);
  setChatAdvanceRoundServiceAccessor(() => advanceRoundService);
  setSeatChangeServiceAccessor(() => seatChangeService);
  setNarrationServiceAccessor(() => narrationService);
  setAutoRunDepsAccessor(() => ({
    runner: autoRoundRunner,
    rooms: services.chatRoomService,
    context: roomContextQueries,
  }));
  setRoomOptionsServiceAccessor(() => services.roomOptionsService);
  setRoomViewDepsAccessor(() => ({
    seats: services.roomSeatService,
    options: services.roomOptionsService,
    roundTrigger,
  }));
  setChatPassServiceAccessor(() => chatPassService);
  setUserWhisperServiceAccessor(() => userWhisperService);
  setChatRoundStateAccessor(() => responder);
  setChatRoomServiceAccessor(() => services.chatRoomService);
  setChatRoomInviteServiceAccessor(() => services.chatRoomInviteService);
  setDefaultRoomServiceAccessor(() => services.defaultRoomService);
  setProviderRestoreReportAccessor(() => services.restoreReport);
  setChatVoteServiceAccessor(() => services.chatVoteService);
  setUserNicknameServiceAccessor(() => services.userNicknameService);
  setMemberProfileServiceAccessor(() => services.memberProfileService);
  setAvatarStoreAccessor(() => services.avatarStore);
  setNotificationServiceAccessor(() => services.notificationService);
  setStreamBridgeInstance(streamBridge);
}
