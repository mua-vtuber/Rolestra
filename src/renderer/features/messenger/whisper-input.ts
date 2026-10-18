/**
 * whisper-input — the composer's "@" rules for user whispers
 * (spec 2026-10-18 user-whispers 10-1, user decision 6).
 *
 * Only a leading "@" (after leading whitespace) makes a whisper; an "@" in
 * the middle of a sentence is plain text. Invisible format characters
 * (U+200B/C/D, U+2060, U+FEFF) before it are skipped and the fullwidth "＠"
 * counts as "@", so neither can slip a "@" message out as public.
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

/** "@" and the fullwidth "＠" (U+FF20) an IME may type. */
const MENTION_MARKS = ['@', '\uFF20'] as const;
const NAME_TERMINATOR = ' ';
/** Whitespace plus invisible format characters that may precede the mark. */
const LEADING_INVISIBLES = new Set(['\u200B', '\u200C', '\u200D', '\u2060', '\uFEFF']);
const WHITESPACE = /\s/u;

function skipLeadingIgnored(text: string): string {
  let index = 0;
  while (index < text.length && (WHITESPACE.test(text[index]) || LEADING_INVISIBLES.has(text[index]))) index += 1;
  return text.slice(index);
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
    case null: return t('messenger.whisper.sendErrors.failed', {
      reason: reason instanceof Error ? reason.message : String(reason),
    });
  }
}
