/**
 * Live stream visibility filter (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §3-4).
 *
 * Applies the exact same screen-viewer rule as SQL (`isRowVisibleTo` and
 * `projectRowForViewer` from `message-visibility.ts`) so hidden-whisper rooms
 * never leak AI-to-AI whispers, hidden notices, or AI whisper writing signals
 * over live streams.
 */
import type { Message as ChannelMessage, MessageViewer } from '../../shared/message-types';
import type { StreamChatActivityPayload } from '../../shared/stream-events';
import { isRowVisibleTo, projectRowForViewer } from '../channels/message-visibility';

export function filterChannelMessageForScreen(
  viewer: MessageViewer,
  message: ChannelMessage,
): ChannelMessage | null {
  const visible = isRowVisibleTo(viewer, {
    role: message.role,
    authorKind: message.authorKind,
    authorId: message.authorId,
    visibility: message.visibility ?? 'public',
    whisperRecipientKind: message.whisper?.recipientKind ?? null,
    content: message.content,
    meta: message.meta,
  });
  if (!visible) return null;
  return projectRowForViewer(viewer, message);
}

export function shouldEmitActivity(
  viewer: MessageViewer,
  payload: StreamChatActivityPayload,
): boolean {
  if (payload.phase === 'idle') return true;
  if (viewer.kind === 'user-player' && payload.kind === 'whisper') return false;
  return true;
}
