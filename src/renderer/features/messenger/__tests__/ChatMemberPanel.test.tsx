// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemberPanel } from '../MemberPanel';
import { i18next } from '../../../i18n';
import { useActiveChannelStore } from '../../../stores/active-channel-store';

beforeEach(() => {
  useActiveChannelStore.setState({
    channelIdByProject: {}, globalChannelId: 'general-1', selectedScope: 'global',
  });
  void i18next.changeLanguage('ko');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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
