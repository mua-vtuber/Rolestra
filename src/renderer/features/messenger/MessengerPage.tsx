/**
 * MessengerPage — the 채팅 view (spec 2026-10-01-messenger-redesign.md R2/R3):
 * the chat list column next to the open conversation. The room create dialog
 * lives here so both the chat list's + button and the thread's "대화방이
 * 없어요" button open it (spec 2026-10-08 F1).
 */
import { useCallback, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { ChatListColumn } from '../chat-list/ChatListColumn';
import { CreateRoom } from '../rooms/CreateRoom';
import { useGlobalChannelLists } from '../../hooks/use-global-channel-lists';
import { useActiveChannelStore } from '../../stores/active-channel-store';
import { Thread } from './Thread';

export interface MessengerPageProps {
  /** Opens the message search across every conversation with this query. */
  onSearchMessages: (query: string) => void;
  className?: string;
}

export function MessengerPage({ onSearchMessages, className }: MessengerPageProps): ReactElement {
  const { t } = useTranslation();
  const { available } = useGlobalChannelLists();
  const activeChannelId = useActiveChannelStore((state) => state.globalChannelId);
  const selectChannelByUser = useActiveChannelStore((state) => state.selectChannelByUser);
  const [createOpen, setCreateOpen] = useState(false);
  const openCreateRoom = useCallback((): void => setCreateOpen(true), []);

  return (
    <div data-testid="messenger-page" data-empty="false"
      className={`flex h-full min-h-0 min-w-0 flex-1 ${className ?? ''}`}>
      <ChatListColumn channels={available} activeChannelId={activeChannelId} onSelectChannel={selectChannelByUser}
        onSearchMessages={onSearchMessages} onCreateRoom={openCreateRoom} />
      <section data-testid="messenger-thread" aria-label={t('messenger.pane.thread')}
        className="flex min-h-0 min-w-0 flex-1">
        <Thread onCreateRoom={openCreateRoom} />
      </section>
      {createOpen ? <CreateRoom open onOpenChange={setCreateOpen} onCreated={selectChannelByUser} /> : null}
    </div>
  );
}
