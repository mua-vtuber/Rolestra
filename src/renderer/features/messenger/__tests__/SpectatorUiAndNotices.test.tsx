// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { i18next } from '../../../i18n';
import { notifyError } from '../../../components/ErrorBoundary';
import { useChatActivityStore } from '../../../stores/chat-activity-store';
import { useRoomAutoRunStore } from '../../../stores/room-auto-run-store';
import { useRoomStateStore } from '../../../stores/room-state-store';
import { useUserProfileStore } from '../../../stores/user-profile-store';
import { ThemeProvider } from '../../../theme/theme-provider';
import { DEFAULT_MODE, DEFAULT_THEME, useThemeStore } from '../../../theme/theme-store';
import type { ThemeKey } from '../../../theme/theme-tokens';
import type { ChannelSummary } from '../../../../shared/channel-summary-types';
import type { Message as ChannelMessage } from '../../../../shared/message-types';
import { roomControlRejectedMessage } from '../../../../shared/room-control-types';
import { previewText } from '../../chat-list/chat-list-model';
import { toLastMessage } from '../../chat-list/summary-patch';
import { OpenVoteDialog } from '../../votes/OpenVoteDialog';
import { Composer } from '../Composer';
import { isNoticeRow } from '../message-rows';
import { NarrationComposer } from '../NarrationComposer';
import { PassTurnButton } from '../PassTurnButton';
import { SystemMessage } from '../SystemMessage';
import { useComposerWhisper } from '../use-composer-whisper';

vi.mock('../../../components/ErrorBoundary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../components/ErrorBoundary')>();
  return {
    ...actual,
    notifyError: vi.fn(),
  };
});

const t = i18next.t.bind(i18next);

function makeMessage(overrides: Partial<ChannelMessage> = {}): ChannelMessage {
  return {
    id: 'm1',
    channelId: 'r1',
    meetingId: null,
    authorId: 'system',
    authorKind: 'system',
    role: 'system',
    content: '',
    meta: null,
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeSummary(lastMessage: ChannelSummary['lastMessage']): ChannelSummary {
  return {
    channelId: 'r1',
    kind: 'room',
    name: 'Room',
    archivedAt: null,
    participants: [{ providerId: 'ai-a', displayName: 'Alice' }],
    lastMessage,
    lastActivityAt: 1_700_000_000_000,
    unreadCount: 0,
  };
}

function renderWithTheme(themeKey: ThemeKey, ui: React.ReactElement) {
  useThemeStore.setState({ themeKey, mode: 'dark' });
  return render(<ThemeProvider>{ui}</ThemeProvider>);
}

beforeEach(() => {
  void i18next.changeLanguage('ko');
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useRoomStateStore.getState().reset();
  useRoomAutoRunStore.getState().reset();
  useChatActivityStore.getState().reset();
  useUserProfileStore.setState({ state: null, error: null, loading: false });
  useThemeStore.setState({ themeKey: DEFAULT_THEME, mode: DEFAULT_MODE });
});

describe('Composer & NarrationComposer', () => {
  it('shows the narration input and switch link for a spectator and the normal input for a player', () => {
    vi.stubGlobal('arena', { invoke: vi.fn(), onStream: () => () => {} });
    useRoomStateStore.setState({
      rooms: {
        r1: {
          userSeat: 'spectator',
          options: { whisperVisibility: 'visible', progressionMode: 'manual' },
          gameOwner: null,
          seatError: null,
        },
      },
    });
    const view = renderWithTheme('tactical', <Composer channelId="r1" />);
    expect(screen.getByTestId('narration-textarea')).toBeTruthy();
    expect(screen.getByTestId('composer-switch-to-player').textContent).toBe(t('messenger.composer.switchToPlayer'));
    expect(screen.queryByTestId('composer-textarea')).toBeNull();

    useRoomStateStore.setState({
      rooms: {
        r1: {
          userSeat: 'player',
          options: { whisperVisibility: 'visible', progressionMode: 'manual' },
          gameOwner: null,
          seatError: null,
        },
      },
    });
    view.rerender(<ThemeProvider><Composer channelId="r1" /></ThemeProvider>);
    expect(screen.getByTestId('composer-textarea')).toBeTruthy();
    expect(screen.queryByTestId('narration-textarea')).toBeNull();
  });

  it('NarrationComposer posts narration, shows the queued hint while a round runs, and maps narration_invalid', async () => {
    const invoke = vi.fn()
      .mockResolvedValueOnce({ messageId: 'm-nar-1' })
      .mockRejectedValueOnce(new Error(roomControlRejectedMessage('narration_invalid', 'r1')))
      .mockRejectedValueOnce(new Error(roomControlRejectedMessage('seat_change_round_running', 'r1')));
    vi.stubGlobal('arena', { invoke });
    useChatActivityStore.setState({ activeRounds: { r1: true } });

    renderWithTheme('tactical', <NarrationComposer channelId="r1" />);
    expect(screen.getByTestId('narration-queued-hint').textContent).toBe(t('messenger.narration.queued'));

    fireEvent.change(screen.getByTestId('narration-textarea'), { target: { value: '갑자기 정전이 됐다' } });
    fireEvent.click(screen.getByTestId('narration-submit'));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('room:post-narration', { channelId: 'r1', text: '갑자기 정전이 됐다' });
    });

    fireEvent.change(screen.getByTestId('narration-textarea'), { target: { value: '두 번째 나레이션' } });
    fireEvent.click(screen.getByTestId('narration-submit'));
    expect((await screen.findByTestId('narration-error')).textContent).toBe(t('messenger.narration.rejected.narration_invalid'));

    fireEvent.click(screen.getByTestId('composer-switch-to-player'));
    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(t('room.seat.rejected.seat_change_round_running'));
    });
  });

  it('hides whisper candidates in useComposerWhisper for a spectator', () => {
    useRoomStateStore.setState({
      rooms: {
        r1: {
          userSeat: 'spectator',
          options: { whisperVisibility: 'visible', progressionMode: 'manual' },
          gameOwner: null,
          seatError: null,
        },
      },
    });
    let capturedMatches: unknown[] = [];
    function Probe() {
      const whisper = useComposerWhisper('r1', {
        status: 'ready',
        candidates: [{ providerId: 'ai-a', displayName: 'Alice' }],
      });
      capturedMatches = whisper.matches;
      return <div data-testid="probe">{whisper.matches.length}</div>;
    }
    render(<Probe />);
    expect(capturedMatches).toEqual([]);
  });
});

describe('PassTurnButton & OpenVoteDialog', () => {
  it('PassTurnButton is disabled with the auto-run reason while auto run runs', () => {
    vi.stubGlobal('arena', { invoke: vi.fn() });
    useRoomAutoRunStore.setState({
      byRoom: {
        r1: { state: { kind: 'running', runId: 'run-1', roundsDone: 1, limit: 5 }, hasModelContext: true, loaded: true },
      },
    });
    renderWithTheme('tactical', <PassTurnButton channelId="r1" />);
    expect(screen.getByTestId('chat-pass-turn').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('chat-pass-disabled-reason').textContent).toBe(t('messenger.pass.disabledByAutoRun'));
  });

  it('OpenVoteDialog disables participate for a spectator and warns that opening pauses auto run', () => {
    vi.stubGlobal('arena', { invoke: vi.fn() });
    useRoomStateStore.setState({
      rooms: {
        r1: {
          userSeat: 'spectator',
          options: { whisperVisibility: 'visible', progressionMode: 'auto', autoRoundLimit: 5 },
          gameOwner: null,
          seatError: null,
        },
      },
    });
    useRoomAutoRunStore.setState({
      byRoom: {
        r1: { state: { kind: 'running', runId: 'run-1', roundsDone: 1, limit: 5 }, hasModelContext: true, loaded: true },
      },
    });
    renderWithTheme('tactical', <OpenVoteDialog open channelId="r1" onOpenChange={vi.fn()} />);
    expect((screen.getByTestId('open-vote-participate') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId('open-vote-participate-disabled-spectator').textContent).toBe(
      t('messenger.vote.open.participateDisabledSpectator'),
    );
    expect(screen.getByTestId('open-vote-pauses-auto-run').textContent).toBe(t('messenger.vote.open.pausesAutoRun'));
  });
});

describe('New notices, vote_result parity & sidebar previews', () => {
  it.each(['tactical', 'retro'] as const)('renders seat_changed, narration, auto_run_stopped and neutral failure rows in %s', (theme) => {
    useUserProfileStore.setState({ state: { nickname: 'Mina', modelName: 'Mina' }, error: null });
    const rows = [
      makeMessage({ id: 'm1', content: 'seat_changed', meta: { chatSeatChanged: { seat: 'player' } } }),
      makeMessage({ id: 'm2', content: 'narration', meta: { chatNarration: { text: '갑자기 정전이 됐다' } } }),
      makeMessage({ id: 'm3', content: 'auto_run_stopped', meta: { chatAutoRunStopped: { reason: 'limit_reached', roundsDone: 3, limit: 3 } } }),
      makeMessage({ id: 'm4', authorId: 'ai-a', content: 'turn_failed_neutral', meta: { chatErrorNeutral: true } }),
      makeMessage({ id: 'm5', authorId: 'system', content: 'turn_failed_neutral', meta: { chatErrorNeutral: true } }),
    ];
    renderWithTheme(
      theme,
      <>
        {rows.map((msg) => (
          <SystemMessage key={msg.id} message={msg} speakerName={msg.authorId === 'ai-a' ? 'Alice' : null} />
        ))}
      </>,
    );
    const bodies = screen.getAllByTestId('system-message-body').map((el) => el.textContent);
    expect(bodies[0]).toContain(t('messenger.notice.seatChanged.player', { name: 'Mina' }));
    expect(bodies[1]).toContain('갑자기 정전이 됐다');
    expect(bodies[2]).toContain(t('messenger.notice.autoRunStopped.limit_reached', { rounds: 3, limit: 3 }));
    expect(bodies[3]).toContain(t('messenger.notice.turnFailedNeutral', { name: 'Alice' }));
    expect(bodies[4]).toContain(t('messenger.notice.turnFailedNeutralUnknown'));
  });

  it('renders the same result card for user and system vote_result rows', () => {
    const counts = { agree: 2, oppose: 1, abstain: 0, failed: 0 };
    const userRow = makeMessage({
      id: 'u1', authorId: 'user', authorKind: 'user', role: 'user', content: 'vote_result',
      meta: { chatVoteResult: { voteId: 'v1', title: '점심 메뉴', counts } },
    });
    const sysRow = makeMessage({
      id: 's1', authorId: 'system', authorKind: 'system', role: 'system', content: 'vote_result',
      meta: { chatVoteResult: { voteId: 'v1', title: '점심 메뉴', counts } },
    });
    renderWithTheme('tactical', (
      <>
        <SystemMessage message={userRow} />
        <SystemMessage message={sysRow} />
      </>
    ));
    const bodies = screen.getAllByTestId('system-message-body').map((el) => el.textContent);
    expect(bodies[0]).toBe(bodies[1]);
  });

  it('previewText and summary-patch handle every new notice and show narration verbatim', () => {
    const narration = makeMessage({ id: 'n1', content: 'narration', meta: { chatNarration: { text: '갑자기 정전이 됐다' } } });
    expect(previewText(t, makeSummary(toLastMessage(narration)))).toBe('갑자기 정전이 됐다');

    const seat = makeMessage({ id: 's1', content: 'seat_changed', meta: { chatSeatChanged: { seat: 'spectator' } } });
    expect(previewText(t, makeSummary(toLastMessage(seat)))).toBe(
      t('messenger.notice.seatChanged.spectator', { name: t('messenger.whisper.me') }),
    );

    const stopped = makeMessage({
      id: 'st1', content: 'auto_run_stopped',
      meta: { chatAutoRunStopped: { reason: 'round_failed', roundsDone: 1, limit: 5 } },
    });
    expect(previewText(t, makeSummary(toLastMessage(stopped)))).toBe(
      t('messenger.notice.autoRunStopped.round_failed', { rounds: 1, limit: 5 }),
    );

    const neutral = makeMessage({ id: 'nf1', authorId: 'ai-a', content: 'turn_failed_neutral', meta: { chatErrorNeutral: true } });
    expect(previewText(t, makeSummary(toLastMessage(neutral)))).toBe(
      t('messenger.notice.turnFailedNeutral', { name: 'Alice' }),
    );
    expect(isNoticeRow(makeMessage({
      id: 'nf2', authorId: 'ai-a', authorKind: 'member', role: 'system',
      content: 'turn_failed_neutral', meta: { chatErrorNeutral: true },
    }))).toBe(true);
  });
});
