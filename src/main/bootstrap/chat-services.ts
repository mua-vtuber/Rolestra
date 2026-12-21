import type { ArenaRootService } from '../arena/arena-root-service';
import type { AbsolutePath } from '../../shared/absolute-path';
import { warmupOrThrow } from '../members/connection-check-error';
import { ChannelRepository } from '../channels/channel-repository';
import { ChannelService } from '../channels/channel-service';
import { ChannelSummaryRepository } from '../channels/channel-summary-repository';
import { ChatRoomRepository } from '../channels/chat-room-repository';
import { ChatRoomService } from '../channels/chat-room-service';
import { ChatRoomInviteService } from '../channels/chat-room-invite-service';
import { ChatUserWhisperReplyRepository } from '../channels/chat-user-whisper-reply-repository';
import { DefaultRoomService } from '../channels/default-room-service';
import { InstallMarkerRepository } from '../channels/install-marker-repository';
import { MessageRepository } from '../channels/message-repository';
import { MessageService } from '../channels/message-service';
import { createLateBoundActivityProbe, type LateBoundActivityProbe } from '../channels/room-activity-probe';
import { RoomOptionsService } from '../channels/room-options-service';
import { RoomSeatRepository } from '../channels/room-seat-repository';
import { RoomSeatService } from '../channels/room-seat-service';
import { ScreenViewerResolver } from '../channels/screen-viewer';
import { USER_SEAT_HOLDER } from '../../shared/room-seat-types';
import {
  createLateBoundRoomInputGuards,
  createLateBoundVoteResultRoundStarter,
  type LateBoundRoomInputGuards,
  type LateBoundVoteResultRoundStarter,
} from './room-control-wiring';
import { getDatabase } from '../database/connection';
import { AvatarStore } from '../members/avatar-store';
import { MemberProfileRepository } from '../members/member-profile-repository';
import { MemberProfileService } from '../members/member-profile-service';
import { MemberWarmupService } from '../members/member-warmup-service';
import { ChatVoteRepository } from '../meetings/chat-vote-repository';
import { ChatVoteService } from '../meetings/chat-vote-service';
import type { ChatVoteProposalRepository } from '../meetings/chat-vote-proposal-repository';
import { ElectronNotifierAdapter } from '../notifications/electron-notifier-adapter';
import { NotificationRepository } from '../notifications/notification-repository';
import { NotificationService } from '../notifications/notification-service';
import { providerRegistry } from '../providers/registry';
import { createProvider } from '../providers/factory';
import { resolveStoredApiKey } from '../providers/api-key-resolver';
import type { ProviderRestoreReport } from '../providers/provider-restore';
import { getConfigService } from '../config/instance';
import { readModelUserName } from '../user-profile/model-user-name';
import { UserNicknameService } from '../user-profile/user-nickname-service';

export interface ChatServices {
  arenaRoot: ArenaRootService;
  /** Persona files for chat/vote CLI calls (`files/chat-cli-instructions.ts`). */
  chatCliInstructionsDir: AbsolutePath;
  channelService: ChannelService;
  /** Chat list rows and read markers (spec 2026-10-01 R4). */
  channelSummaryRepository: ChannelSummaryRepository;
  chatRoomService: ChatRoomService;
  /** Invites registered AIs into an open room (spec 2026-10-20 7-8). */
  chatRoomInviteService: ChatRoomInviteService;
  /** Default chat room, made when the chat view first opens (spec 2026-10-20 4-2); never called at boot. */
  defaultRoomService: DefaultRoomService;
  /** This boot's provider restore result; settings list its failures (spec 2026-10-20 4-3). */
  restoreReport: ProviderRestoreReport;
  messageService: MessageService;
  /**
   * Reply-call state of user whispers (spec 2026-10-18 8-6). Built on the
   * same `Database` as the message repository: `appendUserWhisper` writes
   * the whisper and its `running` row in one transaction of that connection.
   */
  chatUserWhisperReplyRepository: ChatUserWhisperReplyRepository;
  chatVoteService: ChatVoteService;
  /** AI vote proposals; the proposal flow stores them (spec 2026-10-21 unified-vote §6). */
  chatVoteProposalRepository: ChatVoteProposalRepository;
  /** Vote activity queries for `RoomActivityProbe` (spec 2026-12-10 §2-2). */
  chatVoteRepository: ChatVoteRepository;
  /** Single entry point for room seats (spec 2026-12-10 §2-2). */
  roomSeatService: RoomSeatService;
  /** Room-level visibility and progression options (spec 2026-12-10 §2-2). */
  roomOptionsService: RoomOptionsService;
  /** Per-room screen viewer picker (`observer` vs `user-player`, spec 2026-12-10 §3-2). */
  screenViewerResolver: ScreenViewerResolver;
  /** Late-bound per-room activity probe wired before IPC handlers register. */
  activityProbe: LateBoundActivityProbe;
  /** Late-bound input guards (`assertNoGameOwner` bound when `RoundTriggerRegistry` is built). */
  roomInputGuards: LateBoundRoomInputGuards;
  /** Late-bound round starter for spectator system `vote_result` rows (spec 2026-12-10 §5-1). */
  voteResultRoundStarter: LateBoundVoteResultRoundStarter;
  memberProfileService: MemberProfileService;
  /** The user's nickname: its only writer (spec 2026-10-22 user-nickname §5). */
  userNicknameService: UserNicknameService;
  /** The user's current model name, read fresh on every call (spec 4-2). */
  readModelUserName: () => string;
  avatarStore: AvatarStore;
  notificationService: NotificationService;
}

/** Active Main composition. */
export function createChatServices(
  arenaRoot: ArenaRootService,
  chatCliInstructionsDir: AbsolutePath,
  restoreReport: ProviderRestoreReport,
): ChatServices {
  const db = getDatabase();
  const config = getConfigService();
  const readUserName = (): string => readModelUserName(config);
  const messageRepository = new MessageRepository(db);
  const channelRepository = new ChannelRepository(db);
  const channelService = new ChannelService(channelRepository);

  const memberProfileService = new MemberProfileService(
    new MemberProfileRepository(db),
    {
      get: (providerId) => {
        const provider = providerRegistry.get(providerId);
        return provider
          ? { id: provider.id, displayName: provider.displayName }
          : null;
      },
      // A failed check rejects with its cause (QA Medium-1), so the member
      // status turns offline-connection and keeps why.
      warmup: (providerId) => warmupOrThrow(providerRegistry.getOrThrow(providerId)),
      getRoles: (providerId) => providerRegistry.get(providerId)?.toInfo().roles ?? null,
      getSkillOverrides: (providerId) =>
        providerRegistry.get(providerId)?.toInfo().skill_overrides ?? null,
    },
  );
  const chatRoomRepository = new ChatRoomRepository(db, channelRepository);
  const roomSeatService = new RoomSeatService({
    repo: new RoomSeatRepository(db),
    now: () => Date.now(),
  });
  const activityProbe = createLateBoundActivityProbe();
  const roomInputGuards = createLateBoundRoomInputGuards({
    assertUserCanSpeak: (channelId) => roomSeatService.assertUserCanSpeak(channelId),
    assertUserCanVote: (channelId) => roomSeatService.assertUserCanVote(channelId),
  });
  const roomOptionsService = new RoomOptionsService({
    repo: chatRoomRepository,
    probe: activityProbe,
    guards: roomInputGuards,
  });
  const chatRoomService = new ChatRoomService(
    chatRoomRepository,
    channelRepository,
    providerRegistry,
    memberProfileService,
    roomSeatService,
  );
  const screenViewerResolver = new ScreenViewerResolver({
    options: roomOptionsService,
    rooms: chatRoomService,
  });
  const messageService = new MessageService(messageRepository, {
    assertAppendAllowed: (channelId) => chatRoomService.assertAppendAllowed(channelId),
  });
  const chatRoomInviteService = new ChatRoomInviteService(
    chatRoomRepository, providerRegistry, memberProfileService, messageService, readUserName, roomInputGuards,
  );
  const defaultRoomService = new DefaultRoomService(
    new InstallMarkerRepository(db), chatRoomService, providerRegistry, restoreReport,
  );
  void new MemberWarmupService(memberProfileService)
    .warmAll(providerRegistry.listAll().map((provider) => provider.id))
    .catch((err: unknown) => {
      console.warn(
        '[member-warmup] boot batch threw',
        err instanceof Error ? err.message : String(err),
      );
    });

  const notificationService = new NotificationService(
    new NotificationRepository(db),
    new ElectronNotifierAdapter(),
  );
  notificationService.seedDefaultPrefsIfEmpty();
  // Votes live only in a chat room (a project-less 'user' channel with a room
  // row); writes also need the room to be open (spec 2026-10-20 6-1).
  const assertChatVoteChannel = (channelId: string, write: boolean): void => {
    const channel = channelService.get(channelId);
    const room = chatRoomService.get(channelId);
    if (!channel || channel.kind !== 'user' || channel.projectId !== null || !room) {
      throw new Error(`Chat vote channel not found: ${channelId}`);
    }
    if (write && (channel.readOnly || room.archivedAt != null)) {
      throw new Error(`Chat room archived: ${channelId}`);
    }
  };
  const voteResultRoundStarter = createLateBoundVoteResultRoundStarter();
  const chatVoteRepository = new ChatVoteRepository(db);
  const chatVoteService = new ChatVoteService(
    chatVoteRepository, chatRoomService, messageService, readUserName,
    providerRegistry,
    // F3 (QA defect 1): no `persona` passed — this clone is only ever used
    // for a single vote-turn streamCompletion call, whose actual persona
    // text is the `persona` PARAMETER the caller passes to streamCompletion
    // (see chat-vote-service.ts's `part.persona`, the room member's
    // snapshot persona) — no provider implementation reads its own
    // `this.persona` inside streamCompletion.
    (provider) => createProvider({
      id: provider.id, displayName: provider.displayName,
      config: provider.config, roles: provider.roles,
      skill_overrides: provider.skill_overrides,
      isDepartmentHead: provider.isDepartmentHead,
      resolveApiKey: resolveStoredApiKey,
    }),
    () => arenaRoot.consensusPath(),
    chatCliInstructionsDir,
    undefined,
    {
      append: (input) => messageService.append(input),
      assertWritable: (channelId) => assertChatVoteChannel(channelId, true),
      startVoteResultRound: (channelId, messageId) =>
        voteResultRoundStarter.startVoteResultRound(channelId, messageId),
    },
    roomInputGuards,
    (channelId) => roomSeatService.getEffectiveSeat(channelId, USER_SEAT_HOLDER),
  );
  chatRoomService.on('closed', ({ channelId }: { channelId: string }) => chatVoteService.interruptChannel(channelId));

  return {
    arenaRoot,
    chatCliInstructionsDir,
    channelService,
    channelSummaryRepository: new ChannelSummaryRepository(db, screenViewerResolver),
    chatRoomService,
    chatRoomInviteService,
    defaultRoomService,
    restoreReport,
    messageService,
    chatUserWhisperReplyRepository: new ChatUserWhisperReplyRepository(db),
    chatVoteService,
    chatVoteProposalRepository: chatVoteRepository.proposals,
    chatVoteRepository,
    roomSeatService,
    roomOptionsService,
    screenViewerResolver,
    activityProbe,
    roomInputGuards,
    voteResultRoundStarter,
    memberProfileService,
    userNicknameService: new UserNicknameService({
      config, providers: providerRegistry, rooms: chatRoomRepository,
    }),
    readModelUserName: readUserName,
    avatarStore: new AvatarStore(arenaRoot),
    notificationService,
  };
}
