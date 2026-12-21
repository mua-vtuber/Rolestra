/**
 * Pub/sub hook for `stream:room-viewer-changed` (spec
 * `docs/specs/2026-12-10-participant-spectator-mode.md` §3-4).
 *
 * Allows message threads and search views to refetch when a room switches
 * between `observer` and `user-player` (whisper-hide toggle or archive)
 * without adding lines to `use-channel-messages.ts`.
 */
import { useEffect, useRef } from 'react';

type ViewerRefreshListener = (channelId: string) => void;

const listeners = new Set<ViewerRefreshListener>();

export function subscribeRoomViewerChanged(listener: ViewerRefreshListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyRoomViewerChanged(channelId: string): void {
  for (const listener of listeners) {
    try {
      listener(channelId);
    } catch {
      // Isolate individual subscribers.
    }
  }
}

export function useRoomViewerRefresh(
  channelId: string | null,
  onRefresh: () => void | Promise<void>,
): void {
  const refreshRef = useRef(onRefresh);

  useEffect(() => {
    refreshRef.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    if (channelId === null) return undefined;
    return subscribeRoomViewerChanged((changedChannelId) => {
      if (changedChannelId === channelId) {
        void refreshRef.current();
      }
    });
  }, [channelId]);
}
