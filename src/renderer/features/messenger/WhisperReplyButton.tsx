/**
 * The "reply" button on a whisper the user received (spec 2026-10-18
 * user-whispers 10-2): an AI's first whisper to the user or its reply to a
 * user whisper. A click puts that AI's chip in the composer and focuses it;
 * the reply itself is always a new user whisper. Bubbles show a small
 * button beside the whisper bubble, the log layout a `[답장]` text button.
 * Colors are the whisper tokens only.
 */
import { clsx } from 'clsx';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import type { MessageLayout } from '../../theme/theme-tokens';

/** What the message list may offer: a room the user can still whisper in. */
export interface WhisperReplyTarget {
  /** False once the AI left the room or the room is archived. */
  canReplyTo(providerId: string): boolean;
  reply(providerId: string): void;
}

export interface WhisperReplyButtonProps {
  providerId: string;
  /** The AI's name as the whisper shows it. */
  name: string;
  layout: MessageLayout;
  onReply(providerId: string): void;
}

export function WhisperReplyButton({ providerId, name, layout, onReply }: WhisperReplyButtonProps): ReactElement {
  const { t } = useTranslation();
  const log = layout === 'log';
  return (
    <button type="button" data-testid="whisper-reply-button"
      aria-label={t('messenger.whisper.replyButtonAria', { name })}
      onClick={() => onReply(providerId)}
      className={clsx('shrink-0 text-meta text-whisper-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
        log ? 'hover:underline' : 'border border-whisper-border px-2 py-0.5 hover:bg-whisper-bg [clip-path:var(--clip-control)]')}>
      {log ? t('messenger.whisper.replyButtonLog') : t('messenger.whisper.replyButton')}
    </button>
  );
}
