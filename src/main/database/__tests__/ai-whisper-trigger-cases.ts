/**
 * AI ↔ AI whisper rows the insert trigger must reject. Shared by the
 * migration 035 test (the trigger 035 created, on a DB stopped at 035) and
 * the migration 041 test (the trigger 041 recreated, on the full chain), so
 * the 041 rewrite is checked against every 035 rejection case without a
 * second hand-copied list.
 *
 * Every case assumes a DB with providers `alice`, `bob`, `carol`, a channel
 * `room` holding the public user rows `u1` and `u2`, a public user row
 * `u-other` in another channel `room-2`, a public AI row `ai-line` in `room`,
 * and (for replies) a root whisper `root` from alice to bob with source `u1`.
 */

/** One AI whisper row, in the shape both trigger tests insert. */
export interface AiWhisperRow {
  id: string;
  author: string;
  authorKind: string;
  role: string;
  recipient: string;
  senderName: string;
  recipientName: string;
  source: string;
  replyTo: string | null;
  seq: number | string | null;
}

/** Defaults for {@link AI_ROOT_REJECTION_OVERRIDES}: a valid root alice → bob. */
export const AI_WHISPER_ROW_DEFAULTS: Omit<AiWhisperRow, 'id'> = {
  author: 'alice', authorKind: 'member', role: 'assistant', recipient: 'bob',
  senderName: 'ALICE', recipientName: 'BOB', source: 'u1', replyTo: null, seq: 1,
};

/**
 * Replies to the root `root` (alice → bob) with a wrong direction, pair, or
 * position: [label, author, recipient, seq].
 */
export const AI_REPLY_REJECTION_CASES: ReadonlyArray<
  [label: string, author: string, recipient: string, seq: number | string | null]
> = [
  ['the wrong direction for an even position', 'alice', 'bob', 2],
  ['the wrong direction for an odd position', 'bob', 'alice', 3],
  ['a pair other than the root pair', 'carol', 'alice', 2],
  ['a pair other than the root pair on an odd position', 'carol', 'bob', 3],
  ['position 1 on a reply', 'bob', 'alice', 1],
  ['position 0', 'bob', 'alice', 0],
  ['a fractional position', 'bob', 'alice', 2.5],
  ['a missing position', 'bob', 'alice', null],
];

/** One AI ↔ AI row of the thread under the root `root`: [id, author, recipient, replyTo, seq]. */
export type AiThreadRow = [id: string, author: string, recipient: string, replyTo: string, seq: number];

/**
 * Thread-order cases under the root `root` (alice → bob): rows stored first,
 * then the row the DB must reject, and the error it raises. Covers the
 * "previous position must exist" check, the (root, position) unique index
 * and the rule that a reply points at the root, never at another reply.
 */
export const AI_THREAD_ORDER_REJECTION_CASES: ReadonlyArray<
  [label: string, earlier: readonly AiThreadRow[], bad: AiThreadRow, error: RegExp]
> = [
  ['a skipped position', [], ['gap', 'alice', 'bob', 'root', 3], /invalid whisper reply/],
  ['a skipped position after the first reply', [['reply-2', 'bob', 'alice', 'root', 2]],
    ['gap-4', 'bob', 'alice', 'root', 4], /invalid whisper reply/],
  ['a duplicate position', [['reply-2', 'bob', 'alice', 'root', 2]],
    ['reply-2-again', 'bob', 'alice', 'root', 2], /UNIQUE/],
  ['a reply that points at another reply', [['reply-2', 'bob', 'alice', 'root', 2]],
    ['reply-to-reply', 'alice', 'bob', 'reply-2', 3], /invalid whisper reply/],
];

/**
 * Overrides of {@link AI_WHISPER_ROW_DEFAULTS} that each break one 032 check
 * (035 "QA m1a"). `reply-other-source` needs the root `root` to exist.
 */
export const AI_ROOT_REJECTION_OVERRIDES: ReadonlyArray<{ id: string } & Partial<AiWhisperRow>> = [
  { id: 'by-user', author: 'user', authorKind: 'user' },
  { id: 'not-assistant', role: 'user' },
  { id: 'to-self', recipient: 'alice' },
  { id: 'no-sender-name', senderName: '' },
  { id: 'no-recipient-name', recipientName: '' },
  { id: 'other-channel-source', source: 'u-other' },
  { id: 'ai-source', source: 'ai-line' },
  { id: 'reply-other-source', author: 'bob', recipient: 'alice', senderName: 'BOB',
    recipientName: 'ALICE', source: 'u2', replyTo: 'root', seq: 2 },
];
