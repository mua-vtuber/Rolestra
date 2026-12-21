import * as Popover from '@radix-ui/react-popover';
import { useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { channelHasActivity, useChatActivityStore } from '../../stores/chat-activity-store';
import { roomAutoRunStateOf, useRoomAutoRunStore } from '../../stores/room-auto-run-store';
import { useRoomStateStore } from '../../stores/room-state-store';
import { DEFAULT_ROOM_CONTROL_STATE } from '../messenger/room-control-state';
import { RoomMenuContent, roomMenuItems } from '../messenger/RoomMenu';
import { RoomOptionsDialog } from '../messenger/RoomOptionsDialog';
import { InviteMembers } from '../rooms/InviteMembers';
import { RoomControls } from '../rooms/RoomControls';
import { OpenVoteDialog } from '../votes/OpenVoteDialog';
import type { Channel } from '../../../shared/channel-types';

interface ChatListContextMenuProps {
  channel: Channel;
  target: { x: number; y: number; trigger: HTMLButtonElement; open: boolean };
  onOpenChange: (open: boolean) => void;
}

/** Actions keep the clicked channel separate from the currently selected conversation. */
export function ChatListContextMenu({ channel, target, onOpenChange }: ChatListContextMenuProps): ReactElement {
  const { t } = useTranslation();
  const [action, setAction] = useState<'vote' | 'invite' | 'options' | 'archive' | 'delete' | null>(null);
  const roomControl = useRoomStateStore((state) => state.rooms[channel.id]) ?? DEFAULT_ROOM_CONTROL_STATE;
  const autoRunEntry = useRoomAutoRunStore((state) => state.byRoom[channel.id]);
  const roundActive = useChatActivityStore(
    (state) => Boolean(state.activeRounds[channel.id]) || channelHasActivity(state, channel.id),
  );
  const restoreFocusOnClose = useRef(false);
  const { x, y, trigger, open } = target;
  const anchor = useMemo(() => ({ current: {
    getBoundingClientRect: () => new DOMRect(x, y, 0, 0),
  } }), [x, y]);
  const closeAction = (next: boolean): void => {
    if (!next) {
      setAction(null);
      // Wait for the dialog's focus trap to unmount before returning to the row.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) trigger.focus();
      });
    }
  };
  const items = roomMenuItems(t, channel, {
    onOpenVote: () => setAction('vote'),
    onInvite: () => setAction('invite'),
    onOpenOptions: () => setAction('options'),
    onArchiveRoom: () => setAction('archive'),
    onDeleteRoom: () => setAction('delete'),
  });
  const canOpenVote = channel.isChatRoom && !channel.readOnly;
  const canInvite = channel.isChatRoom && !channel.readOnly;
  const canOpenOptions = channel.isChatRoom && !channel.readOnly;
  const canConfirmRoomAction = channel.isChatRoom && (
    (action === 'archive' && !channel.readOnly) || (action === 'delete' && channel.readOnly)
  );

  return (
    <>
      <Popover.Root open={open && items.length > 0} onOpenChange={onOpenChange}>
        <Popover.Anchor virtualRef={anchor} />
        <RoomMenuContent items={items} align="start"
          onSelect={(item) => { onOpenChange(false); item.run(); }}
          onEscapeKeyDown={() => { restoreFocusOnClose.current = true; }}
          onInteractOutside={() => { restoreFocusOnClose.current = false; }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (restoreFocusOnClose.current && action === null) trigger.focus();
            restoreFocusOnClose.current = false;
          }} />
      </Popover.Root>
      {action === 'vote' && canOpenVote ? (
        <OpenVoteDialog open channelId={channel.id} onOpenChange={closeAction} />
      ) : null}
      {action === 'invite' && canInvite ? (
        <InviteMembers open channelId={channel.id} onOpenChange={closeAction} />
      ) : null}
      {action === 'options' && canOpenOptions ? (
        <RoomOptionsDialog
          open
          channelId={channel.id}
          inputs={{
            room: roomControl,
            archived: channel.readOnly,
            autoRun: roomAutoRunStateOf(autoRunEntry ? { [channel.id]: autoRunEntry } : {}, channel.id),
            roundActive,
            votePendingForUser: false,
            voteRunning: false,
            hasModelContext: autoRunEntry?.hasModelContext ?? false,
          }}
          onOpenChange={closeAction}
        />
      ) : null}
      {canConfirmRoomAction ? (
        <RoomControls open channelId={channel.id} readOnly={action === 'delete'} onOpenChange={closeAction} />
      ) : null}
    </>
  );
}
