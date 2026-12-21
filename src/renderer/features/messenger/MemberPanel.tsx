import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import { Card, CardBody, CardHeader } from '../../components/primitives';
import { useActiveChannel } from '../../hooks/use-active-channel';
import { useChannelMembers } from '../../hooks/use-channel-members';
import { useGlobalChannelLists } from '../../hooks/use-global-channel-lists';
import { useRoomVotes } from '../../hooks/use-room-votes';
import { useAppViewStore } from '../../stores/app-view-store';
import { requestSettingsTab } from '../settings/settings-tab-route';
import { InviteMembers } from '../rooms/InviteMembers';
import { VotePanel } from '../votes/VotePanel';
import { MemberRow } from './MemberRow';
import { deriveRoomVoteFlags } from './room-control-state';
import { UserMemberRow } from './UserMemberRow';

export interface MemberPanelProps {
  className?: string;
}

export function MemberPanel({ className }: MemberPanelProps): ReactElement {
  const { t } = useTranslation();
  const { available, authoritative } = useGlobalChannelLists();
  const { activeChannelId } = useActiveChannel(null, authoritative);
  const activeChannel = available.find((channel) => channel.id === activeChannelId) ?? null;
  const memberChannels = activeChannel === null && authoritative === null ? null : available;
  const { members, loading, error } = useChannelMembers(activeChannelId, memberChannels);
  const { votes } = useRoomVotes(activeChannel?.isChatRoom ? activeChannel.id : null);
  const { votePendingForUser } = deriveRoomVoteFlags(votes);
  // The invite dialog belongs to one room: switching rooms drops it with the key below.
  const [inviteFor, setInviteFor] = useState<string | null>(null);
  const canInvite = activeChannel !== null && activeChannel.isChatRoom === true && !activeChannel.readOnly;
  const setView = useAppViewStore((state) => state.setView);
  const openNicknameSettings = (): void => {
    requestSettingsTab('general');
    setView('settings');
  };

  return (
    <div data-testid="member-panel" data-channel-id={activeChannelId ?? ''}
      className={`flex h-full min-h-0 flex-col gap-3 p-3 ${className ?? ''}`}>
      <Card data-testid="member-panel-participants" className="flex flex-col">
        <CardHeader heading={members === null
          ? t('messenger.memberPanel.participantsTitle')
          // The user is a participant too (spec 2026-10-22 user-nickname 8-4).
          : t('messenger.memberPanel.participantsTitleCount', { count: members.length + 1 })}
          action={canInvite ? (
            <button type="button" data-testid="member-panel-invite" onClick={() => setInviteFor(activeChannel.id)}
              className="text-xs text-brand-text hover:underline">
              {t('rooms.invite.open')}
            </button>
          ) : undefined} />
        <CardBody>
          {activeChannelId === null ? (
            <p data-testid="member-panel-no-channel" className="text-sm text-fg-muted">
              {t('messenger.memberPanel.noActiveChannel')}
            </p>
          ) : error ? (
            <p data-testid="member-panel-error" role="alert" className="text-sm text-danger-text">
              {t('messenger.memberPanel.error')}
            </p>
          ) : members === null && loading ? (
            <p data-testid="member-panel-loading" className="text-sm text-fg-muted">
              {t('messenger.memberPanel.loading')}
            </p>
          ) : members === null ? (
            <p data-testid="member-panel-empty" className="text-sm text-fg-muted">
              {t('messenger.memberPanel.empty')}
            </p>
          ) : (
            // The user's row leads a loaded list, even one with no AI.
            <>
              <ul data-testid="member-panel-list" className="flex flex-col gap-2">
                <UserMemberRow
                  channelId={activeChannel?.isChatRoom ? activeChannel.id : null}
                  archived={activeChannel?.readOnly ?? false}
                  votePendingForUser={votePendingForUser}
                  onSetNickname={openNicknameSettings}
                />
                {members.map((member) => <MemberRow key={member.providerId} member={member} />)}
              </ul>
              {members.length === 0 ? (
                <p data-testid="member-panel-empty" className="mt-2 text-sm text-fg-muted">
                  {t('messenger.memberPanel.empty')}
                </p>
              ) : null}
            </>
          )}
        </CardBody>
      </Card>
      {canInvite && inviteFor === activeChannel.id ? (
        <InviteMembers key={activeChannel.id} open channelId={activeChannel.id}
          onOpenChange={(open) => { if (!open) setInviteFor(null); }} />
      ) : null}
      {activeChannel && activeChannel.isChatRoom ? (
        <VotePanel key={activeChannel.id} channelId={activeChannel.id} readOnly={activeChannel.readOnly} />
      ) : null}
    </div>
  );
}
