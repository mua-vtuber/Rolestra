/**
 * The one mapping from a stored whisper row (snake_case `messages` columns)
 * to the shared {@link WhisperDetails}. `message-repository.ts` and
 * `chat-session-repository.ts` both read whisper rows through it.
 */
import type { WhisperDetails, WhisperRecipientKind } from '../../shared/message-types';
import { storedWhisperThreadSeq } from './whisper-thread';

/** The whisper columns of a `messages` row (migrations 032, 035, 041). */
export interface StoredWhisperColumns {
  id: string;
  whisper_recipient_id: string | null;
  whisper_recipient_kind: string | null;
  whisper_sender_name: string | null;
  whisper_recipient_name: string | null;
  whisper_source_message_id: string | null;
  whisper_reply_to_message_id: string | null;
  whisper_thread_seq: number | null;
}

const WHISPER_RECIPIENT_KINDS: readonly WhisperRecipientKind[] = ['member', 'user'];

/**
 * Reads the stored recipient kind of a whisper row. Every whisper row carries
 * one from migration 041 on (backfill plus insert trigger), so a missing or
 * unknown value is damaged data and is reported instead of guessed.
 */
export function storedWhisperRecipientKind(messageId: string, value: string | null | undefined): WhisperRecipientKind {
  const kind = WHISPER_RECIPIENT_KINDS.find((item) => item === value);
  if (kind === undefined) {
    throw new Error(`Whisper ${messageId} has no valid recipient kind (whisper_recipient_kind)`);
  }
  return kind;
}

/** Whisper details of a row whose visibility is `'whisper'`. */
export function storedWhisperDetails(row: StoredWhisperColumns): WhisperDetails {
  return {
    recipientId: row.whisper_recipient_id ?? '',
    recipientKind: storedWhisperRecipientKind(row.id, row.whisper_recipient_kind),
    senderName: row.whisper_sender_name ?? '',
    recipientName: row.whisper_recipient_name ?? '',
    sourceMessageId: row.whisper_source_message_id ?? '',
    replyToMessageId: row.whisper_reply_to_message_id,
    threadSeq: storedWhisperThreadSeq(row.id, row.whisper_thread_seq),
  };
}
