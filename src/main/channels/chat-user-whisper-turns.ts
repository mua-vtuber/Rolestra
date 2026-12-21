/**
 * The reply call a user whisper starts (spec 2026-10-18 8-3).
 *
 * The AI the user whispered to gets one private reply turn under the same
 * `{"reply": string|null}` contract as an AI whisper reply. A text answer is
 * stored as the position-2 row of the user's thread (case D of migration 041:
 * AI -> user, pointing at the user whisper), a `null` stores an observer-only
 * `user_whisper_passed` notice — every time, not only the first time. Nothing
 * here starts a new whisper or a whisper thread.
 *
 * The call runs outside the round queue and is never retried. The provider
 * call itself (CLI session or API stream, response clock, abort, writing
 * indicator and failure notices) belongs to `RoomAutoResponder.callTurn`.
 */
import type { Channel } from '../../shared/channel-types';
import type { ChatRoomMember } from '../../shared/chat-room-types';
import { USER_AUTHOR_LITERAL, type Message as ChannelMessage } from '../../shared/message-types';
import type { RoomSeat } from '../../shared/room-seat-types';
import type { ChatRoomService } from './chat-room-service';
import type { ChatTurnCall } from './chat-room-turns';
import type { ChatTurnCallResult } from './chat-room-turn-types';
import type { ChatUserWhisperReplyRepository } from './chat-user-whisper-reply-repository';
import type { MessageService } from './message-service';
import {
  WhisperRecipientUnavailableError, parsePrivateReplyOutput, privateReplyOutputSpec, userWhisperReplyHint,
} from './chat-whisper-output';
import { WHISPER_THREAD_FIRST_REPLY_SEQ } from './whisper-thread';

/**
 * How a reply call ended. `failed` stored a failure notice through
 * `callTurn`; `closed` means the room closed (archive, delete, pause or
 * shutdown) before the call completed, so nothing was stored.
 */
export type UserWhisperReplyOutcome = 'replied' | 'declined' | 'failed' | 'closed';

export interface ChatUserWhisperTurnsDeps {
  roomService: Pick<ChatRoomService, 'get' | 'listMembers'>;
  messageService: Pick<MessageService, 'append' | 'appendWhisper'>;
  /**
   * Reply-call state. A stored answer finishes it in the same transaction as
   * its row, so a crash in between cannot later read as an interrupted reply.
   */
  userWhisperReplies: Pick<ChatUserWhisperReplyRepository, 'finish'>;
  /** Runs one provider call. */
  callTurn(turn: ChatTurnCall): Promise<ChatTurnCallResult>;
  isChannelClosed(channelId: string): boolean;
  assertChannelActive(channelId: string): void;
  /**
   * The user's name for the call, checked against the room's AI names (spec
   * 2026-10-22 user-nickname 6-1, 6-4). A throw ends the call with its
   * failure notice (`RoomAutoResponder.replyToUserWhisper`).
   */
  turnUserName(roomMembers: ChatRoomMember[] | null, providerId: string): string;
  /** Reads the user's effective seat for this call (spec 2026-12-10 §5-4). */
  readUserSeat(channelId: string): RoomSeat;
}

/** Thrown when a row that is not a user -> AI whisper of the room reaches the reply call. */
export class NotAUserWhisperError extends Error {
  constructor(messageId: string) { super(`Not a user whisper of this room: ${messageId}`); }
}

export class ChatUserWhisperTurns {
  constructor(private readonly deps: ChatUserWhisperTurnsDeps) {}

  async reply(channel: Channel, whisper: ChannelMessage): Promise<UserWhisperReplyOutcome> {
    const details = whisper.whisper;
    if (whisper.channelId !== channel.id || whisper.authorId !== USER_AUTHOR_LITERAL ||
        whisper.visibility !== 'whisper' || !details || details.recipientKind !== 'member') {
      throw new NotAUserWhisperError(whisper.id);
    }
    if (this.deps.isChannelClosed(channel.id)) return 'closed';
    if (!this.deps.roomService.get(channel.id)) {
      throw new Error(`User whisper reply needs a chat room: ${channel.id}`);
    }
    const providerId = details.recipientId;
    const roomMembers = this.deps.roomService.listMembers(channel.id);
    const recipient = roomMembers.find((member) => member.providerId === providerId);
    if (!recipient) throw new WhisperRecipientUnavailableError();
    const speakerName = recipient.displayName;
    const userSeat = this.deps.readUserSeat(channel.id);
    const userName = this.deps.turnUserName(roomMembers, providerId);
    // Every row that ends the call lands in one transaction with `finished` (F22).
    const finish = (): void => this.deps.userWhisperReplies.finish(whisper.id);
    // Filled by `consume`; an object so the flow after the await reads what the closure wrote.
    const decided: { outcome: 'replied' | 'declined' | null } = { outcome: null };
    const result = await this.deps.callTurn({
      channel, providerId, roomMembers, userName, userSeat,
      // A live CLI session may already have read the whisper during a round
      // turn; the reply then runs from the hint alone (spec 8-3).
      requiresNewInput: false,
      activity: { kind: 'user_whisper' },
      hint: userWhisperReplyHint(),
      structuredOutput: privateReplyOutputSpec(),
      withinFailureNotice: finish,
      consume: (raw) => {
        const { reply } = parsePrivateReplyOutput(raw);
        if (reply === null) {
          this.deps.messageService.append({
            channelId: channel.id, meetingId: null, authorId: providerId, authorKind: 'member', role: 'system',
            content: 'user_whisper_passed',
            meta: { chatSilence: { code: 'user_whisper_passed', speakerName } },
          }, finish);
          decided.outcome = 'declined';
          return;
        }
        this.assertRecipientInRoom(channel.id, providerId);
        this.deps.messageService.appendWhisper({
          channelId: channel.id, authorId: providerId, recipientId: USER_AUTHOR_LITERAL, recipientKind: 'user',
          senderName: speakerName, recipientName: USER_AUTHOR_LITERAL, content: reply,
          sourceMessageId: whisper.id, replyToMessageId: whisper.id, threadSeq: WHISPER_THREAD_FIRST_REPLY_SEQ,
        }, finish);
        decided.outcome = 'replied';
      },
    });
    if (result !== 'completed') return this.deps.isChannelClosed(channel.id) ? 'closed' : 'failed';
    if (decided.outcome === null) throw new Error(`User whisper reply completed without output: ${whisper.id}`);
    return decided.outcome;
  }

  /**
   * Re-checked right before the answer is stored: the room is still open and
   * the AI is still one of its participants. Its registration was already
   * re-checked by `callTurn`'s persist step.
   */
  private assertRecipientInRoom(channelId: string, providerId: string): void {
    this.deps.assertChannelActive(channelId);
    if (!this.deps.roomService.listMembers(channelId).some((member) => member.providerId === providerId)) {
      throw new WhisperRecipientUnavailableError();
    }
  }
}
