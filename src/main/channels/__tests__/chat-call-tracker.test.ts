/**
 * One room can run a round turn and several user-whisper reply calls at once
 * (spec 2026-10-18 8-4): the tracker keeps each call apart by its callId and
 * each channel's abort controllers apart from other channels'.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ChatCallTracker, type TrackedChatCall } from '../chat-call-tracker';
import type { ChatTurnCall } from '../chat-room-turns';

const trackedCall = (callId: string): TrackedChatCall => ({ callId, turn: { providerId: callId } as ChatTurnCall });

describe('ChatCallTracker', () => {
  let tracker: ChatCallTracker;
  beforeEach(() => { tracker = new ChatCallTracker(); });

  it('keeps two calls of one channel apart by callId', () => {
    const a = trackedCall('a');
    const b = trackedCall('b');
    tracker.markActive('room', a);
    tracker.markActive('room', b);
    expect(tracker.release('room', a.callId)).toBe(a);
    expect(tracker.release('room', a.callId)).toBeUndefined();
    expect(tracker.releaseChannel('room')).toEqual([b]);
    expect(tracker.releaseChannel('room')).toEqual([]);
  });

  it('keeps one call listed once when it is marked again (queued, then writing)', () => {
    const a = trackedCall('a');
    tracker.markActive('room', a);
    tracker.markActive('room', a);
    expect(tracker.releaseChannel('room')).toEqual([a]);
  });

  it('aborts every controller of one channel and leaves other channels running', () => {
    const first = new AbortController();
    const second = new AbortController();
    const other = new AbortController();
    tracker.addController('room', first);
    tracker.addController('room', second);
    tracker.addController('other', other);

    tracker.abortChannel('room');

    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(true);
    expect(other.signal.aborted).toBe(false);
  });

  it('no longer aborts a controller once it was removed', () => {
    const done = new AbortController();
    tracker.addController('room', done);
    tracker.removeController('room', done);
    tracker.abortChannel('room');
    expect(done.signal.aborted).toBe(false);
  });

  it('aborts every controller of every channel', () => {
    const first = new AbortController();
    const other = new AbortController();
    tracker.addController('room', first);
    tracker.addController('other', other);

    tracker.abortAll();

    expect(first.signal.aborted).toBe(true);
    expect(other.signal.aborted).toBe(true);
  });
});
