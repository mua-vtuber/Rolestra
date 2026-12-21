/**
 * The running reply calls of user whispers, per room (spec 2026-10-18 8-3,
 * split out of `room-auto-responder.ts`). They run beside the round queue: no
 * round signal, no effect on `hasActiveRound`. The turn itself lives in
 * `chat-user-whisper-turns.ts`.
 */

import type { Channel } from '../../shared/channel-types';
import type { Message as ChannelMessage } from '../../shared/message-types';
import { tryGetLogger } from '../log/logger-accessor';
import { maskSecrets } from '../log/mask-secrets';
import { LOG_ERROR_CAUSE_MAX_CHARS } from './chat-limits';
import type { ChatUserWhisperReplyRepository } from './chat-user-whisper-reply-repository';
import type { ChatUserWhisperTurns } from './chat-user-whisper-turns';
import { ROOM_RESPONDER_LOG_COMPONENT, type RoomChatNotices } from './room-chat-notices';

export interface RoomUserWhisperRepliesDeps {
  /** Null without a room service: no chat room, so no user whisper can exist. */
  userWhisperTurns: ChatUserWhisperTurns | null;
  userWhisperReplies: Pick<ChatUserWhisperReplyRepository, 'finish'>;
  notices: RoomChatNotices;
  isChannelClosed: (channelId: string) => boolean;
}

export class RoomUserWhisperReplies {
  /** User-whisper reply calls still running, per room; never part of the round queue. */
  private readonly pendingByRoom = new Map<string, Set<Promise<void>>>();

  constructor(private readonly deps: RoomUserWhisperRepliesDeps) {}

  /**
   * Runs the reply call of a stored user whisper. Unless the room closed, the
   * reply-call state ends `finished`, always in the same transaction as the
   * row that ends the call (answer, decline notice or failure notice). This
   * promise never rejects: an unexpected error stores the room's failure
   * notice here and still finishes the state, so no failure stays hidden in a
   * caller that only logs.
   */
  start(whisper: ChannelMessage, channel: Channel): Promise<void> {
    const task = this.run(whisper, channel);
    let replies = this.pendingByRoom.get(channel.id);
    if (!replies) {
      replies = new Set();
      this.pendingByRoom.set(channel.id, replies);
    }
    const tracked = replies;
    tracked.add(task);
    void task.finally(() => {
      tracked.delete(task);
      if (tracked.size === 0 && this.pendingByRoom.get(channel.id) === tracked) {
        this.pendingByRoom.delete(channel.id);
      }
    });
    return task;
  }

  /** Resolves once the room has no user-whisper reply call left running. */
  async whenSettled(channelId: string): Promise<void> {
    for (let replies = this.pendingByRoom.get(channelId); replies !== undefined;
      replies = this.pendingByRoom.get(channelId)) {
      await Promise.allSettled([...replies]);
    }
  }

  /** True when `channelId` currently has any user-whisper reply call running. */
  hasRunning(channelId: string): boolean {
    const set = this.pendingByRoom.get(channelId);
    return set !== undefined && set.size > 0;
  }

  /** Every reply call still running, in every room. */
  pending(): Promise<void>[] {
    return [...this.pendingByRoom.values()].flatMap((set) => [...set]);
  }

  private async run(whisper: ChannelMessage, channel: Channel): Promise<void> {
    try {
      if (!this.deps.userWhisperTurns) throw new Error('Chat room service unavailable: user whisper replies need rooms');
      // Every outcome but `closed` already finished the state in its row's own
      // transaction; a closed room's state belongs to the close path
      // (`interrupted`, or left for the next start after shutdown).
      await this.deps.userWhisperTurns.reply(channel, whisper);
    } catch (error) {
      this.settleFailed(whisper, channel, error);
    }
  }

  /** The F4 contract: notice and `finished` for an open room; a closed room gets neither. Never throws. */
  private settleFailed(whisper: ChannelMessage, channel: Channel, error: unknown): void {
    const logFailure = (action: string, cause: unknown): void => {
      tryGetLogger()?.error({ component: ROOM_RESPONDER_LOG_COMPONENT, action, result: 'failure',
        metadata: { channelId: channel.id, messageId: whisper.id,
          error: maskSecrets(cause instanceof Error ? cause.message : String(cause)).slice(0, LOG_ERROR_CAUSE_MAX_CHARS) } });
    };
    // The notice and `finished` land together (F22). When that write (or the
    // closed-room check before it) fails, the state stays `running`, so the
    // next start still tells the user the reply was cut off instead of ending
    // it with no trace.
    try {
      if (this.deps.isChannelClosed(channel.id)) {
        logFailure('user-whisper-reply-closed', error);
        return;
      }
      this.deps.notices.reportFailure(channel.id, whisper.whisper?.recipientId ?? whisper.authorId, error,
        { timedOut: false, action: 'turn-start-failed', scope: 'user_whisper',
          withinTransaction: () => this.deps.userWhisperReplies.finish(whisper.id) });
    } catch (noticeError) {
      logFailure('user-whisper-reply-notice-failed', noticeError);
    }
  }
}
