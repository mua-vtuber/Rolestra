/**
 * Builds the whisper rows `MessageService` stores (split out of
 * `message-service.ts`): the shape checks and the new row of an AI-written
 * whisper and of a user whisper. Storing, the transaction and the broadcast
 * stay in the service.
 */

import { randomUUID } from 'node:crypto';
import { CHAT_USER_MESSAGE_MAX_CHARS } from '../../shared/chat-message-limits';
import { USER_AUTHOR_LITERAL, type Message } from '../../shared/message-types';
import { CHAT_RESPONSE_MAX_BYTES } from './chat-limits';
import type { AppendUserWhisperInput, AppendWhisperInput } from './message-service-types';
import { whisperThreadSeqFor, type WhisperRowLookup } from './whisper-append-rules';
import { WHISPER_THREAD_ROOT_SEQ } from './whisper-thread';

/**
 * An AI-written whisper (AI -> AI, or AI -> the user). Cheap shape checks run
 * here; the thread and source rules live in `whisper-append-rules.ts`, and
 * the insert trigger repeats both.
 */
export function buildAiWhisperRow(input: AppendWhisperInput, lookup: WhisperRowLookup): Message {
  if (!input.authorId || !input.recipientId ||
      !input.senderName.trim() || !input.recipientName.trim() ||
      !input.content.trim() || Buffer.byteLength(input.content, 'utf8') > CHAT_RESPONSE_MAX_BYTES) {
    throw new Error('Invalid whisper');
  }
  const threadSeq = whisperThreadSeqFor(input, lookup);
  return {
    id: randomUUID(), channelId: input.channelId, meetingId: null,
    authorId: input.authorId, authorKind: 'member', role: 'assistant',
    content: input.content, meta: null, createdAt: Date.now(),
    visibility: 'whisper',
    whisper: { recipientId: input.recipientId, recipientKind: input.recipientKind, senderName: input.senderName,
      recipientName: input.recipientName, sourceMessageId: input.sourceMessageId,
      replyToMessageId: input.replyToMessageId ?? null, threadSeq },
  };
}

/**
 * A whisper the user sends to one AI in a chat room (spec 2026-10-18 7-1,
 * case B of migration 041): thread position 1 whose source is the row
 * itself. The user side name stores the fixed literal `user`, never a
 * sentence (CLAUDE.md rule 5).
 */
export function buildUserWhisperRow(input: AppendUserWhisperInput): Message {
  if (!input.recipientId || input.recipientId === USER_AUTHOR_LITERAL || !input.recipientName.trim() ||
      !input.content.trim() || input.content.length > CHAT_USER_MESSAGE_MAX_CHARS) {
    throw new Error('Invalid whisper');
  }
  const id = randomUUID();
  return {
    id, channelId: input.channelId, meetingId: null,
    authorId: USER_AUTHOR_LITERAL, authorKind: 'user', role: 'user',
    content: input.content, meta: null, createdAt: Date.now(),
    visibility: 'whisper',
    whisper: { recipientId: input.recipientId, recipientKind: 'member', senderName: USER_AUTHOR_LITERAL,
      recipientName: input.recipientName, sourceMessageId: id, replyToMessageId: null,
      threadSeq: WHISPER_THREAD_ROOT_SEQ },
  };
}
