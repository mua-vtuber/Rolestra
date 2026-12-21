// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { i18next } from '../../i18n';
import { invoke } from '../../ipc/invoke';
import { useActiveChannelStore } from '../../stores/active-channel-store';
import { useDefaultRoomStore } from '../../stores/default-room-store';
import { notifyChannelsChanged } from '../channel-invalidation-bus';
import { resolveRequestLocale, useEnsureDefaultRoom } from '../use-ensure-default-room';
import type { ChatRoom } from '../../../shared/chat-room-types';
import { chatChannelForTest } from '../../../test-utils/channel-fixture';

vi.mock('../../ipc/invoke', () => ({ invoke: vi.fn() }));
vi.mock('../channel-invalidation-bus', () => ({ notifyChannelsChanged: vi.fn(async () => {}) }));

const invokeMock = vi.mocked(invoke) as unknown as ReturnType<typeof vi.fn>;
const notifyMock = vi.mocked(notifyChannelsChanged);

function roomRow(id: string): ChatRoom {
  return {
    ...chatChannelForTest({ id, projectId: null, name: 'Default', kind: 'user', isChatRoom: true, createdAt: 1, readOnly: false }),
    isChatRoom: true,
    archivedAt: null,
    userSeat: 'player',
    options: { whisperVisibility: 'visible', progressionMode: 'manual' },
    gameOwner: null,
    seatError: null,
  };
}

beforeEach(async () => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({ status: 'already_provisioned' });
  notifyMock.mockClear();
  useDefaultRoomStore.setState({ status: 'idle', failureMessage: null });
  useActiveChannelStore.setState({ channelIdByProject: {}, globalChannelId: null, selectedScope: 'project', userSelectionCount: 0 });
  await i18next.changeLanguage('ko');
});
afterEach(() => { cleanup(); });

describe('resolveRequestLocale', () => {
  it.each([['ko', 'ko'], ['en', 'en'], ['ko-KR', 'ko'], ['en-US', 'en'], ['fr', 'ko'], [undefined, 'ko']] as const)(
    'maps %s to %s', (language, expected) => {
      expect(resolveRequestLocale(language)).toBe(expected);
    });
});

describe('useEnsureDefaultRoom', () => {
  it('sends the resolved supported locale when i18n reports a region tag', async () => {
    await i18next.changeLanguage('ko-KR');
    renderHook(() => useEnsureDefaultRoom(true));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('room:ensure-default', { language: 'ko' }));
  });

  it('does nothing while the chat view is not active', async () => {
    renderHook(() => useEnsureDefaultRoom(false));
    await act(async () => {});
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('opens the created room after refreshing the room list', async () => {
    invokeMock.mockResolvedValueOnce({ status: 'created', room: roomRow('def') });
    const setSpy = vi.spyOn(useActiveChannelStore.getState(), 'setGlobalChannelId');
    renderHook(() => useEnsureDefaultRoom(true));
    await waitFor(() => expect(useActiveChannelStore.getState().globalChannelId).toBe('def'));
    expect(notifyMock.mock.invocationCallOrder[0]).toBeLessThan(setSpy.mock.invocationCallOrder[0]!);
    expect(useDefaultRoomStore.getState().status).toBe('created');
  });

  it('keeps one request in flight and asks again when the chat view opens again', async () => {
    let finish: (value: unknown) => void = () => {};
    invokeMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { rerender } = renderHook(({ on }) => useEnsureDefaultRoom(on), { initialProps: { on: true } });
    rerender({ on: true });
    expect(invokeMock).toHaveBeenCalledTimes(1);
    // Closing and reopening the view while the first request is still open
    // must not start a second one.
    rerender({ on: false });
    rerender({ on: true });
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(useDefaultRoomStore.getState().status).toBe('pending');
    await act(async () => { finish({ status: 'already_provisioned' }); });
    expect(useDefaultRoomStore.getState().status).toBe('already_provisioned');
    rerender({ on: false });
    rerender({ on: true });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
  });

  it.each(['no_providers', 'restore_incomplete'] as const)('records the %s status', async (status) => {
    invokeMock.mockResolvedValueOnce({ status });
    renderHook(() => useEnsureDefaultRoom(true));
    await waitFor(() => expect(useDefaultRoomStore.getState().status).toBe(status));
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it('records failed with its cause when the request is rejected', async () => {
    invokeMock.mockRejectedValueOnce(new Error('too many AIs: 65'));
    renderHook(() => useEnsureDefaultRoom(true));
    await waitFor(() => expect(useDefaultRoomStore.getState().status).toBe('failed'));
    expect(useDefaultRoomStore.getState().failureMessage).toBe('too many AIs: 65');
  });

  it('clears a previous failure cause when a later request succeeds', async () => {
    useDefaultRoomStore.setState({ status: 'failed', failureMessage: 'old cause' });
    renderHook(() => useEnsureDefaultRoom(true));
    await waitFor(() => expect(useDefaultRoomStore.getState().status).toBe('already_provisioned'));
    expect(useDefaultRoomStore.getState().failureMessage).toBeNull();
  });

  it('does not override a room the user opened while the request was in flight', async () => {
    let finish: (value: unknown) => void = () => {};
    invokeMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    renderHook(() => useEnsureDefaultRoom(true));
    act(() => { useActiveChannelStore.getState().selectChannelByUser('user-picked'); });
    await act(async () => { finish({ status: 'created', room: roomRow('def') }); });
    expect(useDefaultRoomStore.getState().status).toBe('created');
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(useActiveChannelStore.getState().globalChannelId).toBe('user-picked');
  });

  it('still opens the created room over an automatic landing selection', async () => {
    let finish: (value: unknown) => void = () => {};
    invokeMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    renderHook(() => useEnsureDefaultRoom(true));
    act(() => { useActiveChannelStore.getState().setGlobalChannelId('landing-room'); });
    await act(async () => { finish({ status: 'created', room: roomRow('def') }); });
    expect(useActiveChannelStore.getState().globalChannelId).toBe('def');
  });
});
