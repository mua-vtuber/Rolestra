/**
 * Shapes shared by the room turn runner (`chat-room-turns.ts`, which
 * re-exports the public ones), the user-whisper reply turns and the room
 * responder: one provider call, the row a round is bound to, the runner's
 * dependencies and how a regular turn ended.
 */
import type { Channel } from '../../shared/channel-types';
import type { ChatRoomMember } from '../../shared/chat-room-types';
import type { ChatErrorScope, WhisperRecipientKind } from '../../shared/message-types';
import type { RoomSeat } from '../../shared/room-seat-types';
import type { ChatActivityTarget } from '../../shared/stream-events';
import type { StructuredOutputSpec } from '../../shared/structured-output-types';
import type { BaseProvider } from '../providers/provider-interface';
import { InvalidUserNicknameSettingError } from '../user-profile/model-user-name';
import { UserNameInUseError } from '../user-profile/user-name-collision';
import type { ChatRoomService } from './chat-room-service';
import type { ChatRoundSourceKind } from './chat-whisper-output';
import type { MessageService } from './message-service';
import { ParticipantAliasCollisionError } from './participant-alias';
import { RoomSeatError } from './room-control-errors';
import type { WhisperThreadPair } from './whisper-thread';

/** One provider call of a chat turn. `consume` validates and stores its output. */
export interface ChatTurnCall {
  channel: Channel;
  providerId: string;
  roomMembers: ChatRoomMember[] | null;
  hint: string;
  /**
   * The user's name for this call (spec 2026-10-22 user-nickname 6-1): the
   * recipient list, the user-name hint line and every history label use it.
   */
  userName: string;
  /** The user's effective seat for this call (spec 2026-12-10 §5-4). */
  userSeat: RoomSeat;
  /** Private replies answer a new root whisper; regular turns may resume with the hint alone. */
  requiresNewInput: boolean;
  /** What the writing indicator shows for this call (spec 2026-10-01 F5). */
  activity: ChatActivityTarget;
  /** JSON format the model must return (spec 2026-10-08 F2). */
  structuredOutput?: StructuredOutputSpec;
  /** True when the turn belongs to a stoppable (`advance`/`auto`) round (plan D-12). */
  stoppable?: boolean;
  consume(raw: string): void;
  /**
   * Runs in the same transaction as the failure notice this call stores, if
   * it stores one (a user-whisper reply finishes its state there, F22).
   */
  withinFailureNotice?: () => void;
}

/** Origin kind of a round started through `RoundTrigger` (spec 2026-12-10 §1-5, §5-5). */
export type RoundSourceKind = 'advance' | 'auto' | 'user_message' | 'pass' | 'narration' | 'vote_result';

export function chatRoundSourceKindOf(kind: RoundSourceKind): ChatRoundSourceKind {
  switch (kind) {
    case 'pass': return 'pass';
    case 'advance':
    case 'auto': return 'advance';
    case 'narration': return 'narration';
    case 'user_message':
    case 'vote_result': return 'message';
  }
}

/** The stored row a round is bound to and its source kind. */
export interface ChatRoundSource {
  messageId: string;
  kind: ChatRoundSourceKind;
  roundSourceKind: RoundSourceKind;
}

/** Result of one provider call in `RoomTurnProviderCall.run`. */
export type ChatTurnCallResult = 'completed' | 'failed' | 'closed' | 'stopped';

export interface ChatRoomTurnsDeps {
  roomService?: Pick<ChatRoomService, 'get' | 'listMembers'>;
  messageService: Pick<MessageService, 'append' | 'appendWhisper'>;
  providerLookup: { get(id: string): BaseProvider | undefined };
  /** Runs one provider call. */
  callTurn(turn: ChatTurnCall): Promise<ChatTurnCallResult>;
  isChannelClosed(channelId: string): boolean;
  /** True when a soft stop was requested for the active stoppable round (spec 2026-12-10 §1-6). */
  isStopRequested(channelId: string): boolean;
  assertChannelActive(channelId: string): void;
  /** Stores the failure notice for a whisper that could not be written. */
  reportWhisperFailure(channelId: string, senderId: string, error: unknown, scope: ChatErrorScope): void;
  /** Stores the failure notice for a regular or whisper-reply turn that could not start. */
  reportTurnFailure(channelId: string, senderId: string, error: unknown, scope: ChatErrorScope): void;
  /**
   * The user's name for one call, checked against the room's AI names. Throws
   * `UserNameInUseError` or `InvalidUserNicknameSettingError` (spec
   * 2026-10-22 6-4); the call is then not run.
   */
  turnUserName(roomMembers: ChatRoomMember[] | null, providerId: string): string;
  /** Reads the user's effective seat for this call (spec 2026-12-10 §5-4). */
  readUserSeat(channelId: string): RoomSeat;
}

/** Errors that mean "this call cannot be built", stored as the turn's failure notice. */
export function isTurnSetupError(error: unknown): boolean {
  return error instanceof ParticipantAliasCollisionError || error instanceof UserNameInUseError ||
    error instanceof InvalidUserNicknameSettingError || error instanceof RoomSeatError;
}

/**
 * How a member's regular turn ended (spec 2026-10-01 F3). `silent` is an
 * explicit empty turn only; a turn that whispered spoke, whatever happened
 * to its threads. `failed` stored a failure notice; `closed` means the room
 * closed before the turn completed.
 */
export type RoomTurnOutcome = 'spoke' | 'silent' | 'failed' | 'closed' | 'stopped';

export interface Recipient { providerId: string; displayName: string }
/** The recipient columns of a root whisper row. */
export interface RootRecipient { recipientId: string; recipientKind: WhisperRecipientKind; recipientName: string }
export interface WhisperThread { rootId: string; sourceMessageId: string; pair: WhisperThreadPair }
