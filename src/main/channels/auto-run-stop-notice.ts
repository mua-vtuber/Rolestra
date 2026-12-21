/**
 * Writer for `auto_run_stopped` system notices (spec
 * `docs/specs/2026-12-10-participant-spectator-mode.md` §1-6).
 *
 * Returns `true` when written or skipped because the room closed; returns
 * `false` (after logging an error) when an open room fails to persist the
 * notice so `AutoRoundRunner` can surface `stopReason: 'notice_write_failed'`.
 */
import type { AutoRunStopReason } from '../../shared/auto-run-types';
import { CHAT_AUTO_RUN_STOPPED_CODE } from '../../shared/message-types';
import { tryGetLogger } from '../log/logger-accessor';
import type { MessageService } from './message-service';

export interface AutoRunStopNotice {
  append(channelId: string, reason: AutoRunStopReason, roundsDone: number, limit: number): boolean;
}

export interface AutoRunStopNoticeDeps {
  messages: Pick<MessageService, 'append'>;
  isChannelClosed(channelId: string): boolean;
}

export function createAutoRunStopNotice(deps: AutoRunStopNoticeDeps): AutoRunStopNotice {
  return {
    append(channelId: string, reason: AutoRunStopReason, roundsDone: number, limit: number): boolean {
      if (deps.isChannelClosed(channelId)) return true;
      try {
        deps.messages.append({
          channelId,
          meetingId: null,
          authorId: 'system',
          authorKind: 'system',
          role: 'system',
          content: CHAT_AUTO_RUN_STOPPED_CODE,
          meta: { chatAutoRunStopped: { reason, roundsDone, limit } },
        });
        return true;
      } catch (error) {
        if (deps.isChannelClosed(channelId)) return true;
        tryGetLogger()?.error({
          component: 'auto-round-runner',
          action: 'stop-notice-write-failed',
          result: 'failure',
          metadata: {
            channelId,
            reason,
            roundsDone,
            limit,
            error: error instanceof Error ? error.message : String(error),
          },
        });
        return false;
      }
    },
  };
}
