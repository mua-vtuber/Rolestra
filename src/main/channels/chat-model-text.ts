/**
 * Model-facing text of chat rooms (split out of `chat-whisper-output.ts`,
 * which re-exports it): the room output persona, the per-turn hints, and the
 * single model-facing form of a stored row. Every string here reaches a
 * model verbatim; `roomOutputPersona` is part of the CLI session fingerprint
 * (`chat-session-coordinator.ts`), the hints are not.
 */

import {
  isChatPassMessage, isChatVoteResultMessage,
  type Message as ChannelMessage,
} from '../../shared/message-types';
import type { RoomSeat } from '../../shared/room-seat-types';
import type { Message as ProviderMessage } from '../../shared/provider-types';
import {
  EMPTY_GAME_SYSTEM_LINE_FORMATTERS,
  memberJoinedModelLine,
  modelSystemLine,
  NARRATION_LINE,
  SEAT_JOINED_LINE,
  SEAT_LEFT_LINE,
  SPECTATOR_VOTE_RESULT_LINE,
} from './model-system-lines';

export {
  memberJoinedModelLine,
  NARRATION_LINE,
  SEAT_JOINED_LINE,
  SEAT_LEFT_LINE,
  SPECTATOR_VOTE_RESULT_LINE,
};

/**
 * Silence guidance for rooms (spec 2026-10-01 F4-1).
 * Models are built to answer, so the rule names concrete moments to stay
 * silent instead of a vague "speak when relevant".
 */
const ROOM_SILENCE_RULES = 'Silence: Silence is normal and often the best choice. ' +
  'Do not speak just because it is your turn. ' +
  'Stay silent when the topic has reached a conclusion, after goodbyes have been exchanged, ' +
  'when you would only agree, thank or repeat what was said, or when no one needs your answer. ' +
  'Speak only when you add something new.';

/**
 * Stable for every turn kind of one participant, so a CLI session is not
 * rebuilt between a private reply and the same participant's regular turn.
 * This text is the real version marker of the room output contract
 * (`chat-session-coordinator.ts` fingerprint): editing it rebuilds every
 * room CLI session once.
 */
export function roomOutputPersona(persona: string): string {
  return `${persona}\n\nRoom output: Answer every turn with exactly one JSON object and nothing else (no markdown, no extra keys).\n` +
    '- Room turn: {"public":"message"|null,"whispers":[{"recipientId":"ID","content":"message"}]}. "public" is said to everyone; null says nothing publicly. Each whisper goes privately to one listed participant, at most one per participant; [] sends none. {"public":null,"whispers":[]} passes the turn in silence.\n' +
    '- Private reply: {"reply":"message"|null}. It goes only to the other participant of that private exchange; null means you do not reply and ends the exchange. A private exchange can go back and forth a few times. A reply cannot whisper.\n' +
    'Never repeat private content in a public message.\n' +
    ROOM_SILENCE_RULES;
}

/**
 * Per-turn whisper/presence sentences moved out of `roomOutputPersona` so
 * spectator rooms never mention "user" or "human" and seat switches never
 * change the CLI session fingerprint (spec 2026-12-10 §5-4).
 */
export const PLAYER_WHISPER_SENTENCE =
  'A whisper is private between its two participants (the user can be one of them); the human user sees every message.';

export const SPECTATOR_WHISPER_SENTENCE =
  'A whisper is private between its two participants.';

export function turnPresenceLines(seat: RoomSeat, userName: string): string[] {
  return seat === 'player'
    ? [userNameHintLine(userName), PLAYER_WHISPER_SENTENCE]
    : [SPECTATOR_WHISPER_SENTENCE];
}

/**
 * W8: appended to every turn hint so a fresh/recovered CLI session and every
 * API turn is told, every time, not to wrap its JSON. Hints are not part of
 * the session fingerprint (`chat-session-coordinator.ts`), so adding this
 * line does not rebuild any existing session — W9 still tolerates exactly
 * one code-fence wrapper regardless of whether a model follows this line.
 */
const NO_FENCE_LINE = 'Output only the raw JSON object: no code fence and no text before or after it.';

/**
 * How a room participant suggests a vote (spec 2026-10-21 unified-vote §7).
 * Only the regular room turn carries it: `chat-vote-proposal-flow.ts` makes
 * proposals from public AI room messages only, so whisper replies,
 * user whisper replies and vote calls never hear about it. It joins the
 * per-turn hint, not the persona, so CLI session fingerprints stay the same.
 */
export const VOTE_PROPOSAL_LINE = 'To suggest that the user hold a vote, put a yes-or-no question inside [##question] in your public message; ' +
  'the user decides whether to open it. Do not use it for ordinary talk, never in a whisper, and never put "]" inside it.';

export const SPECTATOR_VOTE_PROPOSAL_LINE =
  'To suggest that this room hold a vote, put a yes-or-no question inside [##question] in your public message; ' +
  'whether it opens is decided outside the conversation. Do not use it for ordinary talk, never in a whisper, and never put "]" inside it.';

export const NARRATION_RULE_LINE =
  "Lines starting with [Narration] describe the situation in the story; they are not anyone's words in the conversation.";

export const ADVANCE_ROUND_LINE =
  'The conversation continues on its own. Speak only if you have something new to say; otherwise stay silent.';

export const NARRATION_ROUND_LINE =
  'A narration line above describes what is happening now. React in character if it gives you something to say; otherwise stay silent.';

/**
 * Every regular turn lists every other live participant, whatever happened
 * earlier in the round, so the hint never reveals that a whisper took place.
 * `id` is the participant's opaque alias (`participant-alias.ts`), never a
 * provider id.
 */
export function roomTurnHint(
  seat: RoomSeat,
  recipients: ReadonlyArray<{ id: string; name: string }>,
  source: ChatRoundSourceKind = 'message',
): string {
  const silence = source === 'pass'
    ? PASS_ROUND_LINE
    : source === 'advance'
      ? ADVANCE_ROUND_LINE
      : source === 'narration'
        ? NARRATION_ROUND_LINE
        : 'Stay silent unless you have something new to add.';
  const voteLine = seat === 'player' ? VOTE_PROPOSAL_LINE : SPECTATOR_VOTE_PROPOSAL_LINE;
  return `Room turn: reply with {"public":"message"|null,"whispers":[{"recipientId":"ID","content":"message"}]}. You may whisper to any of these participants, at most once each: ${JSON.stringify(recipients)}. {"public":null,"whispers":[]} stays silent this turn. ${silence} Never publish private content. ${NARRATION_RULE_LINE} ${voteLine} ${NO_FENCE_LINE}`;
}

/** What started a round: a user message, pass button, advance/auto or narration. */
export type ChatRoundSourceKind = 'message' | 'pass' | 'advance' | 'narration';

/** Regular-turn hint line of a pass round (spec 2026-10-01 F1-4). */
const PASS_ROUND_LINE = 'The user passed without adding anything. Speak only if you have something new to say; otherwise stay silent.';

/**
 * Model-facing text of a stored pass row (spec 2026-10-01 F1-4). The row
 * itself stores only `CHAT_PASS_CODE`; every model input builder (CLI, API
 * history, vote context) shows this line in its place, after the usual
 * speaker label with the user's name.
 */
export const CHAT_PASS_MODEL_LINE = 'The user added nothing and let the conversation continue.';

/** Expand code-only public notices for every model input path. */
export function modelFacingBody(message: Pick<ChannelMessage, 'authorKind' | 'role' | 'meta' | 'content'>): string {
  if (isChatVoteResultMessage(message)) {
    const { title, counts } = message.meta.chatVoteResult;
    return `The user shared the final vote result for proposal ${JSON.stringify(title)}. ` +
      `Final tally — agree: ${counts.agree}; oppose: ${counts.oppose}; abstain: ${counts.abstain}; unanswered: ${counts.failed}. ` +
      'Individual ballots and reasons have not been shared. React to the result without inventing who voted for what.';
  }
  return isChatPassMessage(message) ? CHAT_PASS_MODEL_LINE : message.content;
}

/**
 * First reply of a whisper thread (position 2): the recipient answers the
 * root whisper only when it needs an answer (spec 2026-10-01 F4-2).
 */
export function privateReplyHint(senderName: string): string {
  return `Private reply to ${JSON.stringify(senderName)}: they whispered to you. Reply only if the whisper needs an answer; otherwise return {"reply":null}. Return {"reply":"message"} to answer only them. Do not start a new whisper. ${NO_FENCE_LINE}`;
}

/**
 * Later replies of a whisper thread (position 3 and up, spec 2026-10-01
 * F2-5): the other side answered, so reply again only when it is still
 * needed. `otherName` follows the same name rules as {@link privateReplyHint}.
 */
export function whisperThreadReplyHint(otherName: string): string {
  return `Private reply to ${JSON.stringify(otherName)}: they answered you. Reply again only if it still needs an answer; otherwise return {"reply":null}. Return {"reply":"message"} to answer only them. Do not start a new whisper. ${NO_FENCE_LINE}`;
}

/**
 * The reply turn of the AI that received a user whisper (spec 2026-10-18
 * 8-5-4). Its marker differs from "Private reply to " and "Room turn:" so a
 * test model can tell the three turn kinds apart. Hints are not part of the
 * session fingerprint.
 */
export function userWhisperReplyHint(): string {
  return 'User whisper reply: the user whispered to you privately. Return {"reply":"message"} to answer only the user, or {"reply":null} to not answer. Other participants never see this exchange. Do not start a new whisper. ' +
    NO_FENCE_LINE;
}

/**
 * The line that ties the persona's "human user" to the name every model input
 * shows them under (spec 2026-10-22 user-nickname 6-3). It joins the per-call
 * turn hint (`room-turn-provider-call.ts`) and the vote question, never the
 * persona: the persona is part of the CLI session fingerprint, so a rename
 * would otherwise rebuild every session.
 */
export function userNameHintLine(userName: string): string {
  return `The human user appears as ${JSON.stringify(userName)} in speaker labels, private-message labels and participant lists.`;
}

/**
 * The one-time notice a resumed CLI session gets after the user's name
 * changed (spec 2026-10-22 6-2). Both names are the user's own (nickname or
 * `User`); no provider id or alias. No `[Speaker: ...]` head: nobody said it.
 */
export function userRenamedModelLine(previousName: string, currentName: string): string {
  return `[Notice]\nThe human user previously shown as ${JSON.stringify(previousName)} is now shown as ` +
    `${JSON.stringify(currentName)}. Messages labelled ${JSON.stringify(previousName)} before this notice came from the same person.`;
}

/**
 * The single model-facing form of a stored row, shared by the API history
 * (`room-turn-provider-call.ts`) and the CLI input (`chat-session-coordinator.ts`).
 *
 * Whisper labels name both sides the same way as the speaker label, not by
 * the names stored with the row: a stored name can predate a rename (e.g. the
 * default "Claude Code") and would tell a model what the participant runs on
 * (spec 2026-09-29 §C). The user side is `userName` — the nickname or `User`,
 * read once for the whole call (spec 2026-10-22 6-1) — chosen by the row's
 * kind columns (`authorKind`, `whisper.recipientKind`), never by the id, so
 * an AI registered as `user` is still named as a member.
 *
 * Model-visible system rows (`MODEL_VISIBLE_SYSTEM_CODES`) delegate to
 * {@link modelSystemLine}; any other system row is refused with
 * `SystemRowInModelInputError`.
 */
export function toModelInputMessage(message: ChannelMessage,
  speakerName: (authorId: string) => string, userName: string): ProviderMessage {
  if (message.role === 'system') {
    return {
      role: 'user',
      content: modelSystemLine(
        message,
        { userName, nameFor: speakerName },
        EMPTY_GAME_SYSTEM_LINE_FORMATTERS,
        message.channelId,
      ),
    };
  }
  const speaker = message.authorKind === 'user' ? userName : speakerName(message.authorId);
  const whisper = message.visibility === 'whisper' ? message.whisper : undefined;
  const recipient = whisper === undefined ? null
    : whisper.recipientKind === 'user' ? userName : speakerName(whisper.recipientId);
  const privacy = recipient === null ? '' : `[Private ${JSON.stringify(speaker)} → ${JSON.stringify(recipient)}]\n`;
  return { role: message.role as 'user' | 'assistant',
    content: `[Speaker: ${JSON.stringify(speaker)}]\n${privacy}${modelFacingBody(message)}` };
}
