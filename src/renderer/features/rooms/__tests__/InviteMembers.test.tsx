// @vitest-environment jsdom
/**
 * InviteMembers (spec 2026-10-20 7-6): the candidate list comes from the
 * registered AIs minus the room's snapshots, a name already used in the room
 * is shown disabled with its reason, a failed read is an error (never an
 * empty list), and each refusal code reads as its own sentence.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InviteMembers } from '../InviteMembers';
import { i18next } from '../../../i18n';
import ko from '../../../i18n/locales/ko.json';
import { notifyChannelsChanged } from '../../../hooks/channel-invalidation-bus';
import type { UseMembersResult } from '../../../hooks/use-members';
import {
  ROOM_INVITE_REJECTION_CODES, roomInviteRejectedMessage,
} from '../../../../shared/chat-room-invite-types';
import { CHAT_ROOM_MAX_PARTICIPANTS, type ChatRoomMember } from '../../../../shared/chat-room-types';
import type { MemberView, WorkStatus } from '../../../../shared/member-profile-types';

let membersResult: UseMembersResult;
vi.mock('../../../hooks/use-members', () => ({ useMembers: () => membersResult }));
vi.mock('../../../hooks/channel-invalidation-bus', () => ({ notifyChannelsChanged: vi.fn(async () => {}) }));

function view(providerId: string, displayName: string): MemberView {
  return {
    providerId, displayName, characterSheet: `Sheet of ${displayName}`, avatarKind: 'default', avatarData: null,
    statusOverride: null, updatedAt: 1, workStatus: 'online' as WorkStatus,
  };
}

function snap(providerId: string, displayName: string): ChatRoomMember {
  return {
    channelId: 'room', providerId, sortOrder: 0, displayName, personaSource: 'default',
    role: '', personality: '', expertise: '', legacyPersona: '', characterSheet: '', effectivePersona: '',
    invitedAt: null,
  } as ChatRoomMember;
}

function mockMembers(list: MemberView[]): void {
  membersResult = { members: list, loading: false, error: null, refresh: async () => {} };
}

let roomMembers: Promise<{ members: ChatRoomMember[] }>;
function mockRoomMembers(list: ChatRoomMember[]): void { roomMembers = Promise.resolve({ members: list }); }
function mockRoomMembersRejects(): void { roomMembers = Promise.reject(new Error('database locked')); }

const invokeInvite = vi.fn(async (_channel: string, _data: unknown) => ({ members: [] as ChatRoomMember[] }));

beforeEach(async () => {
  await i18next.changeLanguage('ko');
  invokeInvite.mockClear();
  vi.mocked(notifyChannelsChanged).mockClear();
  mockMembers([view('p1', 'Ann'), view('p3', 'Cid'), view('p4', ' BOB ')]);
  mockRoomMembers([snap('p1', 'Ann'), snap('gone', 'bob')]);
  vi.stubGlobal('arena', { platform: 'linux', onStream: () => () => {}, invoke: vi.fn(async (channel: string, data: unknown) => {
    switch (channel) {
      case 'room:get-members': return roomMembers;
      case 'room:invite': return invokeInvite(channel, data);
      default: throw new Error(`unexpected IPC: ${channel}`);
    }
  }) });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** Disabled directly or through a disabled fieldset. */
function isDisabled(element: HTMLElement): boolean { return element.matches(':disabled'); }

async function chooseAndSubmit(id: string, persona?: { custom: string }, onOpenChange = vi.fn()): Promise<void> {
  render(<InviteMembers open channelId="room" onOpenChange={onOpenChange} />);
  fireEvent.click(await screen.findByTestId(`room-invite-participant-${id}`));
  if (persona) {
    fireEvent.change(screen.getByTestId(`room-invite-persona-source-${id}`), { target: { value: 'custom' } });
    fireEvent.change(screen.getByTestId(`room-invite-persona-text-${id}`), { target: { value: persona.custom } });
  }
  fireEvent.click(screen.getByTestId('room-invite-submit'));
}

describe('InviteMembers', () => {
  it('lists registered AIs that are not in the room and disables a name already used in the room', async () => {
    render(<InviteMembers open channelId="room" onOpenChange={vi.fn()} />);
    expect(isDisabled(await screen.findByTestId('room-invite-participant-p3'))).toBe(false);
    expect(screen.queryByTestId('room-invite-participant-p1')).toBeNull();
    expect(isDisabled(screen.getByTestId('room-invite-participant-p4'))).toBe(true);
    expect(screen.getByTestId('room-invite-participant-reason-p4').textContent).toContain(ko.rooms.invite.nameInUse);
    expect(screen.queryByTestId('room-invite-participant-reason-p3')).toBeNull();
    expect(screen.getByTestId('room-invite-dialog').textContent).toContain(ko.rooms.invite.hint);
  });

  it('shows the loading state until both lists arrive', async () => {
    roomMembers = new Promise(() => {});
    render(<InviteMembers open channelId="room" onOpenChange={vi.fn()} />);
    expect(screen.getByTestId('room-invite-loading').textContent).toContain(ko.rooms.loading);
    expect(isDisabled(screen.getByTestId('room-invite-submit'))).toBe(true);
  });

  it('shows the load failure instead of an empty list', async () => {
    mockRoomMembersRejects();
    render(<InviteMembers open channelId="room" onOpenChange={vi.fn()} />);
    const failure = await screen.findByTestId('room-invite-load-failed');
    expect(failure.textContent).toContain(ko.rooms.invite.loadFailed);
    expect(failure.textContent).toContain('database locked');
    expect(screen.queryByTestId('room-invite-none-available')).toBeNull();
    expect(isDisabled(screen.getByTestId('room-invite-submit'))).toBe(true);
  });

  it('shows the registered-AI read failure instead of an empty list', async () => {
    membersResult = { members: null, loading: false, error: new Error('member list broke'), refresh: async () => {} };
    render(<InviteMembers open channelId="room" onOpenChange={vi.fn()} />);
    expect((await screen.findByTestId('room-invite-load-failed')).textContent).toContain('member list broke');
  });

  it('asks to connect an AI when none is registered', async () => {
    mockMembers([]);
    render(<InviteMembers open channelId="room" onOpenChange={vi.fn()} />);
    expect((await screen.findByTestId('room-invite-no-members')).textContent).toContain(ko.rooms.noMembers);
  });

  it('shows that every registered AI is already in the room', async () => {
    mockMembers([view('p1', 'Ann')]);
    render(<InviteMembers open channelId="room" onOpenChange={vi.fn()} />);
    expect((await screen.findByTestId('room-invite-none-available')).textContent).toContain(ko.rooms.invite.noneAvailable);
    expect(isDisabled(screen.getByTestId('room-invite-submit'))).toBe(true);
  });

  it('blocks submit when every remaining AI has a name in use', async () => {
    mockMembers([view('p1', 'Ann'), view('p4', ' BOB ')]);
    render(<InviteMembers open channelId="room" onOpenChange={vi.fn()} />);
    expect(isDisabled(await screen.findByTestId('room-invite-participant-p4'))).toBe(true);
    expect(isDisabled(screen.getByTestId('room-invite-submit'))).toBe(true);
  });

  it('blocks submit while a room-only persona is empty', async () => {
    render(<InviteMembers open channelId="room" onOpenChange={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('room-invite-participant-p3'));
    expect(isDisabled(screen.getByTestId('room-invite-submit'))).toBe(false);
    fireEvent.change(screen.getByTestId('room-invite-persona-source-p3'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByTestId('room-invite-persona-text-p3'), { target: { value: '   ' } });
    expect(isDisabled(screen.getByTestId('room-invite-submit'))).toBe(true);
  });

  it.each(ROOM_INVITE_REJECTION_CODES)('shows the %s refusal sentence', async (code) => {
    invokeInvite.mockRejectedValueOnce(new Error(`Error invoking remote method: ${roomInviteRejectedMessage(code)}`));
    const onOpenChange = vi.fn();
    await chooseAndSubmit('p3', undefined, onOpenChange);
    expect((await screen.findByTestId('room-invite-error')).textContent)
      .toBe(ko.rooms.invite.rejected[code].replace('{{max}}', String(CHAT_ROOM_MAX_PARTICIPANTS)));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(notifyChannelsChanged).not.toHaveBeenCalled();
  });

  it('shows the general failure for an unknown error and keeps the dialog open with the choice', async () => {
    invokeInvite.mockRejectedValueOnce(new Error('disk full'));
    const onOpenChange = vi.fn();
    await chooseAndSubmit('p3', undefined, onOpenChange);
    expect((await screen.findByTestId('room-invite-error')).textContent).toContain(ko.rooms.invite.failed);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect((screen.getByTestId('room-invite-participant-p3') as HTMLInputElement).checked).toBe(true);
    expect(isDisabled(screen.getByTestId('room-invite-submit'))).toBe(false);
  });

  it('blocks the inputs while the invite is being sent', async () => {
    let finish: (value: { members: ChatRoomMember[] }) => void = () => {};
    invokeInvite.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await chooseAndSubmit('p3');
    await waitFor(() => expect(isDisabled(screen.getByTestId('room-invite-submit'))).toBe(true));
    expect(isDisabled(screen.getByTestId('room-invite-participant-p3'))).toBe(true);
    finish({ members: [] });
  });

  it('invites with the chosen persona, refreshes and closes', async () => {
    const onOpenChange = vi.fn();
    await chooseAndSubmit('p3', { custom: 'ROOM_ONLY' }, onOpenChange);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(invokeInvite).toHaveBeenCalledWith('room:invite', { channelId: 'room',
      participants: [{ providerId: 'p3', personaSource: 'custom', customPersona: 'ROOM_ONLY' }] });
    expect(notifyChannelsChanged).toHaveBeenCalled();
    expect(vi.mocked(notifyChannelsChanged).mock.invocationCallOrder[0])
      .toBeLessThan(onOpenChange.mock.invocationCallOrder[0] ?? 0);
  });

  it('invites with the app default persona without sending a persona text', async () => {
    const onOpenChange = vi.fn();
    await chooseAndSubmit('p3', undefined, onOpenChange);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(invokeInvite).toHaveBeenCalledWith('room:invite', { channelId: 'room',
      participants: [{ providerId: 'p3', personaSource: 'default' }] });
  });
});
