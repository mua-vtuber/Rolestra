/**
 * Chat notice translation — shared by `SystemMessage` (the messenger thread)
 * and `SearchResultRow` (D4). Observer-only chat notices store codes, not
 * sentences: failure notices (`meta.chatError`, `chat-whisper-output.ts`) and
 * silence notices (`meta.chatSilence`: one AI's silence from `chat-room-turns.ts`
 * or its declined reply to a user whisper, spec 2026-10-18 10-4,
 * the all-silent round from `room-chat-notices.ts`), and the user's pass row
 * (`meta.chatPass`, spec 2026-10-01 F1), plus user-shared vote results and
 * the invite notice (`meta.chatMemberInvited`, spec 2026-10-20 7-9).
 * Every surface
 * that renders such a row must show the same translated text instead of the
 * raw code, so the logic lives in one place.
 */
import type { TFunction } from 'i18next';

import { isProviderFailureCause } from '../../../shared/provider-failure-types';
import { failureCauseText } from './failure-cause-text';
import {
  isChatErrorCode, isChatMemberInvitedMessage, isChatPassMessage, isChatSilenceNotice, isChatVoteResultMessage,
  type Message as ChannelMessage,
} from '../../../shared/message-types';

type NoticeFields = Pick<ChannelMessage, 'authorKind' | 'role' | 'meta'> & {
  authorId?: string;
};

export interface NoticeDisplayContext {
  userName?: string | null;
  speakerName?: string | null;
}

/** Silence, a pass, an invite, and seat changes are not errors: callers render them quietly. */
export function isQuietChatNotice(message: NoticeFields): boolean {
  return isChatSilenceNotice(message.meta?.chatSilence) || isChatPassMessage(message) ||
    isChatMemberInvitedMessage(message) || message.meta?.chatSeatChanged != null;
}

export function isNarrationNotice(message: NoticeFields): boolean {
  return message.authorKind === 'system' && message.role === 'system' &&
    typeof message.meta?.chatNarration?.text === 'string';
}

/**
 * Returns the translated text for a chat notice, or `null` when the message
 * is ordinary speech (the caller then renders its own content).
 * A `provider_error` notice with a known cause (`meta.chatErrorCause`, spec
 * 2026-10-08 F3) reads as that cause's sentence. Without one (older notices
 * included) it keeps the general sentence.
 */
export function chatNoticeText(
  t: TFunction,
  message: NoticeFields,
  context: NoticeDisplayContext = {},
): string | null {
  if (isChatPassMessage(message)) return t('messenger.pass.row');
  const invited = message.meta?.chatMemberInvited;
  if (invited && isChatMemberInvitedMessage(message)) {
    return t('messenger.notice.memberInvited', { name: invited.displayName });
  }
  const seatChanged = message.meta?.chatSeatChanged;
  if (message.authorKind === 'system' && message.role === 'system' && seatChanged) {
    const name = context.userName?.trim() || t('messenger.whisper.me');
    return seatChanged.seat === 'spectator'
      ? t('messenger.notice.seatChanged.spectator', { name })
      : t('messenger.notice.seatChanged.player', { name });
  }
  const narration = message.meta?.chatNarration;
  if (message.authorKind === 'system' && message.role === 'system' && typeof narration?.text === 'string') {
    return t('messenger.notice.narration', { text: narration.text });
  }
  const stopped = message.meta?.chatAutoRunStopped;
  if (message.authorKind === 'system' && message.role === 'system' && stopped) {
    return t(`messenger.notice.autoRunStopped.${stopped.reason}`, {
      rounds: stopped.roundsDone,
      limit: stopped.limit,
    });
  }
  if (message.meta?.chatErrorNeutral === true) {
    const isSystemAuthor = !message.authorId || message.authorId === 'system';
    const speaker = context.speakerName?.trim();
    if (!isSystemAuthor && speaker) {
      return t('messenger.notice.turnFailedNeutral', { name: speaker });
    }
    return t('messenger.notice.turnFailedNeutralUnknown');
  }
  if (isChatVoteResultMessage(message)) {
    const { title, counts } = message.meta.chatVoteResult;
    const text = t('messenger.voteResult.row', {
      title: title.trim() || t('messenger.vote.untitled'),
      agree: counts.agree, oppose: counts.oppose, abstain: counts.abstain,
    });
    return counts.failed > 0
      ? t('messenger.voteResult.withFailed', { result: text, failed: counts.failed }) : text;
  }
  const silence = message.meta?.chatSilence;
  if (isChatSilenceNotice(silence)) {
    switch (silence.code) {
      case 'turn_passed': return t('messenger.silence.turnPassed', { name: silence.speakerName });
      case 'reply_passed': return t('messenger.silence.replyPassed', { name: silence.speakerName });
      case 'user_whisper_passed': return t('messenger.silence.userWhisperPassed', { name: silence.speakerName });
      case 'round_all_silent': return t('messenger.silence.roundAllSilent');
    }
  }
  const chatError = message.meta?.chatError;
  if (!isChatErrorCode(chatError)) return null;
  if (chatError === 'usage_limit') {
    const speakerName = message.meta?.chatErrorSpeakerName;
    const name = typeof speakerName === 'string' && speakerName.trim()
      ? speakerName : t('messenger.whisper.unknownSpeakerName');
    return t('messenger.whisper.errors.usage_limit', { name });
  }
  const cause = message.meta?.chatErrorCause;
  if (chatError === 'provider_error' && isProviderFailureCause(cause)) {
    const causeDetail = message.meta?.chatErrorCauseDetail;
    return failureCauseText(t, cause, typeof causeDetail === 'string' ? causeDetail : null);
  }
  return t(`messenger.whisper.errors.${chatError}`);
}
