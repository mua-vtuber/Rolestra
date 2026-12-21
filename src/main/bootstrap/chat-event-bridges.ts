import { BrowserWindow } from 'electron';
import { isChatPassMessage, isChatVoteResultMessage } from '../../shared/message-types';
import { CHAT_ACTIVITY_EVENT, CHAT_ROUND_EVENT, RoomAutoResponder } from '../channels/room-auto-responder';
import { ChatSessionCoordinator } from '../channels/chat-session-coordinator';
import { ChatSessionRepository } from '../channels/chat-session-repository';
import { ChatWhisperRoundRepository } from '../channels/chat-whisper-round-repository';
import { getDatabase } from '../database/connection';
import { ChatVoteProposalFlow } from '../channels/chat-vote-proposal-flow';
import { reportInterruptedUserWhisperReplies } from '../channels/user-whisper-recovery';
import { tryGetLogger } from '../log/logger-accessor';
import { providerRegistry } from '../providers/registry';
import { StreamBridge } from '../streams/stream-bridge';
import type { ChatServices } from './chat-services';

/** Subscribe only free chat channels. Archived project messages cannot start work. */
export function wireChatMessageFlows(services: ChatServices): RoomAutoResponder {
  const chatRoomService = services.chatRoomService;
  const roundRepository = new ChatWhisperRoundRepository(getDatabase());
  roundRepository.interruptRunning();
  // No reply call outlives the app: cut-off replies get their notice now (spec 2026-10-18 8-6).
  reportInterruptedUserWhisperReplies({
    replies: services.chatUserWhisperReplyRepository, messages: services.messageService,
  });
  const responder = new RoomAutoResponder({
    channelService: services.channelService,
    messageService: services.messageService,
    providerLookup: providerRegistry,
    // Chat CLIs run in the fixed `<ArenaRoot>/consensus` folder, never in the
    // ArenaRoot itself (db/, logs/ and avatars/ stay out of their cwd).
    consensusPath: () => services.arenaRoot.consensusPath(),
    roomService: chatRoomService,
    roundRepository,
    userWhisperReplies: services.chatUserWhisperReplyRepository,
    readUserName: services.readModelUserName,
    cliSessionCoordinator: chatRoomService
      ? new ChatSessionCoordinator(new ChatSessionRepository(getDatabase()), services.chatCliInstructionsDir)
      : undefined,
  });
  chatRoomService?.on('closed', ({ channelId }: { channelId: string }) => responder.closeRoom(channelId));
  const proposalFlow = new ChatVoteProposalFlow({
    channelService: services.channelService,
    roomService: chatRoomService,
    proposals: services.chatVoteProposalRepository,
    messageService: services.messageService,
  });

  // D2 (2026-09-28) — listener isolation: `MessageService` is a plain
  // node:events EventEmitter, so `emit()` calls every 'message' listener
  // in registration order and a *synchronous* throw from one listener
  // stops the rest from running (Node's EventEmitter does not isolate
  // listeners from each other; `MessageService.append()`'s own
  // try/catch around `this.emit(...)` only protects append()'s return
  // contract, not sibling listeners). This app registers this chat-flow
  // listener BEFORE the stream-bridge listener
  // (`wireChatMessageFlows` runs before `createChatStreamBridge` in
  // src/main/index.ts), so an uncaught throw here — e.g. from
  // `services.channelService.get()` or `proposalFlow.onMessage()` — would
  // silently stop the stream-bridge listener from firing and the message
  // would never reach the renderer. The wrapping try/catch below makes
  // that impossible: any synchronous failure in this listener body is
  // logged and swallowed, so the stream-bridge listener registered after
  // it always runs.
  services.messageService.on('message', (message) => {
    try {
      const channel = services.channelService.get(message.channelId);
      if (!channel) return;
      // Only public user rows start rounds: a user whisper starts its own
      // reply call through UserWhisperService (spec 2026-10-18 8-2).
      if (
        message.visibility === 'public' &&
        message.authorKind === 'user' &&
        message.role === 'user' &&
        chatRoomService?.get(channel.id)?.archivedAt === null
      ) {
        if (roundRepository.claim(channel.id, message.id)) {
          const sourceKind = isChatPassMessage(message)
            ? 'pass'
            : isChatVoteResultMessage(message)
              ? 'vote_result'
              : 'user_message';
          void responder.enqueueRound(channel, message, sourceKind).catch((err: unknown) => {
            tryGetLogger()?.error({
              component: 'chat-auto-responder',
              action: 'listener-error',
              result: 'failure',
              metadata: {
                channelId: channel.id,
                error: err instanceof Error ? err.message : String(err),
              },
            });
          });
        }
      }
      if (chatRoomService?.get(channel.id)?.archivedAt === null) {
        proposalFlow.onMessage(message);
      }
    } catch (err) {
      tryGetLogger()?.error({
        component: 'chat-message-flow',
        action: 'listener-error',
        result: 'failure',
        metadata: {
          messageId: message.id,
          channelId: message.channelId,
          error: err instanceof Error ? err.message : String(err),
        },
      });
    }
  });
  return responder;
}

export function createChatStreamBridge(services: ChatServices, responder: RoomAutoResponder): StreamBridge {
  const bridge = new StreamBridge();
  bridge.connect({
    screenViewers: services.screenViewerResolver,
    messages: services.messageService,
    notifications: services.notificationService,
    members: services.memberProfileService,
    roomSeats: services.roomSeatService,
    roomOptions: services.roomOptionsService,
    chatRooms: services.chatRoomService,
    chatResponder: { source: responder, activityEvent: CHAT_ACTIVITY_EVENT, roundEvent: CHAT_ROUND_EVENT },
  });
  bridge.onOutbound((event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.webContents && !window.webContents.isDestroyed()) {
        window.webContents.send(event.type, event.payload);
      }
    }
  });
  return bridge;
}
