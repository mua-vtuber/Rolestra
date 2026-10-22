/**
 * Input shapes of `MessageService` (split out of `message-service.ts`, which
 * re-exports them).
 */

import type {
  MessageAuthorKind, MessageMeta, MessageRole, WhisperRecipientKind,
} from '../../shared/message-types';

export interface AppendMessageInput {
  channelId: string;
  meetingId?: string | null;
  authorId: string;
  authorKind: MessageAuthorKind;
  role: MessageRole;
  content: string;
  meta?: MessageMeta | null;
}

/**
 * Main-only trusted identity. Never expose this shape over renderer IPC.
 *
 * A root whisper has no `replyToMessageId` (or null) and takes thread
 * position 1. A reply points at the thread's root and names its position
 * (2..CHAT_WHISPER_THREAD_MAX_MESSAGES); the position decides who may write
 * it (`whisper-thread.ts`).
 */
export type AppendWhisperInput = {
  channelId: string;
  authorId: string;
  recipientId: string;
  /** Who receives the whisper (migration 041); stored as `whisper_recipient_kind`. */
  recipientKind: WhisperRecipientKind;
  senderName: string;
  recipientName: string;
  sourceMessageId: string;
  content: string;
} & (
  | { replyToMessageId?: null; threadSeq?: undefined }
  | { replyToMessageId: string; threadSeq: number }
);

/**
 * A whisper the user sends to one AI in a chat room (spec 2026-10-18 7-1).
 * Main-only: the IPC layer resolves the room, recipient and name first.
 */
export interface AppendUserWhisperInput {
  channelId: string;
  recipientId: string;
  recipientName: string;
  content: string;
}

export interface ListByChannelInput {
  limit?: number;
  /** Exclusive upper bound on `createdAt` (newest-first cursor). */
  before?: number;
  /** Stable exclusive cursor scoped to the requested channel. */
  beforeMessageId?: string;
}

export interface SearchInput {
  /** Restrict search to a single channel. Mutually exclusive with `projectId`. */
  channelId?: string;
  /** Restrict search to all channels of a project. Mutually exclusive with `channelId`. */
  projectId?: string;
  /**
   * Every chat conversation (the chat rooms) and nothing else
   * (spec 2026-10-01 R2-2). Mutually exclusive with the other two scopes.
   */
  chatsOnly?: boolean;
  limit?: number;
}
