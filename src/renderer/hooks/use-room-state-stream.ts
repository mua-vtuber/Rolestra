/**
 * App-root subscription to room seat, options, game-owner, auto-run and
 * viewer-changed stream events (spec `docs/specs/2026-12-10-participant-spectator-mode.md`
 * §3-4, §6-2, §6-3).
 *
 * Also refreshes `hasModelContext` on incoming channel messages only while a
 * room's cached `hasModelContext` is still `false` (once `true`, model-visible
 * rows are never deleted so no extra IPC is needed).
 */
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { notifyError } from '../components/ErrorBoundary';
import { useRoomAutoRunStore } from '../stores/room-auto-run-store';
import { useRoomStateStore } from '../stores/room-state-store';
import { reloadChannelSummaries } from './use-channel-summaries-sync';
import { notifyRoomViewerChanged } from './use-room-viewer-refresh';

export function useRoomStateStream(): void {
  const { t } = useTranslation();

  useEffect(() => {
    const onStream = typeof window !== 'undefined' ? window.arena?.onStream : undefined;
    if (!onStream) return undefined;

    const offSeat = onStream('stream:room-seat-changed', ({ channelId, seat }) => {
      useRoomStateStore.getState().setSeat(channelId, seat);
    });
    const offOptions = onStream('stream:room-options-changed', ({ channelId, options }) => {
      useRoomStateStore.getState().setOptions(channelId, options);
    });
    const offGameOwner = onStream('stream:room-game-owner-changed', ({ channelId, gameOwner }) => {
      useRoomStateStore.getState().setGameOwner(channelId, gameOwner);
    });
    const offAutoRun = onStream('stream:room-auto-run', ({ channelId, state, stopReason }) => {
      useRoomAutoRunStore.getState().set(channelId, state);
      if (stopReason === 'notice_write_failed') {
        notifyError(t('room.progress.rejected.notice_write_failed'));
      }
    });
    const offViewer = onStream('stream:room-viewer-changed', ({ channelId }) => {
      notifyRoomViewerChanged(channelId);
      try {
        reloadChannelSummaries();
      } catch {
        // Channel summaries sync may not be mounted in isolated hook tests.
      }
    });
    const offMessage = onStream('stream:channel-message', ({ message }) => {
      const entry = useRoomAutoRunStore.getState().byRoom[message.channelId];
      if (entry !== undefined && !entry.hasModelContext) {
        void useRoomAutoRunStore.getState().load(message.channelId);
      }
    });

    return () => {
      offSeat();
      offOptions();
      offGameOwner();
      offAutoRun();
      offViewer();
      offMessage();
    };
  }, [t]);
}
