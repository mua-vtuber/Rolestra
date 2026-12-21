/**
 * whisper-input — the composer's "@" rules for user whispers
 * (spec 2026-10-18 user-whispers 10-1, user decision 6).
 *
 * Only a leading "@" (after leading whitespace) makes a whisper; an "@" in
 * the middle of a sentence is plain text. Every Unicode format character
 * (category Cf: zero-width spaces and joiners, direction marks U+200E/F and
 * U+061C, soft hyphen U+00AD, U+2060, U+FEFF, ...) before it is skipped, as
 * is every other character that renders blank: the Unicode
 * Default_Ignorable_Code_Point set (Hangul fillers U+3164, U+115F, U+1160,
 * U+FFA0, variation selectors, U+034F, ...) and the braille blank U+2800.
 * The fullwidth "＠" and small "﹫" count as "@", so none of them can slip a
 * "@" message out as public. The same characters after the first visible
 * one are plain text.
 *
 * A typed name becomes a recipient only when it equals one participant's
 * name exactly (case-insensitive), is followed by a space, and no other name
 * starts with that name + space — so "Claude" never wins while "Claude Code"
 * is still possible.
 *
 * Pure functions: the composer owns state and decides when to call them
 * (never while IME composition is active).
 */
import type { TFunction } from 'i18next';

import { userWhisperRejectionOf } from '../../../shared/chat-user-whisper-types';
import { roomControlErrorKey } from '../rooms/room-control-errors';

export interface WhisperCandidate {
  providerId: string;
  displayName: string;
}

/**
 * What the composer knows about the room's whisper recipients. `null` (not
 * this type) means whisper input is off; every state here keeps a leading
 * "@" from being sent public.
 */
export type WhisperCandidatesState =
  | { status: 'ready'; candidates: readonly WhisperCandidate[] }
  | { status: 'loading' }
  | { status: 'failed'; cause: string };

/** "@", the fullwidth "＠" (U+FF20) an IME may type, and the small "﹫" (U+FE6B). */
const MENTION_MARKS = ['@', '\uFF20', '\uFE6B'] as const;
const NAME_TERMINATOR = ' ';
/**
 * Leading whitespace plus anything that renders blank: format characters
 * (category Cf), default-ignorable code points (which include the Hangul
 * fillers, category Lo) and the braille blank U+2800 (category So).
 */
const LEADING_IGNORED = /^[\s\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]*/u;

function skipLeadingIgnored(text: string): string {
  return text.replace(LEADING_IGNORED, '');
}

function fold(text: string): string {
  return text.toLowerCase();
}

/** True when the first non-space character is "@". */
export function startsWithMention(text: string): boolean {
  return leadingMentionQuery(text) !== null;
}

/** Text after the leading "@" (after leading spaces), or null. */
export function leadingMentionQuery(text: string): string | null {
  const trimmed = skipLeadingIgnored(text);
  const mark = MENTION_MARKS.find((candidate) => trimmed.startsWith(candidate));
  return mark === undefined ? null : trimmed.slice(mark.length);
}

/** Candidates whose name starts with the query, or equals it without trailing spaces; case-insensitive; member order kept. */
export function matchWhisperCandidates(
  query: string,
  candidates: readonly WhisperCandidate[],
): WhisperCandidate[] {
  const prefix = fold(query);
  const exact = fold(query.trimEnd());
  return candidates.filter((candidate) => {
    const name = fold(candidate.displayName);
    return name.startsWith(prefix) || name === exact;
  });
}

/** "@" + an exact name (case-insensitive) + " " + body, when no other name starts with that name + " ". */
export function resolveTypedRecipient(
  text: string,
  candidates: readonly WhisperCandidate[],
): { recipient: WhisperCandidate; body: string } | null {
  const query = leadingMentionQuery(text);
  if (query === null) return null;
  const folded = fold(query);
  const unambiguous = candidates.filter((candidate) => {
    const head = fold(candidate.displayName) + NAME_TERMINATOR;
    if (!folded.startsWith(head)) return false;
    return !candidates.some((other) => other !== candidate && fold(other.displayName).startsWith(head));
  });
  if (unambiguous.length !== 1) return null;
  const recipient = unambiguous[0];
  return { recipient, body: query.slice(recipient.displayName.length + NAME_TERMINATOR.length) };
}

/** The composer's error line for a failed `chat:send-whisper`: a refusal code's sentence, or the cause. */
export function whisperSendErrorText(t: TFunction, reason: unknown): string {
  switch (userWhisperRejectionOf(reason)) {
    case 'not_room': return t('messenger.whisper.sendErrors.not_room');
    case 'room_archived': return t('messenger.whisper.sendErrors.room_archived');
    case 'recipient_not_in_room': return t('messenger.whisper.sendErrors.recipient_not_in_room');
    case 'recipient_unavailable': return t('messenger.whisper.sendErrors.recipient_unavailable');
    case null: {
      const controlKey = roomControlErrorKey('whisper', reason);
      if (controlKey !== null) return t(controlKey);
      return t('messenger.whisper.sendErrors.failed', {
        reason: reason instanceof Error ? reason.message : String(reason),
      });
    }
  }
}
