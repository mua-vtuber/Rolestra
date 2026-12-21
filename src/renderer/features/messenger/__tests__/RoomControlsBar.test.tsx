// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { i18next } from '../../../i18n';
import { notifyError } from '../../../components/ErrorBoundary';
import { useRoomAutoRunStore } from '../../../stores/room-auto-run-store';
import { useRoomStateStore, type RoomControlState } from '../../../stores/room-state-store';
import { useUserProfileStore } from '../../../stores/user-profile-store';
import { ThemeProvider } from '../../../theme/theme-provider';
import { roomControlRejectedMessage } from '../../../../shared/room-control-types';
import { WhisperHideToggle } from '../WhisperHideToggle';
import { SeatToggle } from '../SeatToggle';
import { RoomProgressControls } from '../RoomProgressControls';
import { RoomOptionsDialog } from '../RoomOptionsDialog';
import { UserMemberRow } from '../UserMemberRow';
import type { RoomControlInputs } from '../room-control-state';

vi.mock('../../../components/ErrorBoundary', () => ({
  notifyError: vi.fn(),
}));

const t = i18next.t.bind(i18next);

function makeInputs(
  overrides: Omit<Partial<RoomControlInputs>, 'room'> & { room?: Partial<RoomControlState> } = {},
): RoomControlInputs {
  return {
    room: {
      userSeat: 'player',
      options: { whisperVisibility: 'visible', progressionMode: 'manual' },
      gameOwner: null,
      seatError: null,
      ...overrides.room,
    },
    archived: overrides.archived ?? false,
    autoRun: overrides.autoRun ?? { kind: 'idle' },
    roundActive: overrides.roundActive ?? false,
    votePendingForUser: overrides.votePendingForUser ?? false,
    voteRunning: overrides.voteRunning ?? false,
    hasModelContext: overrides.hasModelContext ?? true,
  };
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
  useUserProfileStore.setState({ state: null, error: null, loading: false });
});

describe('WhisperHideToggle', () => {
  it('shows the tooltip text and is disabled with the archived reason in an archived room', () => {
    vi.stubGlobal('arena', { invoke: vi.fn() });
    render(<WhisperHideToggle channelId="r1" inputs={makeInputs({ archived: true })} />);
    const toggle = screen.getByTestId('room-whisper-hide-toggle');
    expect(toggle.hasAttribute('disabled')).toBe(true);
    expect(toggle.getAttribute('title')).toBe(t('room.whisperHide.tooltip'));
    expect(screen.getByTestId('room-whisper-hide-reason').textContent).toBe(t('room.whisperHide.disabled.archived'));
  });

  it('shows a toast with the feature message when main rejects toggling', async () => {
    const invoke = vi.fn(async () => {
      throw new Error(roomControlRejectedMessage('room_options_round_running', 'r1'));
    });
    vi.stubGlobal('arena', { invoke });
    render(<WhisperHideToggle channelId="r1" inputs={makeInputs()} />);
    fireEvent.click(screen.getByTestId('room-whisper-hide-toggle'));
    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(t('room.options.rejected.room_options_round_running'));
    });
  });
});

describe('SeatToggle', () => {
  it('is disabled with each reason and offers go-to-vote when a ballot is pending', () => {
    vi.stubGlobal('arena', { invoke: vi.fn() });
    const goToVote = vi.fn();
    const view = render(<SeatToggle channelId="r1" inputs={makeInputs({ roundActive: true })} onGoToVote={goToVote} />);
    expect(screen.getByTestId('room-seat-toggle').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('room-seat-disabled-reason').textContent).toBe(t('room.seat.disabled.roundRunning'));

    view.rerender(<SeatToggle channelId="r1" inputs={makeInputs({ votePendingForUser: true })} onGoToVote={goToVote} />);
    expect(screen.getByTestId('room-seat-disabled-reason').textContent).toBe(t('room.seat.disabled.votePending'));
    fireEvent.click(screen.getByTestId('room-seat-go-to-vote'));
    expect(goToVote).toHaveBeenCalledTimes(1);
  });

  it('shows a toast when main rejects seat change', async () => {
    const invoke = vi.fn(async () => {
      throw new Error(roomControlRejectedMessage('seat_change_vote_pending', 'r1'));
    });
    vi.stubGlobal('arena', { invoke });
    render(<SeatToggle channelId="r1" inputs={makeInputs()} />);
    fireEvent.click(screen.getByTestId('room-seat-toggle'));
    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(t('room.seat.rejected.seat_change_vote_pending'));
    });
  });
});

describe('RoomProgressControls', () => {
  it('shows advance only for a manual spectator, play/pause and counter for auto rooms, and nothing while a game owns the room', () => {
    vi.stubGlobal('arena', { invoke: vi.fn() });
    const view = render(<RoomProgressControls channelId="r1" inputs={makeInputs({ room: { userSeat: 'player' } })} />);
    expect(screen.queryByTestId('room-advance-round')).toBeNull();
    expect(screen.queryByTestId('room-auto-run-toggle')).toBeNull();

    view.rerender(<RoomProgressControls channelId="r1" inputs={makeInputs({ room: { userSeat: 'spectator' } })} />);
    expect(screen.getByTestId('room-advance-round').hasAttribute('disabled')).toBe(false);

    view.rerender(<RoomProgressControls channelId="r1" inputs={makeInputs({
      room: { userSeat: 'spectator', options: { whisperVisibility: 'visible', progressionMode: 'auto', autoRoundLimit: 5 } },
      autoRun: { kind: 'running', runId: 'run-1', roundsDone: 2, limit: 5 },
    })} />);
    expect(screen.getByTestId('room-auto-run-toggle').textContent).toBe(t('room.progress.pause'));
    expect(screen.getByTestId('room-auto-run-counter').textContent).toBe(t('room.progress.counter', { done: 2, limit: 5 }));

    view.rerender(<RoomProgressControls channelId="r1" inputs={makeInputs({
      room: { userSeat: 'spectator', gameOwner: { game: 'mafia', gameId: 'g1' } },
    })} />);
    expect(screen.queryByTestId('room-advance-round')).toBeNull();
    expect(screen.queryByTestId('room-auto-run-toggle')).toBeNull();
  });

  it('starts disabled with the round_no_context hint when hasModelContext is false and enables after store reloads true', () => {
    vi.stubGlobal('arena', { invoke: vi.fn() });
    const view = render(<RoomProgressControls channelId="r1" inputs={makeInputs({
      room: { userSeat: 'spectator' }, hasModelContext: false,
    })} />);
    expect(screen.getByTestId('room-advance-round').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('room-progress-reason').textContent).toBe(t('room.progress.needNarrationFirst'));

    act(() => {
      view.rerender(<RoomProgressControls channelId="r1" inputs={makeInputs({
        room: { userSeat: 'spectator' }, hasModelContext: true,
      })} />);
    });
    expect(screen.getByTestId('room-advance-round').hasAttribute('disabled')).toBe(false);
    expect(screen.queryByTestId('room-progress-reason')).toBeNull();
  });
});

describe('RoomOptionsDialog', () => {
  it('has no whisper field and sends progression and limit', async () => {
    const invoke = vi.fn(async () => ({ options: { whisperVisibility: 'visible', progressionMode: 'auto', autoRoundLimit: 7 } }));
    vi.stubGlobal('arena', { invoke });
    const onOpenChange = vi.fn();
    render(<RoomOptionsDialog open channelId="r1" inputs={makeInputs()} onOpenChange={onOpenChange} />);
    expect(screen.queryByTestId('room-options-whisper')).toBeNull();
    fireEvent.click(screen.getByTestId('room-options-progression-auto'));
    fireEvent.change(screen.getByTestId('room-options-auto-limit'), { target: { value: '7' } });
    fireEvent.click(screen.getByTestId('room-options-save'));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('room:update-options', {
        channelId: 'r1', progressionMode: 'auto', autoRoundLimit: 7,
      });
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('UserMemberRow spectator badge', () => {
  it('shows the spectator badge when the user seat is spectator', () => {
    vi.stubGlobal('arena', { invoke: vi.fn() });
    useUserProfileStore.setState({ state: { nickname: 'Mina', modelName: 'Mina' }, error: null });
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
    render(
      <ThemeProvider>
        <ul>
          <UserMemberRow channelId="r1" archived={false} votePendingForUser={false} onSetNickname={vi.fn()} />
        </ul>
      </ThemeProvider>,
    );
    expect(screen.getByTestId('member-row-user-seat-badge').textContent).toBe(t('room.seat.badgeSpectator'));
  });
});
