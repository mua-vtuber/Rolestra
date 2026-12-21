/**
 * InviteMembers — invites registered AIs into an open chat room (spec
 * 2026-10-20 7-6). Same Radix Dialog shape as `CreateRoom.tsx`, sharing its
 * `ParticipantPicker`.
 *
 * The candidates are the registered AIs (`useMembers`) that have no snapshot
 * in this room yet (`room:get-members`). One whose name matches a room
 * snapshot name (deleted AIs included, `isRoomMemberNameTaken`) is shown
 * disabled with the reason instead of failing after it is chosen. A failed
 * read of either list is shown as an error with its cause — never as an
 * empty list. A refusal from main (`room_invite_rejected:<code>`) reads as
 * that code's sentence; any other failure keeps the dialog and its choice.
 * After an `already_member` or `name_in_use` refusal the room's members are
 * read again, so the candidate list matches the room the refusal saw.
 * An AI whose name equals the user's name (the one the AIs see) is shown
 * disabled too ("내 이름과 같아요", spec 2026-10-22 user-nickname 8-5); main
 * refuses it with `name_in_use` should the screen not know the name yet.
 */
import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';

import { notifyChannelsChanged } from '../../hooks/channel-invalidation-bus';
import { useMembers } from '../../hooks/use-members';
import { useUserDisplayName } from '../../hooks/use-user-display-name';
import { invoke } from '../../ipc/invoke';
import {
  isRoomMemberNameTaken, roomInviteRejectionOf, type RoomInviteRejectionCode,
} from '../../../shared/chat-room-invite-types';
import { CHAT_ROOM_MAX_PARTICIPANTS, type ChatRoomMember } from '../../../shared/chat-room-types';
import {
  ParticipantPicker, isParticipantChoiceValid, participantRequests,
  type ParticipantCandidate, type ParticipantDraft,
} from './ParticipantPicker';
import { roomControlErrorKey } from './room-control-errors';

export interface InviteMembersProps {
  open: boolean;
  channelId: string;
  onOpenChange: (open: boolean) => void;
}

type RoomMembersState =
  | { status: 'loading' }
  | { status: 'failed'; cause: string }
  | { status: 'ready'; members: ChatRoomMember[] };

const LOADING: RoomMembersState = { status: 'loading' };

/** A refusal code from main, a room-control rejection key, or `unknown`. */
type InviteFailure = RoomInviteRejectionCode | { controlKey: string } | 'unknown';

function causeOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function failureText(t: TFunction, failure: InviteFailure): string {
  if (typeof failure === 'object') return t(failure.controlKey);
  switch (failure) {
    case 'room_not_found': return t('rooms.invite.rejected.room_not_found');
    case 'room_archived': return t('rooms.invite.rejected.room_archived');
    case 'already_member': return t('rooms.invite.rejected.already_member');
    case 'provider_unavailable': return t('rooms.invite.rejected.provider_unavailable');
    case 'name_in_use': return t('rooms.invite.rejected.name_in_use');
    case 'too_many': return t('rooms.invite.rejected.too_many', { max: CHAT_ROOM_MAX_PARTICIPANTS });
    case 'unknown': return t('rooms.invite.failed');
  }
}

/** Refusals that mean the room's member list changed since it was read. */
const STALE_MEMBER_REFUSALS: ReadonlySet<InviteFailure> = new Set(['already_member', 'name_in_use']);

/**
 * Reads the room's member snapshots while the dialog is open, again whenever
 * `readCount` changes. A result is kept with the room and read it belongs
 * to, so another room — or a newer read — shows as loading until its own
 * answer arrives.
 */
function useRoomMembers(open: boolean, channelId: string, readCount: number): RoomMembersState {
  const [loaded, setLoaded] = useState<
    { channelId: string; readCount: number; state: RoomMembersState } | null
  >(null);
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    invoke('room:get-members', { channelId }).then(
      ({ members }) => {
        if (!cancelled) setLoaded({ channelId, readCount, state: { status: 'ready', members } });
      },
      (reason: unknown) => {
        if (!cancelled) setLoaded({ channelId, readCount, state: { status: 'failed', cause: causeOf(reason) } });
      },
    );
    return () => { cancelled = true; };
  }, [open, channelId, readCount]);
  return loaded !== null && loaded.channelId === channelId && loaded.readCount === readCount
    ? loaded.state : LOADING;
}

export function InviteMembers({ open, channelId, onOpenChange }: InviteMembersProps): ReactElement {
  const { t } = useTranslation();
  const { members: registered, error: registeredError } = useMembers();
  const [roomReadCount, setRoomReadCount] = useState(0);
  const room = useRoomMembers(open, channelId, roomReadCount);
  const userName = useUserDisplayName();
  const userModelName = userName.status === 'ready' ? userName.modelName : null;
  const [participants, setParticipants] = useState<Record<string, ParticipantDraft>>({});
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<InviteFailure | null>(null);
  const submitting = useRef(false);
  const invited = useRef(false);

  const candidates = useMemo<ParticipantCandidate[] | null>(() => {
    if (registered === null || room.status !== 'ready') return null;
    const inRoom = new Set(room.members.map((member) => member.providerId));
    const snapshotNames = room.members.map((member) => member.displayName);
    return registered.filter((member) => !inRoom.has(member.providerId)).map((member) => ({
      member,
      disabledReason: isRoomMemberNameTaken(member.displayName, snapshotNames) ? t('rooms.invite.nameInUse')
        : userModelName !== null && isRoomMemberNameTaken(member.displayName, [userModelName])
          ? t('rooms.invite.sameAsUser') : null,
    }));
  }, [registered, room, userModelName, t]);

  // Only AIs still offered and selectable are sent: a list refresh may drop one.
  const entries = useMemo(() => {
    const selectable = new Set((candidates ?? [])
      .filter((candidate) => candidate.disabledReason === null).map((candidate) => candidate.member.providerId));
    return Object.entries(participants).filter(([id]) => selectable.has(id));
  }, [candidates, participants]);
  const valid = isParticipantChoiceValid(entries);

  const submit = async (): Promise<void> => {
    if (!valid || submitting.current || invited.current) return;
    submitting.current = true;
    setPending(true);
    setFailure(null);
    try {
      await invoke('room:invite', { channelId, participants: participantRequests(entries) });
      invited.current = true;
      await notifyChannelsChanged();
      onOpenChange(false);
    } catch (reason) {
      const inviteRejection = roomInviteRejectionOf(reason);
      if (inviteRejection !== null) {
        setFailure(inviteRejection);
        if (STALE_MEMBER_REFUSALS.has(inviteRejection)) setRoomReadCount((count) => count + 1);
      } else {
        const controlKey = roomControlErrorKey('invite', reason);
        setFailure(controlKey !== null ? { controlKey } : 'unknown');
      }
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  const loadFailure = registeredError !== null && registered === null
    ? causeOf(registeredError) : room.status === 'failed' ? room.cause : null;

  const body = (): ReactElement => {
    if (loadFailure !== null) {
      return (
        <div data-testid="room-invite-load-failed" role="alert" className="text-sm text-danger-text">
          <p>{t('rooms.invite.loadFailed')}</p>
          <p className="mt-1 text-xs">{loadFailure}</p>
        </div>
      );
    }
    if (registered === null || candidates === null) {
      return <p data-testid="room-invite-loading" className="text-xs text-fg-muted">{t('rooms.loading')}</p>;
    }
    if (registered.length === 0) {
      return <p data-testid="room-invite-no-members" className="text-xs text-fg-muted">{t('rooms.noMembers')}</p>;
    }
    if (candidates.length === 0) {
      return (
        <p data-testid="room-invite-none-available" className="text-xs text-fg-muted">
          {t('rooms.invite.noneAvailable')}
        </p>
      );
    }
    return <ParticipantPicker testIdPrefix="room-invite" disabled={pending} value={participants}
      onChange={setParticipants} candidates={candidates} />;
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content data-testid="room-invite-dialog" data-channel-id={channelId}
          className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-panel border border-border bg-canvas p-5 text-fg shadow-panel">
          <Dialog.Title className="font-display text-base font-semibold">{t('rooms.invite.title')}</Dialog.Title>
          <Dialog.Description className="mt-2 text-xs text-fg-muted">{t('rooms.invite.hint')}</Dialog.Description>
          <fieldset className="mt-4 space-y-3" disabled={pending}>
            <legend className="mb-2 text-sm font-semibold">{t('rooms.participants')}</legend>
            {body()}
          </fieldset>
          {failure !== null ? (
            <p data-testid="room-invite-error" role="alert" className="mt-3 text-sm text-danger-text">
              {failureText(t, failure)}
            </p>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" disabled={pending} onClick={() => onOpenChange(false)}
              className="rounded-panel px-3 py-2 text-sm">{t('rooms.cancel')}</button>
            <button type="button" data-testid="room-invite-submit" disabled={!valid || pending}
              onClick={() => { void submit(); }}
              className="rounded-panel bg-brand px-3 py-2 text-sm text-white disabled:opacity-40">
              {t('rooms.invite.submit')}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
