import type { ChatErrorCode } from '../../shared/message-types';
import type { JsonSchema, StructuredOutputSpec } from '../../shared/structured-output-types';
import { ChatCliInstructionsInsideWorkspaceError } from '../files/chat-cli-instructions';
import { ProviderUsageLimitError } from '../providers/provider-usage-limit-error';
import { InvalidUserNicknameSettingError } from '../user-profile/model-user-name';
import { UserNameInUseError } from '../user-profile/user-name-collision';
import { CHAT_RESPONSE_MAX_BYTES } from './chat-limits';
import { ParticipantAliasCollisionError } from './participant-alias';

/**
 * Model-facing text (persona, turn hints, stored-row form) lives in
 * `chat-model-text.ts`; re-exported here so callers keep one import.
 */
export {
  ADVANCE_ROUND_LINE, CHAT_PASS_MODEL_LINE, memberJoinedModelLine, modelFacingBody,
  NARRATION_LINE, NARRATION_ROUND_LINE, NARRATION_RULE_LINE, PLAYER_WHISPER_SENTENCE,
  privateReplyHint, roomOutputPersona, roomTurnHint, SEAT_JOINED_LINE, SEAT_LEFT_LINE,
  SPECTATOR_VOTE_PROPOSAL_LINE, SPECTATOR_VOTE_RESULT_LINE, SPECTATOR_WHISPER_SENTENCE,
  toModelInputMessage, turnPresenceLines, userNameHintLine, userRenamedModelLine,
  userWhisperReplyHint, VOTE_PROPOSAL_LINE, whisperThreadReplyHint, type ChatRoundSourceKind,
} from './chat-model-text';

/**
 * Room output contract (2026-09-28 whisper rules). A regular turn freely
 * combines at most one public message with any number of whispers, one per
 * recipient; `{ public: null, whispers: [] }` is an explicit silence. A private
 * reply either answers or declines. Both are strict JSON with no extra keys.
 */
export interface RoomWhisper {
  /** The provider id resolved from the alias the model wrote (`participant-alias.ts`). */
  recipientId: string;
  content: string;
}
export interface RoomTurnDecision { public: string | null; whispers: RoomWhisper[] }
export interface PrivateReplyDecision { reply: string | null }

/**
 * The only definition of each output object's keys (spec 2026-10-08 F2): the
 * strict parsers below and the JSON schemas sent to the model both read them,
 * so the two cannot drift apart.
 */
export const ROOM_TURN_KEYS = ['public', 'whispers'] as const;
export const ROOM_WHISPER_KEYS = ['recipientId', 'content'] as const;
export const PRIVATE_REPLY_KEYS = ['reply'] as const;

/**
 * Output the room cannot use. `empty_response` marks a provider that finished
 * without any content; both reasons surface as the `invalid_response` notice.
 */
export class InvalidChatOutputError extends Error {
  constructor(reason: 'invalid_response' | 'empty_response' = 'invalid_response') { super(reason); }
}

export class ChatOutputLimitError extends Error {
  constructor() { super('output_limit'); }
}

/**
 * A validated whisper recipient stopped being live between validation and
 * the store-time re-check in `chat-room-turns.ts`'s `storeRoot` (W10 — the
 * recipient list is snapshotted before the model call, so this is a
 * store-time race, not a model mistake). Kept distinct from
 * {@link InvalidChatOutputError} so the sender's notice names the real
 * cause instead of reading like the model produced bad output.
 */
export class WhisperRecipientUnavailableError extends Error {
  constructor() { super('recipient_unavailable'); }
}

/** Maps a failed chat turn (or whisper write) to the stored notice code. */
export function chatErrorCodeFor(error: unknown, timedOut: boolean): ChatErrorCode {
  if (timedOut) return 'timeout';
  if (error instanceof ProviderUsageLimitError) return 'usage_limit';
  if (error instanceof WhisperRecipientUnavailableError) return 'recipient_unavailable';
  if (error instanceof InvalidChatOutputError) return 'invalid_response';
  if (error instanceof ChatOutputLimitError) return 'whisper_limit';
  // Not the provider's fault: a generic provider_error would send the user
  // looking at the AI instead of at the room or the app folder layout.
  if (error instanceof ParticipantAliasCollisionError) return 'participant_alias_collision';
  if (error instanceof ChatCliInstructionsInsideWorkspaceError) return 'consensus_folder_contains_app_data';
  // The user's name, not the provider (spec 2026-10-22 user-nickname 6-4).
  if (error instanceof UserNameInUseError) return 'user_name_in_use';
  if (error instanceof InvalidUserNicknameSettingError) return 'user_name_invalid';
  return 'provider_error';
}

/**
 * A provider that only emits whitespace produced no real content. Both the
 * CLI coordinator and the API/CLI callers in `room-turn-provider-call.ts` must
 * treat this the same as a truly empty stream — trimming here means every
 * caller sees one definition instead of repeating `.trim()` (D1).
 */
export function isEmptyChatOutput(raw: string): boolean {
  return raw.trim().length === 0;
}

/**
 * W9 (user decision, 2026-09-28): tolerate exactly one code-fence wrapper
 * around the whole output. Strips one leading BOM and surrounding
 * whitespace, then unwraps a single ```` ``` ```` or ```` ```json ````
 * block only when the fence spans the ENTIRE (trimmed) string — prose
 * before/after the block, a second block, or text after the closing fence
 * all fail to match and are left as-is, so the strict parser that runs
 * next still rejects them. Shared by the room-turn parser, the
 * private-reply parser and the vote parser (`chat-vote-service.ts`) so all
 * three apply the exact same tolerance.
 */
export function unwrapSingleJsonFence(raw: string): string {
  const withoutBom = raw.startsWith('﻿') ? raw.slice(1) : raw;
  const trimmed = withoutBom.trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n```$/.exec(trimmed);
  return fenced ? fenced[1] : trimmed;
}

function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InvalidChatOutputError();
  const object = value as Record<string, unknown>;
  if (Object.keys(object).sort().join(',') !== [...keys].sort().join(',')) throw new InvalidChatOutputError();
  return object;
}

function parseExactObject(raw: string, keys: readonly string[]): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(unwrapSingleJsonFence(raw)); } catch { throw new InvalidChatOutputError(); }
  return exactObject(value, keys);
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new InvalidChatOutputError();
  return value.trim();
}

/**
 * Validates the whole turn before anything is stored: an extra key, blank
 * text, an unknown recipient, the sender itself or a second whisper to the
 * same recipient rejects the entire output.
 *
 * The model addresses recipients by the opaque alias the turn hint listed
 * (`participant-alias.ts`), never by provider id. `recipientsByAlias` maps
 * each eligible alias back to its provider id; the returned whispers carry
 * that provider id. A raw provider id, the sender's own alias or any alias
 * not in the map is an unknown recipient.
 */
export function parseRoomTurnOutput(
  raw: string,
  recipientsByAlias: ReadonlyMap<string, string>,
  senderId: string,
): RoomTurnDecision {
  const object = parseExactObject(raw, ROOM_TURN_KEYS);
  const publicText = object.public === null ? null : text(object.public);
  if (!Array.isArray(object.whispers)) throw new InvalidChatOutputError();
  const recipients = new Set<string>();
  const whispers = object.whispers.map((item: unknown): RoomWhisper => {
    const whisper = exactObject(item, ROOM_WHISPER_KEYS);
    const alias = whisper.recipientId;
    const recipientId = typeof alias === 'string' ? recipientsByAlias.get(alias) : undefined;
    if (recipientId === undefined || recipientId === senderId || recipients.has(recipientId)) {
      throw new InvalidChatOutputError();
    }
    recipients.add(recipientId);
    return { recipientId, content: text(whisper.content) };
  });
  return { public: publicText, whispers };
}

/** A private reply can only answer or decline; it can never start a whisper. */
export function parsePrivateReplyOutput(raw: string): PrivateReplyDecision {
  const object = parseExactObject(raw, PRIVATE_REPLY_KEYS);
  return { reply: object.reply === null ? null : text(object.reply) };
}

/** Text or null. `anyOf` rather than a `type` array, which some grammar converters cannot read. */
const TEXT_OR_NULL: JsonSchema = { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] };

/**
 * Structured output of a regular room turn (spec 2026-10-08 F2). `aliases`
 * are the whisper recipients the same turn's hint lists, in the same order,
 * so the schema reveals nothing the hint does not. "One whisper per
 * recipient" and blank text past `minLength` are left to the parser, which
 * stays the final judge. With no recipient the whisper list must be empty
 * (an empty `enum` is not a valid schema).
 */
export function roomTurnOutputSpec(aliases: readonly string[]): StructuredOutputSpec {
  const whisperItem: JsonSchema = {
    type: 'object',
    properties: {
      [ROOM_WHISPER_KEYS[0]]: { type: 'string', enum: [...aliases] },
      [ROOM_WHISPER_KEYS[1]]: { type: 'string', minLength: 1 },
    },
    required: ROOM_WHISPER_KEYS,
    additionalProperties: false,
  };
  const whispers: JsonSchema = aliases.length === 0
    ? { type: 'array', maxItems: 0 }
    : { type: 'array', maxItems: aliases.length, items: whisperItem };
  return {
    name: 'room_turn',
    schema: {
      type: 'object',
      properties: { [ROOM_TURN_KEYS[0]]: TEXT_OR_NULL, [ROOM_TURN_KEYS[1]]: whispers },
      required: ROOM_TURN_KEYS,
      additionalProperties: false,
    },
  };
}

/** Structured output of a whisper reply (first and later replies alike). */
export function privateReplyOutputSpec(): StructuredOutputSpec {
  return {
    name: 'private_reply',
    schema: {
      type: 'object',
      properties: { [PRIVATE_REPLY_KEYS[0]]: TEXT_OR_NULL },
      required: PRIVATE_REPLY_KEYS,
      additionalProperties: false,
    },
  };
}

/** Bounds the output even when a transport ignores cancellation. */
export async function collectChatOutput(stream: AsyncGenerator<string>, signal?: AbortSignal,
  onChunk?: (chunk: string) => void): Promise<string> {
  if (signal?.aborted) throw new Error('chat_aborted');
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new Error('chat_aborted'));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  let content = '';
  let completed = false;
  try {
    for (;;) {
      const next = await (signal ? Promise.race([stream.next(), aborted]) : stream.next());
      if (next.done) { completed = true; break; }
      content += next.value;
      onChunk?.(next.value);
      if (Buffer.byteLength(content, 'utf8') > CHAT_RESPONSE_MAX_BYTES) throw new ChatOutputLimitError();
    }
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    if (!completed) {
      // A transport may ignore cancellation. Do not wait forever for cleanup.
      void stream.return('').catch(() => undefined);
    }
  }
  return content;
}
