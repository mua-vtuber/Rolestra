/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StreamEventType } from '../../../shared/stream-events';
import * as errorBoundary from '../../components/ErrorBoundary';
import { useRoomAutoRunStore } from '../../stores/room-auto-run-store';
import { useRoomStateStore } from '../../stores/room-state-store';
import { useRoomStateStream } from '../use-room-state-stream';
import { useRoomViewerRefresh } from '../use-room-viewer-refresh';

vi.mock('../../ipc/invoke', () => ({
  invoke: vi.fn(),
}));

const reloadSummariesMock = vi.fn();
vi.mock('../use-channel-summaries-sync', () => ({
  reloadChannelSummaries: () => reloadSummariesMock(),
}));

import { invoke } from '../../ipc/invoke';

type StreamListener = (payload: unknown) => void;

function stubStreamBridge() {
  const listeners = new Map<string, Set<StreamListener>>();
  const onStream = vi.fn((type: StreamEventType, cb: StreamListener) => {
    let set = listeners.get(type);
    if (!set) {
      set = new Set();
      listeners.set(type, set);
    }
    set.add(cb);
    return () => { set?.delete(cb); };
  });
  Object.defineProperty(window, 'arena', {
    configurable: true,
    value: { invoke: vi.fn(), onStream, platform: 'win32' },
  });
  return {
    emit(type: StreamEventType, payload: unknown) {
      for (const cb of listeners.get(type) ?? []) cb(payload);
    },
  };
}

afterEach(() => {
  useRoomStateStore.getState().reset();
  useRoomAutoRunStore.getState().reset();
  vi.clearAllMocks();
});

describe('useRoomStateStream and useRoomViewerRefresh', () => {
  it('reloads hasModelContext on a channel message only while it is false', async () => {
    const bridge = stubStreamBridge();
    vi.mocked(invoke).mockResolvedValueOnce({
      state: { kind: 'idle' },
      hasModelContext: true,
    } as never);

    useRoomAutoRunStore.setState({
      byRoom: { 'room-1': { state: { kind: 'idle' }, hasModelContext: false, loaded: true } },
    });

    renderHook(() => useRoomStateStream());

    await act(async () => {
      bridge.emit('stream:channel-message', {
        message: { id: 'm1', channelId: 'room-1', role: 'system', authorKind: 'system', authorId: 'system', content: 'narration', meta: null, createdAt: 1, meetingId: null },
      });
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(useRoomAutoRunStore.getState().byRoom['room-1']?.hasModelContext).toBe(true);

    // Once true, further channel messages must not trigger another room:get-auto-run
    await act(async () => {
      bridge.emit('stream:channel-message', {
        message: { id: 'm2', channelId: 'room-1', role: 'assistant', authorKind: 'member', authorId: 'ai', content: 'hi', meta: null, createdAt: 2, meetingId: null },
      });
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('shows the notice_write_failed toast when stream:room-auto-run carries stopReason', () => {
    const bridge = stubStreamBridge();
    const notifySpy = vi.spyOn(errorBoundary, 'notifyError').mockImplementation(() => 'toast-id');

    renderHook(() => useRoomStateStream());
    act(() => {
      bridge.emit('stream:room-auto-run', {
        channelId: 'room-1',
        state: { kind: 'idle' },
        stopReason: 'notice_write_failed',
      });
    });

    expect(useRoomAutoRunStore.getState().byRoom['room-1']?.state).toEqual({ kind: 'idle' });
    expect(notifySpy).toHaveBeenCalledTimes(1);
    notifySpy.mockRestore();
  });

  it('viewer-changed refetches the room messages and the summaries', () => {
    const bridge = stubStreamBridge();
    const refreshRoom1 = vi.fn();
    const refreshRoom2 = vi.fn();

    renderHook(() => useRoomStateStream());
    renderHook(() => useRoomViewerRefresh('room-1', refreshRoom1));
    renderHook(() => useRoomViewerRefresh('room-2', refreshRoom2));

    act(() => {
      bridge.emit('stream:room-viewer-changed', { channelId: 'room-1' });
    });

    expect(refreshRoom1).toHaveBeenCalledTimes(1);
    expect(refreshRoom2).not.toHaveBeenCalled();
    expect(reloadSummariesMock).toHaveBeenCalledTimes(1);
  });
});
