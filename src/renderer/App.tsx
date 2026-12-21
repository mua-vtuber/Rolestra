import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import './i18n';
import { NavRail, Shell } from './components/shell';
import type { NavRailItem } from './components/shell';
import { conversationLabel } from './features/chat-list/chat-list-model';
import { landingConversation } from './features/chat-list/landing-conversation';
import { MessengerPage } from './features/messenger/MessengerPage';
import { MessageSearchView } from './features/search/MessageSearchView';
import { SettingsView } from './features/settings/SettingsView';
import { requestSettingsTab } from './features/settings/settings-tab-route';
import { useChannelSummariesSync } from './hooks/use-channel-summaries-sync';
import { useChatActivityStream } from './hooks/use-chat-activity-stream';
import { useEnsureDefaultRoom } from './hooks/use-ensure-default-room';
import { useRoomStateStream } from './hooks/use-room-state-stream';
import { useGlobalChannelLists } from './hooks/use-global-channel-lists';
import { useMembers } from './hooks/use-members';
import { invoke } from './ipc/invoke';
import { useActiveChannelStore } from './stores/active-channel-store';
import { useAppViewStore, type AppView } from './stores/app-view-store';
import { useChannelSummaryStore } from './stores/channel-summary-store';
import { useDefaultRoomStore } from './stores/default-room-store';
import { useUserProfileStore } from './stores/user-profile-store';
import { notifyError } from './components/ErrorBoundary';

function readLegacyActiveProjectId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem('rolestra.activeProject.v1');
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { state?: { activeProjectId?: unknown } };
    return typeof parsed.state?.activeProjectId === 'string'
      ? parsed.state.activeProjectId : null;
  } catch {
    return null;
  }
}

export function App() {
  const { t } = useTranslation();
  const view = useAppViewStore((state) => state.view);
  const setView = useAppViewStore((state) => state.setView);
  const globalChannelId = useActiveChannelStore((state) => state.globalChannelId);
  const channelIdByProject = useActiveChannelStore((state) => state.channelIdByProject);
  const selectedScope = useActiveChannelStore((state) => state.selectedScope);
  const setGlobalChannelId = useActiveChannelStore((state) => state.setGlobalChannelId);
  const { authoritative } = useGlobalChannelLists();
  const { members } = useMembers();
  // Writing indicator state for every channel (spec 2026-10-01 F5).
  useChatActivityStream();
  // Per-room seat, options, game-owner, auto-run and viewer-changed streams (spec 2026-12-10 §6-2).
  useRoomStateStream();
  // Chat list rows: one read, then per-message patches (spec 2026-10-01 R4).
  useChannelSummariesSync();
  const summaries = useChannelSummaryStore((state) => state.summaries);
  // Provision the default chat room each time the chat view opens (spec 2026-10-20 4-5).
  useEnsureDefaultRoom(view === 'messenger');
  const defaultRoomStatus = useDefaultRoomStore((state) => state.status);
  const defaultRoomFailure = useDefaultRoomStore((state) => state.failureMessage);
  // The user's nickname, read once here for every screen that shows it
  // (spec 2026-10-22 user-nickname 8-3); the settings field reads it again.
  const loadUserProfile = useUserProfileStore((state) => state.load);
  useEffect(() => { void loadUserProfile(); }, [loadUserProfile]);
  const [search, setSearch] = useState<{ open: boolean; query: string }>({ open: false, query: '' });
  const legacyProjectId = useMemo(() => readLegacyActiveProjectId(), []);
  const legacyChannelId = legacyProjectId === null
    ? null : channelIdByProject[legacyProjectId] ?? null;

  useEffect(() => {
    if (globalChannelId !== null && selectedScope !== 'global') {
      setGlobalChannelId(globalChannelId);
    }
  }, [globalChannelId, selectedScope, setGlobalChannelId]);

  // Open a conversation only when nothing valid is selected: a restored
  // legacy selection, then the most recent active room; none
  // left shows "대화방이 없어요" (spec 2026-10-08 F1). A selected archived
  // room is in `authoritative`, so it stays selected.
  useEffect(() => {
    const selected = useActiveChannelStore.getState().globalChannelId;
    if (selected !== null && (authoritative === null ||
      authoritative.some((channel) => channel.id === selected))) return;
    const decision = landingConversation({
      channels: authoritative, summaries, legacyChannelId,
    });
    if (decision.kind === 'open') setGlobalChannelId(decision.channelId);
    else if (decision.kind === 'none' && selected !== null) setGlobalChannelId(null);
  }, [authoritative, summaries, legacyChannelId, setGlobalChannelId]);

  useEffect(() => {
    const arena = (window as unknown as { arena?: unknown }).arena;
    if (!arena) return;
    void invoke('config:take-startup-diagnostics', undefined).then(
      ({ settingsCorruption }) => {
        if (settingsCorruption === null) return;
        const reasonKey = settingsCorruption.reason === 'invalid-json'
          ? 'app.startupDiagnostics.settingsCorruption.invalidJson'
          : settingsCorruption.reason === 'non-object'
            ? 'app.startupDiagnostics.settingsCorruption.nonObject'
            : 'app.startupDiagnostics.settingsCorruption.readError';
        const backupPath = settingsCorruption.backupPath
          ?? t('app.startupDiagnostics.settingsCorruption.noBackup');
        notifyError(t(reasonKey, { backupPath }));
      },
      (reason: unknown) => {
        console.warn('[rolestra] startup diagnostics failed', reason);
      },
    );
    // Startup diagnostic is deliberately read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearch((current) => ({ open: !current.open, query: '' }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const navItems = useMemo<NavRailItem[]>(() => [
    { id: 'messenger', icon: 'chat', label: t('chat.nav') },
    { id: 'settings', icon: 'settings', label: t('settings.title') },
  ], [t]);
  const railActive: AppView = view === 'settings' ? view : 'messenger';

  const selectChannelByUser = useActiveChannelStore((state) => state.selectChannelByUser);
  const openChannel = useCallback((channelId: string): void => {
    selectChannelByUser(channelId);
    setView('messenger');
  }, [selectChannelByUser, setView]);

  // AI add lives only in settings → AI (spec 2026-10-01 R5-7); the empty
  // chat guidance links there instead of opening the dialog itself.
  const openAiSettings = useCallback((): void => {
    requestSettingsTab('ai');
    setView('settings');
  }, [setView]);

  const channelLabel = useCallback((channelId: string): string | null => {
    const summary = summaries?.find((item) => item.channelId === channelId);
    return summary ? conversationLabel(summary) : null;
  }, [summaries]);

  return (
    <Shell nav={<NavRail items={navItems} activeId={railActive}
      onSelect={(id) => setView(id === 'settings' ? id : 'messenger')} />}>
      {view === 'settings' ? <SettingsView /> : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {members !== null && members.length === 0 ? (
            <div data-testid="chat-empty-provider" className="mx-4 mt-3 flex shrink-0 items-center justify-between gap-3 border border-border-soft px-4 py-3 [background:var(--color-panel-bg)] [clip-path:var(--clip-control)]">
              <span className="text-sm text-fg-muted">{t('chat.emptyProviders')}</span>
              <button type="button" data-testid="chat-empty-connect" onClick={openAiSettings}
                className="shrink-0 text-sm font-semibold text-brand-text underline-offset-2 hover:underline">
                {t('chat.openAiSettings')}
              </button>
            </div>
          ) : null}
          {defaultRoomStatus === 'restore_incomplete' ? (
            <div data-testid="default-room-restore-incomplete" role="alert" className="mx-4 mt-3 flex shrink-0 items-center justify-between gap-3 border border-border-soft px-4 py-3 [background:var(--color-panel-bg)] [clip-path:var(--clip-control)]">
              <span className="text-sm text-fg-muted">{t('rooms.defaultRoomRestoreIncomplete')}</span>
              <button type="button" data-testid="default-room-open-settings" onClick={openAiSettings}
                className="shrink-0 text-sm font-semibold text-brand-text underline-offset-2 hover:underline">
                {t('rooms.defaultRoomOpenSettings')}
              </button>
            </div>
          ) : null}
          {defaultRoomFailure !== null ? (
            <div data-testid="default-room-failed" role="alert" className="mx-4 mt-3 flex shrink-0 items-center gap-3 border border-border-soft px-4 py-3 [background:var(--color-panel-bg)] [clip-path:var(--clip-control)]">
              <span className="text-sm text-danger-text">{t('rooms.defaultRoomFailed', { message: defaultRoomFailure })}</span>
            </div>
          ) : null}
          <MessengerPage className="min-h-0 flex-1"
            onSearchMessages={(query) => setSearch({ open: true, query })} />
        </div>
      )}
      <MessageSearchView open={search.open}
        onOpenChange={(open) => setSearch((current) => ({ ...current, open }))}
        scope={{ kind: 'chats' }} initialQuery={search.query} channelLabel={channelLabel}
        onNavigate={(channelId) => openChannel(channelId)} />
    </Shell>
  );
}
