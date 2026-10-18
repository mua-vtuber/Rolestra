/**
 * "Alice → Bob · 귓속말" — the route and kind of a whisper, the same in
 * both layouts (spec 2026-10-01-messenger-redesign.md R3-4). Between AIs the
 * kind keeps the thread rules as they are: the root is "귓속말", a reply
 * shows its position ("답장 2/4"). A whisper with the user (spec 2026-10-18
 * user-whispers 10-3) names that side "나" and has no cap, so an AI's reply
 * reads "귓속말 답장" without a position. The route's tooltip names the two
 * ids, with "나" in place of the user's.
 */
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { CHAT_WHISPER_THREAD_MAX_MESSAGES } from '../../../shared/chat-thread-limits';
import type { Message as ChannelMessage, WhisperDetails } from '../../../shared/message-types';
import { whisperInvolvesUser, whisperRouteNames } from './whisper-route';

export function WhisperLabel({ message, whisper }: {
  message: ChannelMessage;
  whisper: WhisperDetails;
}): ReactElement {
  const { t } = useTranslation();
  const route = { ...whisper, authorKind: message.authorKind };
  const names = whisperRouteNames(t, route);
  const me = t('messenger.whisper.me');
  let kind = t('messenger.whisper.label');
  if (whisper.replyToMessageId !== null) {
    kind = whisperInvolvesUser(route)
      ? t('messenger.whisper.userReplyLabel')
      : t('messenger.whisper.threadReplyLabel', { position: whisper.threadSeq, max: CHAT_WHISPER_THREAD_MAX_MESSAGES });
  }
  return (
    <span data-testid="message-whisper-details" className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1">
      <span data-testid="message-whisper-route" className="min-w-0 break-words"
        title={t('messenger.whisper.routeIdentity', {
          senderId: message.authorKind === 'user' ? me : message.authorId,
          recipientId: whisper.recipientKind === 'user' ? me : whisper.recipientId,
        })}>
        {names.sender} {'→'} {names.recipient}
      </span>
      <span aria-hidden="true">{'·'}</span>
      <span data-testid="message-whisper-kind">{kind}</span>
    </span>
  );
}
