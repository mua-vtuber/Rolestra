/** Typed IPC contract for the live chat runtime. */
import type { SetupIpcChannelMap } from './ipc-setup-channels';
import type { ChatIpcChannelMap } from './ipc-chat-channels';

export type {
  ChatSettingsPatch, DetectedCli, NotificationPrefsPatch, SetupIpcChannelMap,
} from './ipc-setup-channels';
export type { ChatIpcChannelMap, MessageAppendInput, MessageSearchInput } from './ipc-chat-channels';

export interface IpcMeta {
  requestId: string;
  conversationId?: string;
  sequence?: number;
  schemaVersion: number;
  timestamp: number;
}

/** Every live channel: the setup channels and the chat channels. */
export type IpcChannelMap = SetupIpcChannelMap & ChatIpcChannelMap;

export const LIVE_IPC_CHANNELS = [
  "app:ping",
  "app:get-info",
  "arena-root:get",
  "arena-root:open-folder",
  "provider:list",
  "provider:add",
  "provider:remove",
  "provider:replace-api-key",
  "provider:validate",
  "provider:detect-cli",
  "provider:detect-local",
  "provider:add-local",
  "provider:list-inactive-cli",
  "provider:list-models",
  "config:get-language",
  "config:update-settings",
  "config:set-secret",
  "config:delete-secret",
  "config:take-startup-diagnostics",
  "user:get-nickname",
  "user:set-nickname",
  "channel:list-members",
  "channel:list-summaries",
  "channel:mark-read",
  "room:create",
  "room:list",
  "room:update-options",
  "room:set-user-seat",
  "room:post-narration",
  "room:auto-run-start",
  "room:auto-run-pause",
  "room:get-auto-run",
  "room:archive",
  "room:delete",
  "room:get-members",
  "room:invite",
  "room:ensure-default",
  "message:append",
  "message:list-by-channel",
  "message:search",
  "chat:pass-turn",
  "chat:send-whisper",
  "chat:advance-round",
  "chat:list-active-rounds",
  "vote:list",
  "vote:get",
  "vote:open",
  "vote:restart",
  "vote:submitBallot",
  "vote:skipBallot",
  "vote:sendResult",
  "vote:listProposals",
  "vote:dismissProposal",
  "member:list",
  "member:get-profile",
  "member:update-profile",
  "member:rename",
  "member:reconnect",
  "member:list-avatars",
  "member:pick-avatar-file",
  "member:upload-avatar",
  "notification:get-prefs",
  "notification:update-prefs",
  "notification:test",
  "notification:set-locale"
] as const satisfies readonly (keyof IpcChannelMap)[];
export type IpcChannel = (typeof LIVE_IPC_CHANNELS)[number];
export type IpcRequest<C extends IpcChannel> = IpcChannelMap[C]['request'];
export type IpcResponse<C extends IpcChannel> = IpcChannelMap[C]['response'];
export const CURRENT_SCHEMA_VERSION = 1;
