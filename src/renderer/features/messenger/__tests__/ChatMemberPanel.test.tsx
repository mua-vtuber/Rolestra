// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemberPanel } from '../MemberPanel';
import { i18next } from '../../../i18n';
import { useActiveChannelStore } from '../../../stores/active-channel-store';
import { useAppViewStore } from '../../../stores/app-view-store';
import { useUserProfileStore } from '../../../stores/user-profile-store';
import { ThemeProvider } from '../../../theme/theme-provider';
import { DEFAULT_MODE, DEFAULT_THEME, useThemeStore } from '../../../theme/theme-store';
import type { MemberView } from '../../../../shared/member-profile-types';

beforeEach(() => {
  useActiveChannelStore.setState({
    channelIdByProject: {}, globalChannelId: 'general-1', selectedScope: 'global',
  });
  void i18next.changeLanguage('ko');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUserProfileStore.setState({ state: null, error: null, loading: false });
  useThemeStore.setState({ themeKey: DEFAULT_THEME, mode: DEFAULT_MODE });
});

describe('chat member panel', () => {
  it('shows no vote surface for a leftover general channel id and uses no meeting IPC', async () => {
    const invoke = vi.fn(async (channel: string) => {
      switch (channel) {
        case 'room:list': return { rooms: [] };
        case 'channel:get-global-general': throw new Error('retired channel');
        case 'channel:list': return { channels: [] };
        case 'channel:list-members': return { members: [] };
        case 'vote:list': return { result: [] };
        case 'vote:listProposals': return { result: [] };
        default: throw new Error(`unexpected IPC: ${channel}`);
      }
    });
    vi.stubGlobal('arena', { platform: 'linux', invoke, onStream: () => () => {} });
    render(<MemberPanel />);
    await waitFor(() => expect(invoke.mock.calls.some(([channel]) => channel === 'room:list')).toBe(true));
    expect(screen.queryByTestId('vote-panel')).toBeNull();
    expect(screen.queryByTestId('member-panel-consensus')).toBeNull();
    expect(screen.getByTestId('member-panel').hasAttribute('data-general-channel')).toBe(false);
    expect(invoke.mock.calls.map(([channel]) => channel).filter((channel) => channel.startsWith('meeting:'))).toEqual([]);
  });

  it('shows the vote panel in a chat room with no department role', async () => {
    useActiveChannelStore.setState({ globalChannelId: 'room-1', selectedScope: 'global' });
    const invoke = vi.fn(async (channel: string) => {
      switch (channel) {
        case 'room:list': return { rooms: [{
          id: 'room-1', projectId: null, name: 'Room', kind: 'user', role: null,
          isChatRoom: true, archivedAt: null, readOnly: false, createdAt: 1,
        }] };
        case 'channel:get-global-general': throw new Error('retired channel');
        case 'channel:list': return { channels: [] };
        case 'channel:list-members': return { members: [] };
        case 'vote:list': return { result: [] };
        case 'vote:listProposals': return { result: [] };
        default: throw new Error(`unexpected IPC: ${channel}`);
      }
    });
    vi.stubGlobal('arena', { platform: 'linux', invoke, onStream: () => () => {} });
    render(<MemberPanel />);
    await screen.findByTestId('vote-panel-empty');
    expect(invoke).toHaveBeenCalledWith('vote:list', { channelId: 'room-1' });
    expect(invoke).toHaveBeenCalledWith('vote:listProposals', { channelId: 'room-1' });
  });
  it('shows the invite button in an open chat room only', async () => {
    const roomRow = (id: string, archivedAt: number | null) => ({
      id, projectId: null, name: id, kind: 'user', role: null,
      isChatRoom: true, archivedAt, readOnly: archivedAt !== null, createdAt: 1,
    });
    const invoke = vi.fn(async (channel: string) => {
      switch (channel) {
        case 'room:list': return { rooms: [roomRow('room-open', null), roomRow('room-old', 5)] };
        case 'channel:list-members': return { members: [] };
        case 'vote:list': return { result: [] };
        case 'vote:listProposals': return { result: [] };
        case 'member:list': return { members: [] };
        case 'room:get-members': return { members: [] };
        default: throw new Error(`unexpected IPC: ${channel}`);
      }
    });
    vi.stubGlobal('arena', { platform: 'linux', invoke, onStream: () => () => {} });

    useActiveChannelStore.setState({ globalChannelId: 'room-open', selectedScope: 'global' });
    render(<MemberPanel />);
    fireEvent.click(await screen.findByTestId('member-panel-invite'));
    expect(screen.getByTestId('room-invite-dialog').dataset.channelId).toBe('room-open');
    cleanup();

    useActiveChannelStore.setState({ globalChannelId: 'room-old', selectedScope: 'global' });
    render(<MemberPanel />);
    await screen.findByTestId('vote-panel-empty');
    expect(screen.queryByTestId('member-panel-invite')).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('vote:listProposals', { channelId: 'room-old' });
    cleanup();

    useActiveChannelStore.setState({ globalChannelId: 'dm-1', selectedScope: 'global' });
    const roomListCalls = invoke.mock.calls.filter(([channel]) => channel === 'room:list').length;
    render(<MemberPanel />);
    await waitFor(() => expect(invoke.mock.calls.filter(([channel]) => channel === 'room:list').length)
      .toBeGreaterThan(roomListCalls));
    expect(screen.queryByTestId('member-panel-invite')).toBeNull();
  });
});

describe('chat member panel — the user row (spec 2026-10-22 user-nickname 8-4)', () => {
  const ai = (providerId: string, displayName: string): MemberView => ({
    providerId, displayName, characterSheet: '', avatarKind: 'default', avatarData: null,
    statusOverride: null, updatedAt: 1, workStatus: 'online',
  });

  function stubRoom(members: MemberView[]): void {
    const invoke = vi.fn(async (channel: string) => {
      switch (channel) {
        case 'room:list': return { rooms: [{
          id: 'room-1', projectId: null, name: 'Room', kind: 'user', role: null,
          isChatRoom: true, archivedAt: null, readOnly: false, createdAt: 1,
        }] };
        case 'channel:list-members': return { members };
        case 'vote:list': return { result: [] };
        case 'vote:listProposals': return { result: [] };
        default: throw new Error(`unexpected IPC: ${channel}`);
      }
    });
    vi.stubGlobal('arena', { platform: 'linux', invoke, onStream: () => () => {} });
    useActiveChannelStore.setState({ globalChannelId: 'room-1', selectedScope: 'global' });
  }

  function renderPanel(theme: 'tactical' | 'retro' = 'tactical'): void {
    useThemeStore.setState({ themeKey: theme, mode: 'dark' });
    render(<ThemeProvider><MemberPanel /></ThemeProvider>);
  }

  it.each(['tactical', 'retro'] as const)('puts "<nickname> (나)" above the AIs and counts the user in %s', async (theme) => {
    useUserProfileStore.setState({ state: { nickname: 'Mina', modelName: 'Mina' }, error: null });
    stubRoom([ai('ai-a', 'Alpha'), ai('ai-b', 'Beta')]);
    renderPanel(theme);
    const list = await screen.findByTestId('member-panel-list');
    const rows = Array.from(list.children).map((row) => row.getAttribute('data-testid'));
    expect(rows).toEqual(['member-row-user', 'member-row', 'member-row']);
    expect(screen.getByTestId('member-row-user-name').textContent).toBe('Mina (나)');
    expect(screen.getByTestId('member-row-user').getAttribute('data-theme-variant')).toBe(theme);
    // Tactical draws the first-letter avatar; retro has no profiles.
    expect(screen.getByTestId('member-row-user').querySelector('[data-testid="profile-avatar"]') !== null)
      .toBe(theme === 'tactical');
    expect(screen.queryByTestId('member-row-user-set-nickname')).toBeNull();
    expect(screen.getByTestId('member-panel-participants').textContent).toContain('참여자 · 3명');
  });

  it('shows "User (나)" with "이름 정하기", which opens settings › general', async () => {
    useUserProfileStore.setState({ state: { nickname: null, modelName: 'User' }, error: null });
    useAppViewStore.setState({ view: 'messenger' });
    stubRoom([ai('ai-a', 'Alpha')]);
    renderPanel();
    expect((await screen.findByTestId('member-row-user-name')).textContent).toBe('User (나)');
    fireEvent.click(screen.getByTestId('member-row-user-set-nickname'));
    expect(useAppViewStore.getState().view).toBe('settings');
    expect(window.location.hash).toBe('#settings/general');
    window.history.replaceState(null, '', '#');
  });

  it('keeps the user row above the empty text in a conversation with no AI', async () => {
    useUserProfileStore.setState({ state: { nickname: 'Mina', modelName: 'Mina' }, error: null });
    stubRoom([]);
    renderPanel();
    expect((await screen.findByTestId('member-row-user-name')).textContent).toBe('Mina (나)');
    expect(screen.getByTestId('member-panel-empty')).toBeTruthy();
    expect(screen.getByTestId('member-panel-participants').textContent).toContain('참여자 · 1명');
  });

  it('shows the read failure instead of a name when the nickname could not be read', async () => {
    useUserProfileStore.setState({ state: null, error: 'settings unreadable' });
    stubRoom([ai('ai-a', 'Alpha')]);
    renderPanel();
    const failure = await screen.findByTestId('member-row-user-error');
    expect(failure.textContent).toBe('내 이름을 불러오지 못했어요');
    expect(failure.getAttribute('title')).toBe('settings unreadable');
    expect(screen.queryByTestId('member-row-user-name')).toBeNull();
    expect(screen.queryByTestId('member-row-user-set-nickname')).toBeNull();
  });
});
