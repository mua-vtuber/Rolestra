/**
 * The observer-only notices a chat room round stores (split out of
 * `room-auto-responder.ts`): the code-only failure notice of a turn and the
 * all-silent round notice (spec 2026-10-01 F3).
 *
 * Failure mode: when a turn fails or ends without content while the room is
 * open, we append a `system` notice that stores only a `meta.chatError` code;
 * the renderer translates it. A `provider_error` whose cause main could tell
 * also stores the cause code and its short app-made marker
 * (`meta.chatErrorCause` / `chatErrorCauseDetail`, spec 2026-10-08 F3). Room
 * notices never carry provider text. Notices are observer-only: no model
 * input reads them (`message-visibility.ts`). A closed room stores no notice.
 */

import { CHAT_ROUND_SILENCE_CODE, type ChatErrorCode, type ChatErrorScope } from '../../shared/message-types';
import type { ProviderFailureCause } from '../../shared/provider-failure-types';
import { tryGetLogger } from '../log/logger-accessor';
import { maskSecrets } from '../log/mask-secrets';
import type { BaseProvider } from '../providers/provider-interface';
import { buildChatErrorMeta } from './chat-error-meta';
import { describeChatFailure } from './chat-failure';
import { LOG_ERROR_CAUSE_MAX_CHARS } from './chat-limits';
import type { MessageService } from './message-service';

/** Log component name shared by the room responder and its helpers. */
export const ROOM_RESPONDER_LOG_COMPONENT = 'room-auto-responder';

export interface RoomFailureContext {
  timedOut: boolean;
  action: 'generate-failed' | 'whisper-store-failed' | 'turn-start-failed';
  scope: ChatErrorScope;
  /** Runs in the notice's own transaction (see `appendSystemError`). */
  withinTransaction?: () => void;
}

export interface RoomChatNoticesDeps {
  messageService: Pick<MessageService, 'append'>;
  providerLookup: { get(id: string): BaseProvider | undefined };
  isChannelClosed: (channelId: string) => boolean;
}

export class RoomChatNotices {
  constructor(private readonly deps: RoomChatNoticesDeps) {}

  /**
   * Logs the failure and stores its notice.
   *
   * The log entry always carries both the code and a masked, length-capped
   * cause sentence, so a room failure is diagnosable from the log file even
   * though its on-screen notice stays code-only (`appendSystemError` below).
   * Chat message bodies are never part of `errMsg` — it is the thrown
   * error's own message, not any message content.
   */
  reportFailure(channelId: string, providerId: string, error: unknown, context: RoomFailureContext): void {
    const errMsg = error instanceof Error ? error.message : String(error);
    const failure = describeChatFailure(error, context.timedOut,
      this.deps.providerLookup.get(providerId)?.config ?? null);
    const { code } = failure;
    const causeText = maskSecrets(errMsg).slice(0, LOG_ERROR_CAUSE_MAX_CHARS);
    tryGetLogger()?.error({
      component: ROOM_RESPONDER_LOG_COMPONENT,
      action: context.action,
      result: 'failure',
      metadata: { channelId, providerId, code, causeText, cause: failure.cause, causeDetail: failure.causeDetail },
    });
    this.appendSystemError(channelId, providerId, code, context.scope, {
      cause: failure.cause,
      causeDetail: failure.causeDetail,
    }, context.withinTransaction);
  }

  /**
   * Stores a code (never a sentence). `cause` / `causeDetail` are the known
   * failure cause.
   * `withinTransaction` runs in the notice's own transaction; a closed room
   * stores no notice, so it does not run then either.
   */
  appendSystemError(
    channelId: string,
    providerId: string,
    code: ChatErrorCode,
    scope: ChatErrorScope,
    extra?: { cause: ProviderFailureCause | null; causeDetail: string | null },
    withinTransaction?: () => void,
  ): void {
    if (this.deps.isChannelClosed(channelId)) return;
    const provider = this.deps.providerLookup.get(providerId);
    const registered = provider !== undefined;
    try {
      this.deps.messageService.append({
        channelId,
        meetingId: null,
        authorId: registered ? providerId : 'system',
        authorKind: registered ? 'member' : 'system',
        role: 'system',
        content: code,
        meta: buildChatErrorMeta({
          code,
          scope,
          cause: extra?.cause ?? null,
          causeDetail: extra?.causeDetail ?? null,
          speakerName: code === 'usage_limit' && provider ? provider.displayName : null,
        }),
      }, withinTransaction);
    } catch (error) {
      if (!this.deps.isChannelClosed(channelId)) throw error;
    }
  }

  /** Observer-only, code-only notice for a round in which everyone stayed silent. */
  appendRoundSilence(channelId: string): void {
    try {
      this.deps.messageService.append({
        channelId, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
        content: CHAT_ROUND_SILENCE_CODE, meta: { chatSilence: { code: CHAT_ROUND_SILENCE_CODE } },
      });
    } catch (error) {
      if (!this.deps.isChannelClosed(channelId)) throw error;
    }
  }
}
