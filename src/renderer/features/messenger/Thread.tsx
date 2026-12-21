/**
 * Thread — the open conversation (spec 2026-10-01-messenger-redesign.md R3):
 * header, the message list in the theme's layout (bubbles or log), the
 * writing indicator, the composer, and the room-info drawer (members and
 * votes) — closed by default; open/closed is kept only in screen
 * state.
 *
 * Read marker (R4-3): while the window is visible, every time the newest
 * stored message of the open conversation changes it is sent to
 * `channel:mark-read`, and the chat list row drops to 0 unread.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { notifyError } from '../../components/ErrorBoundary';
import { notifyChannelsChanged } from '../../hooks/channel-invalidation-bus';
import { useActiveChannel } from '../../hooks/use-active-channel';
import { useChannelMembers } from '../../hooks/use-channel-members';
import { isPendingMessageId, useChannelMessages } from '../../hooks/use-channel-messages';
import { useRoomViewerRefresh } from '../../hooks/use-room-viewer-refresh';
import { markChannelRead } from '../../hooks/use-channel-summaries-sync';
import { useDocumentVisible } from '../../hooks/use-document-visible';
import { useGlobalChannelLists } from '../../hooks/use-global-channel-lists';
import { useRoomVotes } from '../../hooks/use-room-votes';
import { useActiveChannelStore } from '../../stores/active-channel-store';
import { useChannelSummaryStore } from '../../stores/channel-summary-store';
import { useDefaultRoomStore } from '../../stores/default-room-store';
import { useRoomAutoRunStore } from '../../stores/room-auto-run-store';
import { useRoomStateStore } from '../../stores/room-state-store';
import { useWhisperDraftStore } from '../../stores/whisper-draft-store';
import { useTheme } from '../../theme/use-theme';
import { conversationLabel } from '../chat-list/chat-list-model';
import { isActiveConversation } from '../chat-list/landing-conversation';
import type { Channel } from '../../../shared/channel-types';
import { ChatActivityIndicator } from './ChatActivityIndicator';
import { Composer } from './Composer';
import { MemberPanel } from './MemberPanel';
import type { MessageSpeaker } from './Message';
import { renderMessageList } from './MessageList';
import { PassTurnButton } from './PassTurnButton';
import { deriveRoomVoteFlags } from './room-control-state';
import { RoomHeader } from './RoomHeader';
import type { WhisperCandidatesState } from './whisper-input';
import type { WhisperReplyTarget } from './WhisperReplyButton';

export interface ThreadProps {
  /** Opens the room create dialog (the "대화방이 없어요" button). */
  onCreateRoom: () => void;
  className?: string;
}

function isGroup(channel: Channel): boolean {
  return channel.isChatRoom === true;
}

export function Thread({ onCreateRoom, className }: ThreadProps): ReactElement {
  const { t, i18n } = useTranslation();
  const { token } = useTheme();
  const { available, authoritative, loadError } = useGlobalChannelLists();
  const defaultRoomStatus = useDefaultRoomStore((state) => state.status);
  const { activeChannelId } = useActiveChannel(null, authoritative);
  const selectChannelByUser = useActiveChannelStore((state) => state.selectChannelByUser);
  const activeChannel = available.find((channel) => channel.id === activeChannelId) ?? null;
  const memberChannels = activeChannel === null && authoritative === null ? null : available;
  const { members, error: membersError, membersChannelId } = useChannelMembers(activeChannelId, memberChannels);
  const { messages, loading, error, refresh, loadOlder, hasOlder, loadingOlder } = useChannelMessages(activeChannelId);
  useRoomViewerRefresh(activeChannelId, refresh);
  const activeRoomControl = useRoomStateStore((state) =>
    activeChannelId !== null ? state.rooms[activeChannelId] ?? null : null);
  const { votes: roomVotes } = useRoomVotes(activeChannel?.isChatRoom ? activeChannel.id : null);
  const { voteRunning, votePendingForUser } = useMemo(() => deriveRoomVoteFlags(roomVotes), [roomVotes]);
  useEffect(() => {
    if (activeChannel?.isChatRoom) {
      void useRoomAutoRunStore.getState().load(activeChannel.id);
    }
  }, [activeChannel?.id, activeChannel?.isChatRoom]);
  const summary = useChannelSummaryStore((state) =>
    state.summaries?.find((item) => item.channelId === activeChannelId) ?? null);
  const visible = useDocumentVisible();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const messageListRef = useRef<HTMLDivElement>(null);
  const followLatestRef = useRef(true);
  const viewportSizeRef = useRef({ width: 0, height: 0 });

  useLayoutEffect(() => {
    followLatestRef.current = true;
    const list = messageListRef.current;
    if (list === null) return;
    viewportSizeRef.current = { width: list.clientWidth, height: list.clientHeight };
    if (typeof ResizeObserver === 'undefined') return;
    // Composer/window size changes can hide the newest row without adding a message.
    const observer = new ResizeObserver(() => {
      if (followLatestRef.current) list.scrollTop = list.scrollHeight;
      viewportSizeRef.current = { width: list.clientWidth, height: list.clientHeight };
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeChannel?.id]);

  useLayoutEffect(() => {
    const list = messageListRef.current;
    // Use the position remembered before rows grew, including replies taller
    // than the viewport. Reading the new distance here would stop following.
    if (list !== null && followLatestRef.current) list.scrollTop = list.scrollHeight;
  }, [activeChannel?.id, messages, token.messageLayout, drawerOpen]);

  const speakers = useMemo(() => new Map<string, MessageSpeaker>((members ?? []).map(
    (member, seat) => [member.providerId, { name: member.displayName, seat, profile: member }])), [members]);
  const nameByProvider = useMemo(() => new Map([...speakers].map(
    ([providerId, speaker]) => [providerId, speaker.name] as const)), [speakers]);
  // Whisper input is for open chat rooms only (spec 2026-10-18 10-1). Members
  // still read for another room (right after a switch) count as loading, and
  // a failed read keeps its cause; both block a leading "@" in the composer.
  const roomOpen = activeChannel?.isChatRoom === true && !activeChannel.readOnly;
  const isSpectator = activeRoomControl?.userSeat === 'spectator';
  const whisperCandidates = useMemo<WhisperCandidatesState | null>(() => {
    if (!roomOpen || isSpectator) return null;
    if (membersChannelId !== activeChannelId) return { status: 'loading' };
    if (members !== null) {
      return { status: 'ready', candidates: members.map((member) => (
        { providerId: member.providerId, displayName: member.displayName })) };
    }
    if (membersError !== null) return { status: 'failed', cause: membersError.message };
    return { status: 'loading' };
  }, [roomOpen, isSpectator, membersChannelId, activeChannelId, members, membersError]);

  // The "reply" button (spec 2026-10-18 10-2) shows only in an open room
  // whose member read for this room has arrived and still lists that AI.
  const replyTo = useWhisperDraftStore((state) => state.replyTo);
  const whisperReply = useMemo<WhisperReplyTarget | null>(() => {
    if (!roomOpen || isSpectator || activeChannelId === null || membersChannelId !== activeChannelId || members === null) return null;
    const inRoom = new Set(members.map((member) => member.providerId));
    const channelId = activeChannelId;
    return {
      canReplyTo: (providerId) => inRoom.has(providerId),
      reply: (providerId) => replyTo(channelId, providerId),
    };
  }, [roomOpen, isSpectator, activeChannelId, membersChannelId, members, replyTo]);

  const newestStoredId = useMemo(() => {
    const stored = (messages ?? []).filter((message) =>
      message.channelId === activeChannelId && !isPendingMessageId(message.id));
    return stored[stored.length - 1]?.id ?? null;
  }, [messages, activeChannelId]);

  useEffect(() => {
    if (activeChannelId === null || newestStoredId === null || !visible) return;
    markChannelRead(activeChannelId, newestStoredId).catch((reason: unknown) => {
      notifyError(t('chatList.markReadFailed', { message: reason instanceof Error ? reason.message : String(reason) }));
    });
  }, [activeChannelId, newestStoredId, visible, t]);

  if (activeChannel === null) {
    // A failed list read leaves `authoritative` null and the landing rule
    // waiting, so the failure is shown here instead of "select a channel".
    if (loadError !== null) {
      return (
        <div data-testid="thread" data-empty="true"
          className={`flex h-full flex-1 items-center justify-center p-6 ${className ?? ''}`}>
          <div data-testid="thread-load-error" role="alert"
            className="flex flex-col items-center gap-1.5 text-center text-xs text-danger-text">
            <span>{t('messenger.emptyState.loadFailed', { message: loadError.message })}</span>
            <button type="button" data-testid="thread-load-retry" onClick={() => { void notifyChannelsChanged(); }}
              className="font-semibold underline-offset-2 hover:underline">
              {t('messenger.emptyState.retry')}
            </button>
          </div>
        </div>
      );
    }
    // No active room (archived rooms still show under
    // the archive filter): offer to create a room (spec 2026-10-08 F1).
    if (authoritative !== null && !authoritative.some(isActiveConversation)) {
      return (
        <div data-testid="thread" data-empty="true"
          className={`flex h-full flex-1 items-center justify-center p-6 ${className ?? ''}`}>
          <div data-testid="thread-no-conversations" className="flex flex-col items-center gap-3 text-center">
            <h2 className="font-display text-room-title font-bold text-fg">
              {t('messenger.emptyState.noConversationsTitle')}
            </h2>
            <p className="text-sm text-fg-muted">
              {defaultRoomStatus === 'no_providers'
                ? t('messenger.emptyState.noConversationsNoAi')
                : t('messenger.emptyState.noConversationsBody')}
            </p>
            <button type="button" data-testid="thread-create-room" onClick={onCreateRoom}
              className="h-10 bg-brand px-4 text-sm font-semibold text-brand-fg [clip-path:var(--clip-control)]">
              {t('messenger.emptyState.createRoom')}
            </button>
          </div>
        </div>
      );
    }
    return (
      <div data-testid="thread" data-empty="true"
        className={`flex h-full flex-1 items-center justify-center p-6 ${className ?? ''}`}>
        <p data-testid="thread-empty-state" className="text-sm text-fg-muted">
          {t('messenger.emptyState.noActiveChannel')}
        </p>
      </div>
    );
  }

  const title = summary !== null ? conversationLabel(summary) : activeChannel.name;
  const messageRows = renderMessageList((messages ?? []).filter((m) => m.channelId === activeChannel.id),
    speakers, token.messageLayout, i18n.language, whisperReply);

  const handleGoToVote = (): void => {
    setDrawerOpen(true);
    setTimeout(() => {
      const target = document.querySelector<HTMLElement>('[data-testid="vote-ballot-form"], [data-testid="vote-panel"]');
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 50);
  };

  return (
    <div data-testid="thread" data-empty="false" data-channel-id={activeChannel.id}
      className={`flex h-full min-h-0 min-w-0 flex-1 ${className ?? ''}`}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
        <RoomHeader key={activeChannel.id} channel={activeChannel} title={title} members={members}
          drawerOpen={drawerOpen} onToggleDrawer={() => setDrawerOpen((open) => !open)}
          onNavigate={(channelId) => selectChannelByUser(channelId)}
          votePendingForUser={votePendingForUser} voteRunning={voteRunning} onGoToVote={handleGoToVote} />
        {activeChannel.isChatRoom && activeRoomControl?.seatError !== null && activeRoomControl?.seatError !== undefined ? (
          <p data-testid="room-seat-error-banner" role="alert"
            className="border-b border-border-soft px-5 py-2 text-xs text-danger-text">
            {t('rooms.list.seatError')}
          </p>
        ) : null}
        {activeChannel.isChatRoom && activeChannel.readOnly ? (
          <p data-testid="room-archived-notice" className="border-b border-border-soft px-5 py-2 text-xs text-fg-muted">
            {t('rooms.readOnly')}
          </p>
        ) : null}
        <div ref={messageListRef} data-testid="thread-message-list" data-layout={token.messageLayout}
          onScroll={(event) => {
            const list = event.currentTarget;
            // A resize can emit scroll before ResizeObserver restores the bottom.
            // That event is not the reader choosing to leave the latest message.
            const size = viewportSizeRef.current;
            if (list.clientWidth !== size.width || list.clientHeight !== size.height) return;
            followLatestRef.current = list.scrollHeight - list.clientHeight - list.scrollTop <= 48;
          }}
          className={`flex min-h-0 flex-1 flex-col overflow-y-auto px-7 pb-2 pt-4 ${token.messageLayout === 'log' ? 'gap-3.5' : 'gap-0'}`}>
          {hasOlder ? <button type="button" data-testid="chat-load-older" disabled={loadingOlder}
            onClick={() => { void loadOlder(); }}
            className="mb-3 self-center border border-border-soft px-3 py-1 text-xs text-fg-muted disabled:opacity-40 [clip-path:var(--clip-control)]">
            {loadingOlder ? t('rooms.loadingHistory') : t('rooms.olderMessages')}
          </button> : null}
          {error ? <p role="alert" className="text-xs text-danger-text">{t('messenger.thread.error')}</p> : null}
          {loading && messages === null ? (
            <p data-testid="thread-loading" className="text-xs text-fg-muted">{t('messenger.thread.loading')}</p>
          ) : messageRows.length === 0 ? (
            <p data-testid="thread-empty-messages" className="text-xs text-fg-muted">{t('messenger.thread.empty')}</p>
          ) : messageRows}
        </div>
        <ChatActivityIndicator key={`activity-${activeChannel.id}`} channelId={activeChannel.id} names={nameByProvider} />
        <Composer channelId={activeChannel.id} readOnly={activeChannel.readOnly}
          whisperCandidates={whisperCandidates}
          onSendSuccess={() => {
            followLatestRef.current = true;
            void refresh();
          }}
          actions={isGroup(activeChannel) && !activeChannel.readOnly
            ? <PassTurnButton key={`pass-${activeChannel.id}`} channelId={activeChannel.id} />
            : null} />
      </div>
      {drawerOpen ? (
        <aside data-testid="messenger-member-panel" aria-label={t('messenger.pane.memberPanel')}
          className="w-72 shrink-0 overflow-y-auto border-l border-border-soft [background:var(--color-panel-bg)]">
          <MemberPanel />
        </aside>
      ) : null}
    </div>
  );
}
