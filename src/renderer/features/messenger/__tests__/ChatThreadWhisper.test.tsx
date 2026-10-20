// @vitest-environment jsdom

/**
 * Thread × composer whisper input (spec 2026-10-18 user-whispers 10-1): the
 * candidates the room composer gets follow the active room's real member
 * read — loading after a room switch keeps the room's chip, and a failed
 * read shows its cause instead of an empty list. The message list's "reply"
 * button (10-2) fills the composer chip and shows only while the AI can still
 * be answered in this open room.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Thread } from '../Thread';
import { i18next } from '../../../i18n';
import { useActiveChannelStore } from '../../../stores/active-channel-store';
import { useWhisperDraftStore } from '../../../stores/whisper-draft-store';
import type { Channel } from '../../../../shared/channel-types';
import type { MemberView } from '../../../../shared/member-profile-types';
import type { Message } from '../../../../shared/message-types';
import { chatChannelForTest } from '../../../../test-utils/channel-fixture';

const roomA: Channel = chatChannelForTest({
  id: 'room-a', projectId: null, name: 'Room A', kind: 'user', readOnly: false, createdAt: 1,
  isChatRoom: true, role: null, archivedAt: null,
});
const roomB: Channel = { ...roomA, id: 'room-b', name: 'Room B' };

function member(providerId: string, displayName: string): MemberView {
  return {
    providerId, displayName,
    characterSheet: 'Role: dev\nPersonality: steady\nExpertise: general',
    avatarKind: 'default', avatarData: null, statusOverride: null,
    updatedAt: 1_700_000_000_000, workStatus: 'online',
  };
}

type MembersAnswer = (channelId: string) => Promise<{ members: MemberView[] }>;

function stubBridge(
  membersFor: MembersAnswer,
  options: { rooms?: Channel[]; messages?: Message[] } = {},
): ReturnType<typeof vi.fn> {
  const invoke = vi.fn(async (channel: string, data?: unknown) => {
    switch (channel) {
      case 'room:list': return { rooms: options.rooms ?? [{ ...roomA }, { ...roomB }] };
      case 'channel:get-global-general': throw new Error('retired channel');
      case 'channel:list': return { channels: [] };
      case 'channel:list-members': return membersFor((data as { channelId: string }).channelId);
      case 'opinion:listGeneralCards': return { result: { channelId: (data as { channelId: string }).channelId, cards: [] } };
      case 'opinion:getVote': return { result: null };
      case 'channel:mark-read': return { success: true };
      case 'message:list-by-channel': return { messages: (options.messages ?? []).filter(
        (message) => message.channelId === (data as { channelId: string }).channelId) };
      default: throw new Error(`unexpected IPC: ${channel}`);
    }
  });
  vi.stubGlobal('arena', { platform: 'linux', invoke, onStream: () => () => {} });
  return invoke;
}

function textarea(): HTMLTextAreaElement {
  return screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
}

async function openRoom(id: string): Promise<void> {
  act(() => useActiveChannelStore.setState({ globalChannelId: id, selectedScope: 'global' }));
  await waitFor(() => expect(screen.getByTestId('thread').getAttribute('data-channel-id')).toBe(id));
}

beforeEach(() => {
  useActiveChannelStore.setState({ channelIdByProject: {}, globalChannelId: roomA.id, selectedScope: 'global' });
  useWhisperDraftStore.setState({ recipientByChannel: {}, textByChannel: {}, focusRequest: 0 });
  void i18next.changeLanguage('ko');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Thread — whisper candidates', () => {
  it('keeps room A chip through a switch to a room without that AI and back', async () => {
    let releaseSecondRead: (() => void) | null = null;
    let roomAReads = 0;
    stubBridge(async (channelId) => {
      if (channelId === roomB.id) return { members: [member('a', 'Alice')] };
      roomAReads += 1;
      if (roomAReads > 1) await new Promise<void>((resolve) => { releaseSecondRead = resolve; });
      return { members: [member('b', 'Bob')] };
    });
    render(<Thread onCreateRoom={vi.fn()} />);
    await waitFor(() => expect(textarea().getAttribute('placeholder')).toBe('메시지 보내기'));
    // Wait until room A's members are loaded (the '@' list offers Bob) before
    // typing the full mention once. Repeating the same change inside waitFor
    // fires onChange only the first time: while members are still loading,
    // that first change is stored as plain text and later ones are no-ops.
    fireEvent.change(textarea(), { target: { value: '@B' } });
    await waitFor(() => expect(document.querySelector(
      '[data-testid="composer-whisper-option"][data-provider-id="b"]')).not.toBeNull());
    fireEvent.change(textarea(), { target: { value: '@Bob ' } });
    expect(screen.getByTestId('composer-whisper-chip').textContent).toContain('Bob');
    fireEvent.change(textarea(), { target: { value: 'secret' } });

    await openRoom(roomB.id);
    expect(screen.queryByTestId('composer-whisper-chip')).toBeNull();
    expect(textarea().value).toBe('');

    await openRoom(roomA.id);
    await waitFor(() => expect(releaseSecondRead).not.toBeNull());
    // Room A's members are not back yet: no chip, but the stored chip survives.
    expect(screen.queryByTestId('composer-whisper-chip')).toBeNull();
    expect(useWhisperDraftStore.getState().recipientByChannel[roomA.id]).toBe('b');

    act(() => { releaseSecondRead!(); });
    await waitFor(() => expect(screen.getByTestId('composer-whisper-chip').textContent).toContain('Bob'));
    expect(textarea().value).toBe('secret');
  });

  it('shows the member read failure cause and never sends a leading @ public', async () => {
    const invoke = stubBridge(async () => { throw new Error('members down'); });
    render(<Thread onCreateRoom={vi.fn()} />);
    await waitFor(() => expect(textarea().disabled).toBe(false));
    await waitFor(() => expect(invoke.mock.calls.some((call) => call[0] === 'channel:list-members')).toBe(true));

    fireEvent.change(textarea(), { target: { value: '@Bob hi' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('composer-error').textContent)
      .toBe('참가자 목록을 불러오지 못해 귓속말을 보낼 수 없습니다. (members down)'));
    expect(invoke.mock.calls.some((call) => call[0] === 'message:append' || call[0] === 'chat:send-whisper')).toBe(false);
  });
});

describe('Thread — whisper reply button (spec 2026-10-18 10-2)', () => {
  const bobToUser: Message = {
    id: 'w-1', channelId: roomA.id, meetingId: null, authorId: 'b', authorKind: 'member', role: 'assistant',
    content: '너한테만 말할게', meta: null, createdAt: 1_700_000_000_000, visibility: 'whisper',
    whisper: {
      recipientId: 'user', recipientKind: 'user', senderName: 'Bob', recipientName: 'user',
      sourceMessageId: 'u-1', replyToMessageId: null, threadSeq: 1,
    },
  };

  it('shows a reply button on an AI-to-user first whisper and puts that AI chip in the composer', async () => {
    stubBridge(async () => ({ members: [member('b', 'Bob')] }), { messages: [bobToUser] });
    render(<Thread onCreateRoom={vi.fn()} />);
    const button = await screen.findByTestId('whisper-reply-button');
    expect(screen.getByTestId('message-whisper-route').textContent).toBe('Bob → 나');
    fireEvent.change(textarea(), { target: { value: '쓰던 말' } });

    fireEvent.click(button);
    expect(useWhisperDraftStore.getState().recipientByChannel[roomA.id]).toBe('b');
    await waitFor(() => expect(screen.getByTestId('composer-whisper-chip').textContent).toContain('Bob'));
    await waitFor(() => expect(document.activeElement).toBe(textarea()));
    expect(textarea().value).toBe('쓰던 말');
  });

  it('hides the reply button when the AI left the room', async () => {
    stubBridge(async () => ({ members: [member('a', 'Alice')] }), { messages: [bobToUser] });
    render(<Thread onCreateRoom={vi.fn()} />);
    await screen.findByTestId('message-whisper-route');
    await waitFor(() => expect(textarea().disabled).toBe(false));
    expect(screen.queryByTestId('whisper-reply-button')).toBeNull();
  });

  it('hides the reply button in an archived room', async () => {
    stubBridge(async () => ({ members: [member('b', 'Bob')] }), {
      rooms: [{ ...roomA, readOnly: true, archivedAt: 10 }], messages: [bobToUser],
    });
    render(<Thread onCreateRoom={vi.fn()} />);
    await screen.findByTestId('message-whisper-route');
    await screen.findByTestId('room-archived-notice');
    expect(screen.queryByTestId('whisper-reply-button')).toBeNull();
  });
});
