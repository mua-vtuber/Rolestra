/**
 * Sending a user whisper (spec 2026-10-18 8-1, 8-2): the user whispers to one
 * AI participant of an open chat room, and that AI's reply call starts.
 *
 * Every refusal is decided here, before anything is written, and thrown as
 * {@link UserWhisperRejectedError} with a named code the renderer translates
 * (`shared/chat-user-whisper-types.ts`). Nothing is stored for a refusal.
 *
 * The whisper row and its `running` reply-status row are written in one
 * transaction (`MessageService.appendUserWhisper`), so one never exists
 * without the other; the message event goes out after the commit.
 *
 * The service starts the reply call by calling the responder directly
 * instead of leaving it to the message listener
 * (`bootstrap/chat-event-bridges.ts`): that listener only logs and swallows
 * what fails, and a reply that never starts must not disappear that way. The
 * listener in turn keeps whisper rows out of rounds. The responder settles
 * its own failures with an observer notice and the `finished` state and
 * never rejects (F4); the `.catch` below is only a last guard that logs.
 */
import type { Channel } from '../../shared/channel-types';
import {
  userWhisperRejectedMessage, type UserWhisperRejectionCode,
} from '../../shared/chat-user-whisper-types';
import { USER_AUTHOR_LITERAL, type Message } from '../../shared/message-types';
import { tryGetLogger } from '../log/logger-accessor';
import { maskSecrets } from '../log/mask-secrets';
import { LOG_ERROR_CAUSE_MAX_CHARS } from './chat-limits';
import type { ChannelService } from './channel-service';
import type { ChatRoomService } from './chat-room-service';
import type { ChatUserWhisperReplyRepository } from './chat-user-whisper-reply-repository';
import type { MessageService } from './message-service';
import type { RoomInputGuards } from './room-input-guards';

export class UserWhisperRejectedError extends Error {
  constructor(readonly code: UserWhisperRejectionCode, readonly channelId: string) {
    super(`${userWhisperRejectedMessage(code)} (channel ${channelId})`);
    this.name = 'UserWhisperRejectedError';
  }
}

/** The recipient's reply call (`RoomAutoResponder.replyToUserWhisper`). It never rejects. */
export interface UserWhisperResponder {
  replyToUserWhisper(whisper: Message, channel: Channel): Promise<void>;
}

export interface SendUserWhisperInput {
  channelId: string;
  recipientProviderId: string;
  content: string;
}

export interface UserWhisperServiceDeps {
  channels: Pick<ChannelService, 'get'>;
  rooms: Pick<ChatRoomService, 'get' | 'listMembers'>;
  providerLookup: { get(id: string): unknown };
  messages: Pick<MessageService, 'appendUserWhisper'>;
  replies: Pick<ChatUserWhisperReplyRepository, 'start'>;
  responder: UserWhisperResponder;
  guards: Pick<RoomInputGuards, 'assertNoGameOwner' | 'assertUserCanSpeak'>;
}

export class UserWhisperService {
  constructor(private readonly deps: UserWhisperServiceDeps) {}

  /**
   * Stores the whisper with the room snapshot name of its recipient, records
   * the reply as `running`, starts the reply call without waiting for it and
   * returns the stored row.
   */
  send(input: SendUserWhisperInput): Message {
    const { channelId, recipientProviderId } = input;
    const channel = this.deps.channels.get(channelId);
    if (!channel) throw new Error(`Chat channel not found: ${channelId}`);
    const room = channel.kind === 'user' && channel.projectId === null ? this.deps.rooms.get(channelId) : null;
    if (!room) throw new UserWhisperRejectedError('not_room', channelId);
    if (channel.readOnly || room.archivedAt !== null) {
      throw new UserWhisperRejectedError('room_archived', channelId);
    }
    this.deps.guards.assertNoGameOwner(channelId);
    this.deps.guards.assertUserCanSpeak(channelId);
    // The user side is never a recipient, even if an AI were registered under its id (F2).
    if (recipientProviderId === USER_AUTHOR_LITERAL) {
      throw new UserWhisperRejectedError('recipient_unavailable', channelId);
    }
    const member = this.deps.rooms.listMembers(channelId).find((item) => item.providerId === recipientProviderId);
    if (!member) throw new UserWhisperRejectedError('recipient_not_in_room', channelId);
    if (this.deps.providerLookup.get(recipientProviderId) === undefined) {
      throw new UserWhisperRejectedError('recipient_unavailable', channelId);
    }

    const message = this.deps.messages.appendUserWhisper(
      { channelId, recipientId: recipientProviderId, recipientName: member.displayName, content: input.content },
      (stored) => this.deps.replies.start(stored.id, channelId),
    );
    void this.deps.responder.replyToUserWhisper(message, channel).catch((error: unknown) => {
      tryGetLogger()?.error({
        component: 'user-whisper-service',
        action: 'reply-start-error',
        result: 'failure',
        metadata: {
          channelId, messageId: message.id,
          error: maskSecrets(error instanceof Error ? error.message : String(error)).slice(0, LOG_ERROR_CAUSE_MAX_CHARS),
        },
      });
    });
    return message;
  }
}
