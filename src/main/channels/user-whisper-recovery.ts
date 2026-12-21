/**
 * Restart handling of user whisper replies (spec 2026-10-18 8-6).
 *
 * No reply call survives the app ending, cleanly or not, so at the next start
 * every `running` reply becomes `interrupted`. The user is still waiting for
 * each of those answers, so a room that is still open gets one observer
 * failure notice `reply_interrupted` per cut-off reply, written by the AI the
 * user whispered to (or `system` once its registration was removed). Archived
 * rooms get no notice, matching the close path. Nothing is called again:
 * interrupted calls never restart (existing rule).
 *
 * Each reply is handled on its own: its notice and its `interrupted` state are
 * written in one transaction, so a failed notice leaves that reply `running`
 * and the next start tries it again. A write error is not swallowed: it ends
 * this pass and fails the startup with its cause; replies handled before it
 * stay committed.
 */
import type { ChatErrorCode } from '../../shared/message-types';
import { buildChatErrorMeta } from './chat-error-meta';
import type { ChatUserWhisperReplyRepository } from './chat-user-whisper-reply-repository';
import type { MessageService } from './message-service';

const REPLY_INTERRUPTED_CODE: ChatErrorCode = 'reply_interrupted';
const SYSTEM_AUTHOR_ID = 'system';

export interface UserWhisperRecoveryDeps {
  replies: Pick<ChatUserWhisperReplyRepository, 'listRunningAtStartup' | 'markInterrupted'>;
  messages: Pick<MessageService, 'append'>;
}

/** Interrupts every running reply and returns how many notices were stored. */
export function reportInterruptedUserWhisperReplies(deps: UserWhisperRecoveryDeps): number {
  let notices = 0;
  for (const reply of deps.replies.listRunningAtStartup()) {
    if (!reply.roomOpen) {
      deps.replies.markInterrupted(reply.whisperMessageId);
      continue;
    }
    const recipient = reply.recipientProviderId;
    deps.messages.append({
      channelId: reply.channelId,
      meetingId: null,
      authorId: recipient ?? SYSTEM_AUTHOR_ID,
      authorKind: recipient ? 'member' : 'system',
      role: 'system',
      content: REPLY_INTERRUPTED_CODE,
      meta: buildChatErrorMeta({ code: REPLY_INTERRUPTED_CODE, scope: 'user_whisper' }),
    }, () => deps.replies.markInterrupted(reply.whisperMessageId));
    notices += 1;
  }
  return notices;
}
