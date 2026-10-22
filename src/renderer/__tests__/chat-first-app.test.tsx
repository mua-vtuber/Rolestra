// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { i18next } from '../i18n';
import { SavedLanguageGate } from '../i18n/SavedLanguageGate';
import en from '../i18n/locales/en.json';
import { useActiveChannelStore } from '../stores/active-channel-store';
import { DEFAULT_APP_VIEW, useAppViewStore } from '../stores/app-view-store';
import { useDefaultRoomStore } from '../stores/default-room-store';
import { useUserProfileStore } from '../stores/user-profile-store';
import ko from '../i18n/locales/ko.json';
import type { Channel } from '../../shared/channel-types';
import { chatChannelForTest } from '../../test-utils/channel-fixture';
import type { ChannelSummary } from '../../shared/channel-summary-types';

const defaultRoom = chatChannelForTest({
  id: 'room-default', projectId: null, name: 'Default room',
  kind: 'user', isChatRoom: true, archivedAt: null, readOnly: false, createdAt: 1,
});
const dm = chatChannelForTest({
  id: 'dm-1', projectId: null, name: 'dm:ai-1',
  kind: 'dm', readOnly: false, createdAt: 2,
});

function summary(channel: Channel, kind: ChannelSummary['kind'], participants: ChannelSummary['participants']): ChannelSummary {
  return {
    channelId: channel.id, kind, name: channel.name, archivedAt: null, participants,
    lastMessage: null, lastActivityAt: channel.createdAt, unreadCount: 0,
  };
}

const SUMMARIES: ChannelSummary[] = [
  summary(defaultRoom, 'room', []),
  summary(dm, 'dm', [{ providerId: 'ai-1', displayName: 'AI One' }]),
];

function stubBridge(options: {
  dms?: Channel[] | Promise<Channel[]>;
  rooms?: Channel[] | Promise<Channel[]> | (() => Channel[]);
  summaries?: ChannelSummary[] | (() => ChannelSummary[]);
  ensureDefault?: unknown;
  savedLanguage?: string | Error;
} = {}) {
  const invoke = vi.fn(async (channel: string, data?: unknown) => {
    switch (channel) {
      case 'config:get-language':
        if (options.savedLanguage instanceof Error) throw options.savedLanguage;
        if (options.savedLanguage === undefined) throw new Error('savedLanguage not set in this test');
        return { language: options.savedLanguage };
      case 'room:ensure-default':
        if (options.ensureDefault instanceof Error) throw options.ensureDefault;
        return options.ensureDefault ?? { status: 'already_provisioned' };
      case 'room:list': return { rooms: typeof options.rooms === 'function'
        ? options.rooms() : await (options.rooms ?? [defaultRoom]) };
      case 'onboarding:get-state':
        return { state: { completed: false, currentStep: 1, selections: {}, updatedAt: 1 } };
      case 'config:take-startup-diagnostics': return { settingsCorruption: null };
      case 'user:get-nickname': return { nickname: 'Mina', modelName: 'Mina' };
      case 'channel:get-global-general': throw new Error('retired channel');
      case 'channel:list':
        return { channels: (data as { projectId: string | null }).projectId === null
          ? await (options.dms ?? [dm]) : [] };
      case 'dm:list':
        return { items: [{ providerId: 'ai-1', providerName: 'AI One', channel: dm, exists: true }] };
      case 'channel:list-members': return { members: [] };
      case 'member:list': return { members: [] };
      case 'message:list-by-channel': return { messages: [] };
      case 'provider:list': return { providers: [] };
      case 'provider:list-inactive-cli': return { inactive: [] };
      case 'chat:list-active-rounds': return { channelIds: [] };
      case 'channel:list-summaries': return { summaries: typeof options.summaries === 'function'
        ? options.summaries() : options.summaries ?? SUMMARIES };
      default: throw new Error(`unexpected IPC: ${channel}`);
    }
  });
  vi.stubGlobal('arena', { platform: 'linux', invoke, onStream: () => () => {} });
  return invoke;
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.removeItem('rolestra.activeProject.v1');
  useAppViewStore.setState({ view: DEFAULT_APP_VIEW });
  useActiveChannelStore.setState({
    channelIdByProject: {}, globalChannelId: null, selectedScope: 'project', userSelectionCount: 0,
  });
  useDefaultRoomStore.setState({ status: 'idle', failureMessage: null });
  useUserProfileStore.setState({ state: null, error: null, loading: false });
  void i18next.changeLanguage('ko');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem('rolestra.activeProject.v1');
});

describe('chat-first shell', () => {
  it('reads the user nickname once at startup for every screen that shows it (spec 2026-10-22 8-3)', async () => {
    const invoke = stubBridge();
    render(<App />);
    await waitFor(() => expect(useUserProfileStore.getState().state).toEqual({ nickname: 'Mina', modelName: 'Mina' }));
    expect(invoke.mock.calls.filter(([channel]) => channel === 'user:get-nickname')).toHaveLength(1);
  });

  it.each([
    ['restore_incomplete', 'default-room-restore-incomplete', { status: 'restore_incomplete' }],
    ['failed', 'default-room-failed', new Error('main failed')],
  ] as const)('shows the %s band', async (_status, testId, ensureDefault) => {
    stubBridge({ ensureDefault });
    render(<App />);
    expect(await screen.findByTestId(testId)).toBeTruthy();
  });

  it('shows the failure cause in the failed band', async () => {
    stubBridge({ ensureDefault: new Error('65 AIs exceed the room limit of 64') });
    render(<App />);
    const band = await screen.findByTestId('default-room-failed');
    expect(band.getAttribute('role')).toBe('alert');
    expect(band.textContent).toContain('65 AIs exceed the room limit of 64');
  });

  it('marks the restore_incomplete band as an alert', async () => {
    stubBridge({ ensureDefault: { status: 'restore_incomplete' } });
    render(<App />);
    expect((await screen.findByTestId('default-room-restore-incomplete')).getAttribute('role')).toBe('alert');
  });

  describe('late created default room (spec 2026-10-20 4-5)', () => {
    const room = (id: string, createdAt: number): Channel => ({
      ...defaultRoom, id, kind: 'user', name: id, isChatRoom: true, archivedAt: null, createdAt,
    });
    const roomA = room('room-a', 10);
    const roomB = room('room-b', 20);
    const created = room('room-created', 30);

    function setupLateCreate() {
      let rooms: Channel[] = [roomA, roomB];
      let finish: (value: unknown) => void = () => {};
      const ensureDefault = new Promise((resolve) => { finish = resolve; });
      stubBridge({
        ensureDefault,
        rooms: () => rooms,
        summaries: () => rooms.map((item) => ({
          ...summary(item, 'room', []), lastActivityAt: item.createdAt,
        })),
      });
      const complete = async (): Promise<void> => {
        rooms = [roomA, roomB, created];
        await act(async () => { finish({ status: 'created', room: { ...created, isChatRoom: true, archivedAt: null } }); });
      };
      return { complete };
    }

    it('opens the created room even though the landing rule opened another room first', async () => {
      const { complete } = setupLateCreate();
      render(<App />);
      await waitFor(() => expect(useActiveChannelStore.getState().globalChannelId).toBe(roomB.id));
      await complete();
      await waitFor(() => {
        expect(useActiveChannelStore.getState().globalChannelId).toBe(created.id);
        expect(screen.getByTestId('thread').getAttribute('data-channel-id')).toBe(created.id);
      });
    });

    it('keeps the room the user opened while the request was in flight', async () => {
      const { complete } = setupLateCreate();
      render(<App />);
      await waitFor(() => expect(useActiveChannelStore.getState().globalChannelId).toBe(roomB.id));
      const rowA = await waitFor(() => {
        const row = document.querySelector<HTMLButtonElement>(
          `[data-testid="chat-list-row"][data-channel-id="${roomA.id}"]`);
        expect(row).not.toBeNull();
        return row!;
      });
      act(() => { rowA.click(); });
      expect(useActiveChannelStore.getState().globalChannelId).toBe(roomA.id);
      await complete();
      await waitFor(() => {
        expect(document.querySelector(
          `[data-testid="chat-list-row"][data-channel-id="${created.id}"]`)).not.toBeNull();
      });
      expect(useDefaultRoomStore.getState().status).toBe('created');
      expect(useActiveChannelStore.getState().globalChannelId).toBe(roomA.id);
      expect(screen.getByTestId('thread').getAttribute('data-channel-id')).toBe(roomA.id);
    });
  });

  it('opens the AI settings from the restore_incomplete band', async () => {
    stubBridge({ ensureDefault: { status: 'restore_incomplete' } });
    render(<App />);
    const open = await screen.findByTestId('default-room-open-settings');
    act(() => { open.click(); });
    expect(await screen.findByTestId('settings-tab-ai')).toBeTruthy();
    expect(useAppViewStore.getState().view).toBe('settings');
  });

  it('shows no band when the default room is already provisioned', async () => {
    const invoke = stubBridge();
    render(<App />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('room:ensure-default', { language: 'ko' }));
    await act(async () => {});
    expect(screen.queryByTestId('default-room-failed')).toBeNull();
    expect(screen.queryByTestId('default-room-restore-incomplete')).toBeNull();
  });

  it('explains the missing default room when no AI is connected and no room exists', async () => {
    stubBridge({ ensureDefault: { status: 'no_providers' }, rooms: [], summaries: [] });
    render(<App />);
    expect(await screen.findByText(ko.messenger.emptyState.noConversationsNoAi)).toBeTruthy();
    expect(screen.getByTestId('chat-empty-provider')).toBeTruthy();
  });

  it('keeps an archived room selection while its list is loading and renders it read-only', async () => {
    let finishRooms: (rooms: Channel[]) => void = () => {};
    const pendingRooms = new Promise<Channel[]>((resolve) => { finishRooms = resolve; });
    const archived = { ...defaultRoom, id: 'archived-room', kind: 'user' as const, name: 'Old story',
      isChatRoom: true, archivedAt: 123, readOnly: true };
    stubBridge({ rooms: pendingRooms });
    useActiveChannelStore.setState({ globalChannelId: archived.id, selectedScope: 'global' });
    render(<App />);
    await act(async () => {});
    expect(useActiveChannelStore.getState().globalChannelId).toBe(archived.id);
    await act(async () => { finishRooms([archived]); });
    expect(await screen.findByTestId('room-archived-notice')).toBeTruthy();
    expect(screen.getByTestId('composer-textarea').hasAttribute('disabled')).toBe(true);
    expect(useActiveChannelStore.getState().globalChannelId).toBe(archived.id);
  });
  it('opens the most recent active room when nothing valid is selected (spec 2026-10-08 F1)', async () => {
    const room = (id: string, createdAt: number): Channel => ({
      ...defaultRoom, id, kind: 'user', name: id, isChatRoom: true, archivedAt: null, createdAt,
    });
    const older = room('room-older', 10);
    const newer = room('room-newer', 5);
    stubBridge({
      rooms: [older, newer],
      summaries: [{ ...summary(older, 'room', []), lastActivityAt: 100 },
        { ...summary(newer, 'room', []), lastActivityAt: 200 }],
    });
    render(<App />);
    await waitFor(() => expect(useActiveChannelStore.getState().globalChannelId).toBe('room-newer'));
    await waitFor(() => {
      expect(screen.getByTestId('thread').getAttribute('data-channel-id')).toBe('room-newer');
    });
  });

  it('selects nothing and offers a new room when no conversation is left', async () => {
    stubBridge({ rooms: [], summaries: [] });
    useActiveChannelStore.setState({ globalChannelId: 'deleted-general', selectedScope: 'global' });
    render(<App />);
    expect(await screen.findByTestId('thread-no-conversations')).toBeTruthy();
    expect(useActiveChannelStore.getState().globalChannelId).toBeNull();
  });

  it('opens the default room with no projects and no forced work onboarding', async () => {
    expect(DEFAULT_APP_VIEW).toBe('messenger');
    const invoke = stubBridge();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('thread').getAttribute('data-channel-id')).toBe(defaultRoom.id);
    });
    expect(screen.getByTestId('composer')).toBeTruthy();
    expect(screen.queryByTestId('onboarding-page')).toBeNull();
    expect(screen.queryByTestId('sidebar-section-projects')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dashboard' })).toBeNull();
    expect(invoke.mock.calls.map(([channel]) => channel).filter((channel) =>
      /^(project|queue|meeting|approval|execution|handoff):/.test(channel))).toEqual([]);
  });

  it('replaces a saved legacy DM with the latest room without displaying a DM entry', async () => {
    stubBridge();
    useActiveChannelStore.setState({ globalChannelId: dm.id, selectedScope: 'global' });
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('thread').getAttribute('data-channel-id')).toBe(defaultRoom.id);
    });
    expect(useActiveChannelStore.getState().globalChannelId).toBe(defaultRoom.id);
    expect(document.querySelector('[data-testid="chat-list-row"][data-kind="dm"]')).toBeNull();
  });

  it('falls back from a missing saved DM after authoritative lists load', async () => {
    stubBridge();
    useActiveChannelStore.setState({ globalChannelId: 'missing-dm', selectedScope: 'global' });
    render(<App />);
    await waitFor(() => {
      expect(useActiveChannelStore.getState().globalChannelId).toBe(defaultRoom.id);
      expect(screen.getByTestId('thread').getAttribute('data-channel-id')).toBe(defaultRoom.id);
    });
  });

  it('switches a saved global channel out of a legacy project scope', async () => {
    stubBridge();
    useActiveChannelStore.setState({ globalChannelId: dm.id, selectedScope: 'project' });
    render(<App />);
    await waitFor(() => expect(useActiveChannelStore.getState().selectedScope).toBe('global'));
    await waitFor(() => expect(useActiveChannelStore.getState().globalChannelId).toBe(defaultRoom.id));
  });

  it('does not restore a legacy DM saved in the old project slot', async () => {
    stubBridge();
    localStorage.setItem('rolestra.activeProject.v1', JSON.stringify({
      state: { activeProjectId: 'legacy-project' }, version: 0,
    }));
    useActiveChannelStore.setState({
      channelIdByProject: { 'legacy-project': dm.id },
      globalChannelId: null,
      selectedScope: 'project',
    });
    render(<App />);
    await waitFor(() => {
      expect(document.querySelector('[data-testid="chat-list-row"][data-kind="room"]')).not.toBeNull();
    });
    await waitFor(() => {
      expect(useActiveChannelStore.getState().globalChannelId).toBe(defaultRoom.id);
      expect(screen.getByTestId('thread').getAttribute('data-channel-id')).toBe(defaultRoom.id);
    });
  });

  // Follow-up: chat and settings are the only rail entries; legacy DMs stay hidden.
  it('shows the chat list and the rail without a top bar', async () => {
    stubBridge();
    render(<App />);
    expect(await screen.findByTestId('chat-list')).toBeTruthy();
    const navIds = [...document.querySelectorAll('[data-nav-id]')].map((node) => node.getAttribute('data-nav-id'));
    expect(navIds).toEqual(['messenger', 'settings']);
    expect(screen.queryByTestId('shell-topbar')).toBeNull();
    expect(screen.queryByTestId('shell-topbar-search')).toBeNull();
    await waitFor(() => {
      expect(document.querySelectorAll('[data-testid="chat-list-row"]').length).toBe(1);
    });
  });

  // spec 2026-10-01-messenger-redesign.md R5-7: AI add lives only in
  // settings → AI. The empty chat shows guidance and a link there.
  it('has no AI add button outside settings; the empty chat links to the settings AI tab', async () => {
    stubBridge();
    render(<App />);

    expect(await screen.findByTestId('chat-empty-provider')).toBeTruthy();
    expect(screen.queryByTestId('chat-connect-provider')).toBeNull();
    expect(screen.queryByTestId('provider-connect-dialog')).toBeNull();

    act(() => { screen.getByTestId('chat-empty-connect').click(); });

    expect(await screen.findByTestId('settings-tab-ai')).toBeTruthy();
    expect(useAppViewStore.getState().view).toBe('settings');
    expect(window.location.hash).toBe('#settings/ai');
    expect(screen.getByTestId('settings-ai-add')).toBeTruthy();
    expect(screen.queryByTestId('provider-connect-dialog')).toBeNull();
  });

  // The saved language is applied before the app mounts, so English users
  // see English and get an English-named default room.
  describe('saved display language', () => {
    function renderGatedApp(): void {
      render(<ErrorBoundary><SavedLanguageGate><App /></SavedLanguageGate></ErrorBoundary>);
    }

    it('starts in the saved language and asks for the default room in it', async () => {
      const invoke = stubBridge({ savedLanguage: 'en' });
      renderGatedApp();
      const guidance = await screen.findByTestId('chat-empty-provider');
      expect(guidance.textContent).toContain(en.chat.emptyProviders);
      expect(guidance.textContent).not.toContain(ko.chat.emptyProviders);
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('room:ensure-default', { language: 'en' }));
      expect(invoke).not.toHaveBeenCalledWith('room:ensure-default', { language: 'ko' });
      const order = invoke.mock.calls.map(([channel]) => channel);
      expect(order.indexOf('config:get-language')).toBeLessThan(order.indexOf('room:ensure-default'));
    });

    it('shows the read failure instead of starting the app', async () => {
      const invoke = stubBridge({ savedLanguage: new Error('settings.language "fr" is not a supported language (ko, en)') });
      renderGatedApp();
      const fallback = await screen.findByTestId('error-boundary-fallback');
      expect(fallback.textContent).toContain('settings.language "fr" is not a supported language');
      expect(screen.queryByTestId('chat-list')).toBeNull();
      expect(invoke).not.toHaveBeenCalledWith('room:ensure-default', expect.anything());
    });
  });
});
