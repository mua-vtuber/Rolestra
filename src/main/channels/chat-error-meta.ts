/**
 * Single builder for `meta.chatError` rows (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §3-1).
 *
 * Every failure notice written in `src/main` goes through {@link buildChatErrorMeta}
 * with a mandatory `scope`, so `user-player` screens can neutralise `ai_whisper`
 * (and legacy scope-less) failures without hiding `public_turn` or `user_whisper`
 * failures. A source-scan test enforces that no other main file writes `chatError:`.
 */
import type { ChatErrorCode, ChatErrorScope, MessageMeta } from '../../shared/message-types';
import type { ProviderFailureCause } from '../../shared/provider-failure-types';
import type { ChatActivityTarget } from '../../shared/stream-events';

export interface ChatErrorMetaInput {
  code: ChatErrorCode;
  scope: ChatErrorScope;
  cause?: ProviderFailureCause | null;
  causeDetail?: string | null;
  speakerName?: string | null;
}

export function buildChatErrorMeta(input: ChatErrorMetaInput): MessageMeta {
  return {
    chatError: input.code,
    chatErrorScope: input.scope,
    ...(input.cause ? { chatErrorCause: input.cause } : {}),
    ...(input.cause && input.causeDetail ? { chatErrorCauseDetail: input.causeDetail } : {}),
    ...(input.speakerName ? { chatErrorSpeakerName: input.speakerName } : {}),
  };
}

export function scopeForActivity(activity: ChatActivityTarget): ChatErrorScope {
  switch (activity.kind) {
    case 'turn':
      return 'public_turn';
    case 'whisper':
      return 'ai_whisper';
    case 'user_whisper':
      return 'user_whisper';
  }
}
