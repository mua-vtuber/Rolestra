import { ipcMain } from 'electron';
import type { ChannelService } from '../channels/channel-service';
import type { ChatRoomService } from '../channels/chat-room-service';
import type { ChatVoteService } from '../meetings/chat-vote-service';
import { requireChatChannel, requireChatVoteChannel } from './chat-channel-boundary';
import type { IpcMeta, IpcChannel, IpcChannelMap } from '../../shared/ipc-types';
import { CURRENT_SCHEMA_VERSION } from '../../shared/ipc-types';
import { validateCriticalPayload, v3ChannelSchemas } from '../../shared/ipc-schemas';
import { toTransportError } from './ipc-transport-error';
import { handlePing, handleGetInfo } from './handlers/app-handler';
import { handleArenaRootGet, handleArenaRootOpenFolder } from './handlers/arena-root-handler';
import {
  handleProviderList, handleProviderAdd, handleProviderRemove, handleProviderReplaceApiKey,
  handleProviderValidate, handleProviderListModels, handleProviderListInactiveCli,
} from './handlers/provider-handler';
import { handleProviderDetectCli } from './handlers/cli-detect-handler';
import { handleProviderAddLocal, handleProviderDetectLocal } from './handlers/local-ai-handler';
import {
  handleConfigUpdateSettings, handleConfigGetLanguage,
  handleConfigSetSecret, handleConfigDeleteSecret,
  handleConfigTakeStartupDiagnostics,
} from './handlers/config-handler';
import { handleUserGetNickname, handleUserSetNickname } from './handlers/user-profile-handler';
import { handleChannelListMembers } from './handlers/channel-handler';
import { handleChannelListSummaries, handleChannelMarkRead } from './handlers/channel-summary-handler';
import {
  handleRoomCreate, handleRoomList, handleRoomArchive,
  handleRoomDelete, handleRoomGetMembers, handleRoomInvite, handleRoomEnsureDefault,
} from './handlers/room-handler';
import {
  handleMessageAppend, handleMessageListByChannel, handleMessageSearch,
} from './handlers/message-handler';
import { handleChatPassTurn } from './handlers/chat-pass-handler';
import {
  handleChatAdvanceRound,
  handleRoomAutoRunPause,
  handleRoomAutoRunStart,
  handleRoomGetAutoRun,
  handleRoomPostNarration,
  handleRoomSetUserSeat,
  handleRoomUpdateOptions,
} from './handlers/room-control-handler';
import { handleChatSendWhisper } from './handlers/chat-user-whisper-handler';
import { handleChatListActiveRounds } from './handlers/chat-round-handler';
import {
  handleVoteList, handleVoteGet, handleVoteOpen, handleVoteRestart, handleVoteSubmitBallot,
  handleVoteSkipBallot, handleVoteSendResult, handleVoteListProposals, handleVoteDismissProposal,
} from './handlers/vote-handler';
import {
  handleMemberList, handleMemberGetProfile, handleMemberUpdateProfile,
  handleMemberRename,
  handleMemberReconnect, handleMemberListAvatars,
  handleMemberPickAvatarFile, handleMemberUploadAvatar,
} from './handlers/member-handler';
import {
  handleNotificationGetPrefs, handleNotificationUpdatePrefs,
  handleNotificationTest, handleNotificationSetLocale,
} from './handlers/notification-handler';

/** Envelope shape sent by preload's typedInvoke. */
interface IpcEnvelope<C extends IpcChannel> {
  data: IpcChannelMap[C]['request'];
  meta: IpcMeta;
}

/** Whether handlers have already been registered. */
let registered = false;

/**
 * Validate IpcMeta at runtime.
 * Runs in all environments (dev + production) for security hardening.
 * Uses dynamic import so zod is tree-shaken if unused elsewhere.
 */
async function validateMeta(meta: unknown): Promise<IpcMeta> {
  const { z } = await import('zod');
  const metaSchema = z.object({
    requestId: z.string().uuid(),
    conversationId: z.string().optional(),
    sequence: z.number().int().nonnegative().optional(),
    schemaVersion: z.number().int().positive(),
    timestamp: z.number().positive(),
  });
  return metaSchema.parse(meta) as IpcMeta;
}

/**
 * Warn if the incoming schemaVersion differs from the current one.
 * This helps catch version mismatches during development.
 */
function checkSchemaVersion(meta: IpcMeta, channel: string): void {
  if (meta.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    console.warn(
      `[IPC] Schema version mismatch on "${channel}": ` +
        `expected ${CURRENT_SCHEMA_VERSION}, got ${meta.schemaVersion}`,
    );
  }
}

/** All registered channel names, used for unregisterIpcHandlers(). */
const registeredChannels: string[] = [];

/**
 * Reset the channel registry to empty without re-allocating the array.
 * Single-source helper so both `registerIpcHandlers` (defensive
 * pre-fill clear) and `unregisterIpcHandlers` (post-removal flush)
 * speak through the same surface — mutating `length = 0` directly in
 * two places drifts more easily than calling a named helper.
 */
function clearChannelRegistry(): void {
  registeredChannels.length = 0;
}

/** Validate metadata and every registered payload before dispatch. */
function handle<C extends IpcChannel>(
  channel: C,
  handler: (data: IpcChannelMap[C]['request']) => unknown,
): void {
  registeredChannels.push(channel);

  ipcMain.handle(channel, async (_event, envelope: IpcEnvelope<C>) => {
    await validateMeta(envelope.meta);
    checkSchemaVersion(envelope.meta, channel);

    // Critical channels: always validate payload (dev + production)
    validateCriticalPayload(channel, envelope.data);

    // Live IPC payloads cross a process boundary; validate in every build.
    if (channel in v3ChannelSchemas) {
      const schema = v3ChannelSchemas[channel as keyof typeof v3ChannelSchemas];
      schema.parse(envelope.data);
    }

    try {
      return await handler(envelope.data);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[IPC] Error in "${channel}":`, message);
      // Electron passes only the message; it carries the code and any known cause.
      throw toTransportError(err);
    }
  });
}

/** Finds the room a vote request names, for the room boundary (spec 2026-10-21 unified-vote §9). */
export type VoteRoomLookup = Pick<ChatVoteService, 'channelOfQuestion' | 'channelOfProposal'>;

/** Register only chat and ordinary settings IPC. */
export function registerIpcHandlers(
  channels: Pick<ChannelService, 'get'>,
  votes: VoteRoomLookup,
  rooms?: Pick<ChatRoomService, 'get'>,
): void {
  if (registered) {
    console.warn('[IPC] Handlers already registered, skipping duplicate call.');
    return;
  }
  registered = true;
  clearChannelRegistry();

  handle('app:ping', () => handlePing());
  handle('app:get-info', () => handleGetInfo());
  handle('arena-root:get', () => handleArenaRootGet());
  handle('arena-root:open-folder', () => handleArenaRootOpenFolder());

  handle('provider:list', () => handleProviderList());
  handle('provider:add', (data) => handleProviderAdd(data));
  handle('provider:remove', (data) => handleProviderRemove(data));
  handle('provider:replace-api-key', (data) => handleProviderReplaceApiKey(data));
  handle('provider:validate', (data) => handleProviderValidate(data));
  handle('provider:detect-cli', () => handleProviderDetectCli());
  handle('provider:detect-local', () => handleProviderDetectLocal());
  handle('provider:add-local', (data) => handleProviderAddLocal(data));
  handle('provider:list-inactive-cli', () => handleProviderListInactiveCli());
  handle('provider:list-models', (data) => handleProviderListModels(data));

  handle('config:get-language', () => handleConfigGetLanguage());
  handle('config:update-settings', (data) => handleConfigUpdateSettings(data));
  handle('config:set-secret', (data) => handleConfigSetSecret(data));
  handle('config:delete-secret', (data) => handleConfigDeleteSecret(data));
  handle('config:take-startup-diagnostics', () => handleConfigTakeStartupDiagnostics());
  handle('user:get-nickname', () => handleUserGetNickname());
  handle('user:set-nickname', (data) => handleUserSetNickname(data));

  handle('channel:list-members', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleChannelListMembers(data);
  });
  handle('channel:list-summaries', () => handleChannelListSummaries());
  handle('channel:mark-read', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleChannelMarkRead(data);
  });
  handle('room:create', (data) => handleRoomCreate(data));
  handle('room:list', () => handleRoomList());
  handle('room:update-options', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleRoomUpdateOptions(data);
  });
  handle('room:set-user-seat', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleRoomSetUserSeat(data);
  });
  handle('room:post-narration', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleRoomPostNarration(data);
  });
  handle('room:auto-run-start', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleRoomAutoRunStart(data);
  });
  handle('room:auto-run-pause', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleRoomAutoRunPause(data);
  });
  handle('room:get-auto-run', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleRoomGetAutoRun(data);
  });
  handle('room:archive', (data) => handleRoomArchive(data));
  handle('room:delete', (data) => handleRoomDelete(data));
  handle('room:get-members', (data) => handleRoomGetMembers(data));
  handle('room:invite', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleRoomInvite(data);
  });
  handle('room:ensure-default', (data) => handleRoomEnsureDefault(data));

  handle('message:append', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    if ((data as { meetingId?: unknown }).meetingId != null) {
      throw new Error('Meeting messages are archived');
    }
    return handleMessageAppend(data);
  });
  handle('message:list-by-channel', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleMessageListByChannel(data);
  });
  handle('message:search', (data) => {
    const scope = data.scope as { kind: string; channelId?: string };
    if (scope.kind === 'chats') return handleMessageSearch(data);
    if (scope.kind !== 'channel' || scope.channelId === undefined) {
      throw new Error('Project search is archived');
    }
    requireChatChannel(channels, scope.channelId, rooms);
    return handleMessageSearch(data);
  });
  handle('chat:pass-turn', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleChatPassTurn(data);
  });
  handle('chat:send-whisper', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleChatSendWhisper(data);
  });
  handle('chat:advance-round', (data) => {
    requireChatChannel(channels, data.channelId, rooms);
    return handleChatAdvanceRound(data);
  });
  handle('chat:list-active-rounds', () => handleChatListActiveRounds());

  // A vote is named by its question id and a proposal by its own id; both
  // resolve to their room here, so a request can only reach that room.
  const questionRoom = (questionId: string): string => {
    const channelId = votes.channelOfQuestion(questionId);
    if (channelId === null) throw new Error(`Chat vote not found: ${questionId}`);
    return channelId;
  };
  handle('vote:list', (data) => {
    requireChatVoteChannel(channels, data.channelId, rooms, false);
    return handleVoteList(data);
  });
  handle('vote:get', (data) => {
    requireChatVoteChannel(channels, questionRoom(data.questionId), rooms, false);
    return handleVoteGet(data);
  });
  handle('vote:open', (data) => {
    requireChatVoteChannel(channels, data.channelId, rooms, true);
    return handleVoteOpen(data);
  });
  handle('vote:restart', (data) => {
    requireChatVoteChannel(channels, questionRoom(data.questionId), rooms, true);
    return handleVoteRestart(data);
  });
  handle('vote:submitBallot', (data) => {
    requireChatVoteChannel(channels, questionRoom(data.questionId), rooms, true);
    return handleVoteSubmitBallot(data);
  });
  handle('vote:skipBallot', (data) => {
    requireChatVoteChannel(channels, questionRoom(data.questionId), rooms, true);
    return handleVoteSkipBallot(data);
  });
  handle('vote:sendResult', (data) => {
    requireChatVoteChannel(channels, questionRoom(data.questionId), rooms, true);
    return handleVoteSendResult(data);
  });
  handle('vote:listProposals', (data) => {
    requireChatVoteChannel(channels, data.channelId, rooms, false);
    return handleVoteListProposals(data);
  });
  handle('vote:dismissProposal', (data) => {
    const channelId = votes.channelOfProposal(data.proposalId);
    if (channelId === null) throw new Error(`Vote proposal not found: ${data.proposalId}`);
    requireChatVoteChannel(channels, channelId, rooms, true);
    return handleVoteDismissProposal(data);
  });

  handle('member:list', () => handleMemberList());
  handle('member:get-profile', (data) => handleMemberGetProfile(data));
  handle('member:update-profile', (data) => handleMemberUpdateProfile(data));
  handle('member:rename', (data) => handleMemberRename(data));
  handle('member:reconnect', (data) => handleMemberReconnect(data));
  handle('member:list-avatars', () => handleMemberListAvatars());
  handle('member:pick-avatar-file', () => handleMemberPickAvatarFile());
  handle('member:upload-avatar', (data) => handleMemberUploadAvatar(data));

  handle('notification:get-prefs', () => handleNotificationGetPrefs());
  handle('notification:update-prefs', (data) => handleNotificationUpdatePrefs(data));
  handle('notification:test', (data) => handleNotificationTest(data));
  handle('notification:set-locale', (data) => handleNotificationSetLocale(data));
}

/**
 * Remove all registered IPC handlers.
 * Useful for testing to reset state between test runs.
 */
export function unregisterIpcHandlers(): void {
  if (!registered) return;
  for (const channel of registeredChannels) {
    ipcMain.removeHandler(channel);
  }
  clearChannelRegistry();
  registered = false;
}
