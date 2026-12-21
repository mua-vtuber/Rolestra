/**
 * RoomHeader — the top of an open conversation (spec
 * 2026-10-01-messenger-redesign.md R3-1).
 *
 * - Bubbles: overlapping participant avatars, the name, and "이름들 · AI N명".
 * - Log: `> 이름` and "참가자: …", no avatars.
 * - The ⋯ menu sits beside the title. The right side holds the observer
 *   marker, in-room search, and the room-info drawer toggle at the edge.
 *
 * Mounted with `key={channel.id}`, so an open vote draft, confirm
 * dialog or search closes when the user switches conversations.
 */
import type { ReactElement } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Avatar } from '../../components/members/Avatar';
import { LineIcon } from '../../components/shell/LineIcon';
import { channelHasActivity, useChatActivityStore } from '../../stores/chat-activity-store';
import { roomAutoRunStateOf, useRoomAutoRunStore } from '../../stores/room-auto-run-store';
import { useRoomStateStore } from '../../stores/room-state-store';
import { useTheme } from '../../theme/use-theme';
import { InviteMembers } from '../rooms/InviteMembers';
import { RoomControls } from '../rooms/RoomControls';
import { OpenVoteDialog } from '../votes/OpenVoteDialog';
import { MessageSearchView } from '../search/MessageSearchView';
import type { Channel } from '../../../shared/channel-types';
import type { MemberView } from '../../../shared/member-profile-types';
import {
  DEFAULT_ROOM_CONTROL_STATE,
  screenViewerKindForRoom,
  type RoomControlInputs,
} from './room-control-state';
import { RoomMenu } from './RoomMenu';
import { RoomOptionsDialog } from './RoomOptionsDialog';
import { RoomProgressControls } from './RoomProgressControls';
import { SeatToggle } from './SeatToggle';
import { WhisperHideToggle } from './WhisperHideToggle';

/** Most avatars the bubble header stacks. */
const HEADER_AVATAR_MAX = 3;
// Matches the h-8 / w-8 (32px) boxes of the stack.
const HEADER_AVATAR_SIZE = 32;

export interface RoomHeaderProps {
  channel: Channel;
  title: string;
  /** The channel's members (room snapshot order); null while loading. */
  members: MemberView[] | null;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  /** Jump to a message found by the in-room search. */
  onNavigate: (channelId: string) => void;
  votePendingForUser?: boolean;
  voteRunning?: boolean;
  onGoToVote?: () => void;
}

export function RoomHeader({
  channel, title, members, drawerOpen, onToggleDrawer, onNavigate,
  votePendingForUser = false, voteRunning = false, onGoToVote,
}: RoomHeaderProps): ReactElement {
  const { t } = useTranslation();
  const { token } = useTheme();
  const [voteOpen, setVoteOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [roomAction, setRoomAction] = useState<'archive' | 'delete' | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const roomControl = useRoomStateStore((state) => state.rooms[channel.id]) ?? DEFAULT_ROOM_CONTROL_STATE;
  const autoRunEntry = useRoomAutoRunStore((state) => state.byRoom[channel.id]);
  const autoRun = roomAutoRunStateOf(
    autoRunEntry ? { [channel.id]: autoRunEntry } : {},
    channel.id,
  );
  const hasModelContext = autoRunEntry?.hasModelContext ?? false;
  const roundActive = useChatActivityStore(
    (state) => Boolean(state.activeRounds[channel.id]) || channelHasActivity(state, channel.id),
  );
  const logLayout = token.messageLayout === 'log';
  const group = channel.isChatRoom === true;
  const names = (members ?? []).map((member) => member.displayName).join(', ');
  const subtitle = members === null ? '' : logLayout
    ? t('room.header.participants', { names })
    : t('room.header.members', { names, count: members.length });
  const canOpenVote = group && !channel.readOnly;
  const canInvite = group && !channel.readOnly;
  const canOpenOptions = group && !channel.readOnly;
  const viewerKind = screenViewerKindForRoom(roomControl, channel.readOnly);
  const controlInputs: RoomControlInputs = {
    room: roomControl,
    archived: channel.readOnly,
    autoRun,
    roundActive,
    votePendingForUser,
    voteRunning,
    hasModelContext,
  };

  return (
    <header data-testid="room-header"
      className="flex shrink-0 flex-col border-b border-border-soft [background:var(--color-topbar-bg)]">
      <div className="flex h-16 items-center gap-3.5 px-5">
        {logLayout ? null : (
          <span data-testid="room-header-avatars" className="flex shrink-0">
            {(members ?? []).slice(0, HEADER_AVATAR_MAX).map((member, index) => (
              <span key={member.providerId} className={index === 0 ? '' : '-ml-2'}>
                <Avatar providerId={member.providerId} displayName={member.displayName}
                  avatarKind={member.avatarKind} avatarData={member.avatarData}
                  size={HEADER_AVATAR_SIZE} shape={token.avatarShape} />
              </span>
            ))}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1">
            <h2 data-testid="room-title" className="truncate font-display text-room-title font-bold text-fg">
              {token.titlePrefix}{title}
            </h2>
            <RoomMenu channel={channel} actions={{
              onOpenVote: canOpenVote ? () => setVoteOpen(true) : undefined,
              onInvite: canInvite ? () => setInviteOpen(true) : undefined,
              onOpenOptions: canOpenOptions ? () => setOptionsOpen(true) : undefined,
              onArchiveRoom: channel.isChatRoom ? () => setRoomAction('archive') : undefined,
              onDeleteRoom: channel.isChatRoom ? () => setRoomAction('delete') : undefined,
            }} />
          </div>
          <div data-testid="room-subtitle" className="truncate text-meta text-fg-muted">{subtitle}</div>
        </div>
        {group ? (
          viewerKind === 'user-player' ? (
            logLayout ? (
              <span data-testid="thread-whisper-hidden-notice" title={t('room.whisperHide.tooltip')}
                className="shrink-0 text-meta text-whisper-fg">
                {t('room.header.whispersHiddenLog')}
              </span>
            ) : (
              <span data-testid="thread-whisper-hidden-notice" title={t('room.whisperHide.tooltip')}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 border border-whisper-border px-2.5 text-meta text-whisper-fg [clip-path:var(--clip-control)]">
                <LineIcon name="eyeOff" size={14} stroke={2} />
                {t('room.header.whispersHidden')}
              </span>
            )
          ) : logLayout ? (
            <span data-testid="thread-whisper-observer-notice" title={t('messenger.whisper.observerNotice')}
              className="shrink-0 text-meta text-whisper-fg">
              {t('room.header.observingLog')}
            </span>
          ) : (
            <span data-testid="thread-whisper-observer-notice" title={t('messenger.whisper.observerNotice')}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 border border-whisper-border px-2.5 text-meta text-whisper-fg [clip-path:var(--clip-control)]">
              <LineIcon name="eye" size={14} stroke={2} />
              {t('room.header.observing')}
            </span>
          )
        ) : null}
        <button type="button" data-testid="room-search-open" aria-label={t('room.header.search')}
          onClick={() => setSearchOpen(true)}
          className="flex h-10 w-10 shrink-0 items-center justify-center text-fg-muted hover:text-fg">
          <LineIcon name="search" size={18} stroke={2} />
        </button>
        <button type="button" data-testid="room-info-toggle" aria-label={t('room.header.info')}
          aria-expanded={drawerOpen} onClick={onToggleDrawer}
          className={`flex h-10 w-10 shrink-0 items-center justify-center hover:text-fg ${drawerOpen ? 'text-brand-text' : 'text-fg-muted'}`}>
          <LineIcon name="panel" size={18} stroke={2} />
        </button>
      </div>
      {group ? (
        <div data-testid="room-controls-bar"
          className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border-soft px-5 py-1.5">
          <WhisperHideToggle channelId={channel.id} inputs={controlInputs} />
          <SeatToggle channelId={channel.id} inputs={controlInputs} onGoToVote={onGoToVote} />
          <RoomProgressControls channelId={channel.id} inputs={controlInputs} />
        </div>
      ) : null}
      {canOpenVote && voteOpen ? (
        <OpenVoteDialog open channelId={channel.id} onOpenChange={setVoteOpen} />
      ) : null}
      {canInvite && inviteOpen ? (
        <InviteMembers open channelId={channel.id} onOpenChange={setInviteOpen} />
      ) : null}
      {canOpenOptions && optionsOpen ? (
        <RoomOptionsDialog open channelId={channel.id} inputs={controlInputs} onOpenChange={setOptionsOpen} />
      ) : null}
      {channel.isChatRoom ? (
        <RoomControls channelId={channel.id} readOnly={channel.readOnly}
          open={roomAction === (channel.readOnly ? 'delete' : 'archive')}
          onOpenChange={(open) => { if (!open) setRoomAction(null); }} />
      ) : null}
      <MessageSearchView open={searchOpen} onOpenChange={setSearchOpen}
        scope={{ kind: 'channel', channelId: channel.id, channelName: title }}
        onNavigate={(channelId) => onNavigate(channelId)} />
    </header>
  );
}
