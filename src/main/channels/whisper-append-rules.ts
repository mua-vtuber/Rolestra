/**
 * App-side checks for an AI-written whisper row, run before SQLite so a bad
 * row fails with a stable message instead of a trigger abort. The insert
 * trigger `messages_whisper_insert_check` (migrations 035, 041) enforces the
 * same shapes as the last line of defence.
 *
 * Two recipient kinds (spec 2026-10-18 7-1, 7-4):
 *   - `member` (case A, AI -> AI): the source is the round's public user row;
 *     a reply follows the alternating thread of `whisper-thread.ts` and its
 *     root must itself be an AI -> AI whisper.
 *   - `user` (cases C and D, AI -> the user, recipient id `user`): a first
 *     whisper takes the round's public user row as its source (C); a reply
 *     is the single position-2 answer of the AI that received a user
 *     whisper, and its source is that user whisper itself (D).
 *
 * Size, name and content checks stay in `MessageService.appendWhisper`,
 * which runs them first. User-written whispers do not come through here:
 * `MessageService.appendUserWhisper` builds them.
 */
import { USER_AUTHOR_LITERAL, type Message } from '../../shared/message-types';
import type { AppendWhisperInput } from './message-service-types';
import { isRoundSourceRow } from './round-source-kinds';
import {
  WHISPER_THREAD_FIRST_REPLY_SEQ, WHISPER_THREAD_ROOT_SEQ, isWhisperThreadReplySeq, whisperThreadStep,
} from './whisper-thread';

/** Observer-level row reads the rules need; `MessageRepository` satisfies it. */
export interface WhisperRowLookup {
  get(id: string): Message | null;
  hasWhisperThreadMessage(rootId: string, threadSeq: number): boolean;
}

/** True when `id` names a valid round source row in `channelId` (spec 2026-12-10 §5-5). */
function isValidRoundSource(id: string, channelId: string, lookup: WhisperRowLookup): boolean {
  const source = lookup.get(id);
  if (source === null || source.channelId !== channelId) return false;
  return isRoundSourceRow({
    role: source.role,
    authorKind: source.authorKind,
    authorId: source.authorId,
    visibility: source.visibility ?? 'public',
    content: source.content,
    meta: source.meta,
  });
}

function memberThreadSeq(input: AppendWhisperInput, lookup: WhisperRowLookup): number {
  if (input.authorId === input.recipientId) throw new Error('Invalid whisper');
  if (!isValidRoundSource(input.sourceMessageId, input.channelId, lookup)) {
    throw new Error('Invalid whisper source');
  }
  const replyToMessageId = input.replyToMessageId ?? null;
  if (replyToMessageId === null) {
    if (input.threadSeq !== undefined) throw new Error('Invalid whisper');
    return WHISPER_THREAD_ROOT_SEQ;
  }
  if (input.threadSeq === undefined || !isWhisperThreadReplySeq(input.threadSeq)) {
    throw new Error('Invalid whisper reply');
  }
  const threadSeq = input.threadSeq;
  const root = lookup.get(replyToMessageId);
  if (!root || root.channelId !== input.channelId || root.visibility !== 'whisper' || !root.whisper ||
      root.whisper.replyToMessageId !== null || root.authorKind !== 'member' ||
      root.whisper.recipientKind !== 'member' || root.whisper.sourceMessageId !== input.sourceMessageId) {
    throw new Error('Invalid whisper reply');
  }
  const step = whisperThreadStep({ rootSenderId: root.authorId, rootRecipientId: root.whisper.recipientId },
    threadSeq);
  if (input.authorId !== step.authorId || input.recipientId !== step.recipientId ||
      (threadSeq > WHISPER_THREAD_FIRST_REPLY_SEQ &&
        !lookup.hasWhisperThreadMessage(replyToMessageId, threadSeq - 1))) {
    throw new Error('Invalid whisper reply');
  }
  return threadSeq;
}

function userThreadSeq(input: AppendWhisperInput, lookup: WhisperRowLookup): number {
  if (input.recipientId !== USER_AUTHOR_LITERAL) throw new Error('Invalid whisper');
  const replyToMessageId = input.replyToMessageId ?? null;
  if (replyToMessageId === null) {
    // C. A first whisper to the user, from the round's public user row.
    if (input.threadSeq !== undefined) throw new Error('Invalid whisper');
    if (!isValidRoundSource(input.sourceMessageId, input.channelId, lookup)) {
      throw new Error('Invalid whisper source');
    }
    return WHISPER_THREAD_ROOT_SEQ;
  }
  // D. The recipient AI's single reply to a user whisper.
  if (input.threadSeq !== WHISPER_THREAD_FIRST_REPLY_SEQ) throw new Error('Invalid whisper reply');
  const root = lookup.get(replyToMessageId);
  if (!root || root.channelId !== input.channelId || root.visibility !== 'whisper' || !root.whisper ||
      root.authorKind !== 'user' || root.whisper.recipientKind !== 'member' ||
      root.whisper.recipientId !== input.authorId || root.whisper.replyToMessageId !== null ||
      input.sourceMessageId !== root.id) {
    throw new Error('Invalid whisper reply');
  }
  return WHISPER_THREAD_FIRST_REPLY_SEQ;
}

/**
 * The thread position to store for an AI-written whisper, or an
 * `Error('Invalid whisper' | 'Invalid whisper source' | 'Invalid whisper reply')`
 * when the row breaks the rules above.
 */
export function whisperThreadSeqFor(input: AppendWhisperInput, lookup: WhisperRowLookup): number {
  if (input.recipientKind === 'member') return memberThreadSeq(input, lookup);
  if (input.recipientKind === 'user') return userThreadSeq(input, lookup);
  throw new Error('Invalid whisper');
}
