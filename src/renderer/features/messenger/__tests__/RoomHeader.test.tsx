// @vitest-environment jsdom

/**
 * RoomHeader + RoomMenu (spec 2026-10-01-messenger-redesign.md R3-1): the
 * bubble header (avatars, name, "이름들 · AI N명"), the log header
 * (`> 이름`, "참가자: …"), the "귓속말까지 보는 중" marker where AIs whisper,
 * and the ⋯ menu that now holds the old header actions.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RoomHeader } from '../RoomHeader';
import { roomMenuItems } from '../RoomMenu';
import { i18next } from '../../../i18n';
import { ThemeProvider } from '../../../theme/theme-provider';
import { DEFAULT_MODE, DEFAULT_THEME, useThemeStore } from '../../../theme/theme-store';
import { useRoomStateStore } from '../../../stores/room-state-store';
import type { ThemeKey } from '../../../theme/theme-tokens';
import { chatChannelForTest } from '../../../../test-utils/channel-fixture';
import type { Channel } from '../../../../shared/channel-types';
import type { MemberView, WorkStatus } from '../../../../shared/member-profile-types';

const t = i18next.t.bind(i18next);

function member(providerId: string, displayName: string): MemberView {
  return {
    providerId, displayName, characterSheet: '', avatarKind: 'default', avatarData: null,
    statusOverride: null, updatedAt: 1, workStatus: 'online' as WorkStatus,
  };
}

const MEMBERS = [member('ai-luna', '루나'), member('ai-haerang', '해랑'), member('ai-sora', '소라')];
const room = chatChannelForTest({
  id: 'room-1', projectId: null, name: '새벽 감성 토크', kind: 'user', readOnly: false, createdAt: 1,
  isChatRoom: true, archivedAt: null,
});
/** A leftover pre-042 row: it must get no group header and no menu action. */
const retiredGeneral = chatChannelForTest({
  id: 'general-1', projectId: null, name: 'general', kind: 'system_general', readOnly: false, createdAt: 1,
});

function renderHeader(themeKey: ThemeKey, channel: Channel, title: string, members: MemberView[]) {
  useThemeStore.setState({ themeKey, mode: 'dark' });
  const onToggleDrawer = vi.fn();
  render(
    <ThemeProvider>
      <RoomHeader channel={channel} title={title} members={members} drawerOpen={false}
        onToggleDrawer={onToggleDrawer} onNavigate={vi.fn()} />
    </ThemeProvider>,
  );
  return { onToggleDrawer };
}

beforeEach(() => {
  void i18next.changeLanguage('ko');
  vi.stubGlobal('arena', { platform: 'linux', invoke: vi.fn(async (channel: string) => {
    throw new Error(`unexpected IPC: ${channel}`);
  }), onStream: () => () => {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useRoomStateStore.getState().reset();
  useThemeStore.setState({ themeKey: DEFAULT_THEME, mode: DEFAULT_MODE });
});

describe('RoomHeader', () => {
  it('closes an archive confirmation when the room is archived instead of changing it to deletion', async () => {
    const props = { channel: room, title: room.name, members: MEMBERS, drawerOpen: false,
      onToggleDrawer: vi.fn(), onNavigate: vi.fn() };
    const view = render(<ThemeProvider><RoomHeader {...props} /></ThemeProvider>);
    fireEvent.click(screen.getByTestId('room-menu-open'));
    fireEvent.click(await screen.findByTestId('room-archive-open'));
    expect(screen.getByTestId('room-action-confirm').textContent).toBe(t('rooms.archive'));
    view.rerender(<ThemeProvider><RoomHeader {...props}
      channel={{ ...room, readOnly: true, archivedAt: 5 }} /></ThemeProvider>);
    expect(screen.queryByTestId('room-action-dialog')).toBeNull();
  });

  it('opens the invite dialog for this room from the menu', async () => {
    renderHeader('tactical', room, room.name, MEMBERS);
    expect(screen.queryByTestId('room-invite-dialog')).toBeNull();
    fireEvent.click(screen.getByTestId('room-menu-open'));
    fireEvent.click(await screen.findByTestId('room-invite-open'));
    expect(screen.getByTestId('room-invite-dialog').dataset.channelId).toBe('room-1');
  });

  it('bubbles: stacked avatars, the room name and "이름들 · AI N명"', () => {
    renderHeader('tactical', room, room.name, MEMBERS);
    expect(screen.getByTestId('room-header-avatars').querySelectorAll('[data-testid="avatar"]')).toHaveLength(3);
    expect(screen.getByTestId('room-title').textContent).toBe('새벽 감성 토크');
    expect(screen.getByTestId('room-subtitle').textContent).toBe('루나, 해랑, 소라 · AI 3명');
    expect(screen.getByTestId('thread-whisper-observer-notice').textContent).toBe('귓속말까지 보는 중');
  });

  it('log: "> 이름", "참가자: …", the bracketed marker and no avatars', () => {
    renderHeader('retro', room, room.name, MEMBERS);
    expect(screen.queryByTestId('room-header-avatars')).toBeNull();
    expect(screen.getByTestId('room-title').textContent).toBe('> 새벽 감성 토크');
    expect(screen.getByTestId('room-subtitle').textContent).toBe('참가자: 루나, 해랑, 소라');
    expect(screen.getByTestId('thread-whisper-observer-notice').textContent).toBe('[귓속말까지 보는 중]');
  });

  it('offers nothing for a leftover general row', () => {
    renderHeader('tactical', retiredGeneral, '일반 채널', MEMBERS);
    expect(screen.queryByTestId('room-menu-open')).toBeNull();
    expect(screen.queryByTestId('chat-delete-general')).toBeNull();
  });

  it('toggles the room-info drawer and opens the in-room search', () => {
    const { onToggleDrawer } = renderHeader('tactical', room, '새벽 감성 토크', MEMBERS);
    fireEvent.click(screen.getByTestId('room-info-toggle'));
    expect(onToggleDrawer).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('room-search-open'));
    const dialog = screen.getByTestId('message-search-dialog');
    expect(dialog.getAttribute('data-scope')).toBe('channel');
    expect(screen.getByTestId('message-search-channel-label').textContent).toContain('새벽 감성 토크');
  });

  it('shows the observing badge when whispers are visible', () => {
    useRoomStateStore.setState({
      rooms: {
        'room-1': {
          userSeat: 'player',
          options: { whisperVisibility: 'visible', progressionMode: 'manual' },
          gameOwner: null,
          seatError: null,
        },
      },
    });
    renderHeader('tactical', room, room.name, MEMBERS);
    expect(screen.getByTestId('thread-whisper-observer-notice').textContent).toBe(t('room.header.observing'));
    expect(screen.queryByTestId('thread-whisper-hidden-notice')).toBeNull();
  });

  it('shows the whispers-hidden badge when the room hides whispers', () => {
    useRoomStateStore.setState({
      rooms: {
        'room-1': {
          userSeat: 'player',
          options: { whisperVisibility: 'hidden', progressionMode: 'manual' },
          gameOwner: null,
          seatError: null,
        },
      },
    });
    renderHeader('tactical', room, room.name, MEMBERS);
    const badge = screen.getByTestId('thread-whisper-hidden-notice');
    expect(badge.textContent).toBe(t('room.header.whispersHidden'));
    expect(badge.getAttribute('title')).toBe(t('room.whisperHide.tooltip'));
    expect(screen.queryByTestId('thread-whisper-observer-notice')).toBeNull();
  });

  it('shows the observing badge again in an archived room', () => {
    useRoomStateStore.setState({
      rooms: {
        'room-1': {
          userSeat: 'player',
          options: { whisperVisibility: 'hidden', progressionMode: 'manual' },
          gameOwner: null,
          seatError: null,
        },
      },
    });
    renderHeader('tactical', { ...room, readOnly: true, archivedAt: 5 }, room.name, MEMBERS);
    expect(screen.getByTestId('thread-whisper-observer-notice').textContent).toBe(t('room.header.observing'));
    expect(screen.queryByTestId('thread-whisper-hidden-notice')).toBeNull();
  });

  it('uses the log variant keys in the retro layout', () => {
    useRoomStateStore.setState({
      rooms: {
        'room-1': {
          userSeat: 'player',
          options: { whisperVisibility: 'hidden', progressionMode: 'manual' },
          gameOwner: null,
          seatError: null,
        },
      },
    });
    renderHeader('retro', room, room.name, MEMBERS);
    expect(screen.getByTestId('thread-whisper-hidden-notice').textContent).toBe(t('room.header.whispersHiddenLog'));
  });
});

describe('roomMenuItems', () => {
  const all = {
    onOpenVote: vi.fn(), onArchiveRoom: vi.fn(), onDeleteRoom: vi.fn(),
  };
  const ids = (channel: Channel) => roomMenuItems(t, channel, all).map((item) => item.testId);

  it('offers 투표 열기 and 보관 in a writable room, 삭제 in an archived one', () => {
    expect(ids(room)).toEqual(['chat-open-vote', 'room-archive-open']);
    expect(ids({ ...room, readOnly: true, archivedAt: 5 })).toEqual(['room-delete-open']);
  });

  it('offers nothing for a leftover general row', () => {
    expect(ids(retiredGeneral)).toEqual([]);
  });

  it('offers room-invite-open after open-vote and before archive in an open room only', () => {
    const menuItemIds = (channel: Channel) => roomMenuItems(t, channel, { ...all, onInvite: vi.fn() })
      .map((item) => item.testId);
    expect(menuItemIds(room)).toEqual(['chat-open-vote', 'room-invite-open', 'room-archive-open']);
    expect(menuItemIds({ ...room, readOnly: true, archivedAt: 5 })).not.toContain('room-invite-open');
    expect(menuItemIds(retiredGeneral)).toEqual([]);
  });

  it('leaves out actions the caller does not provide', () => {
    expect(roomMenuItems(t, room, {}).length).toBe(0);
  });
});
