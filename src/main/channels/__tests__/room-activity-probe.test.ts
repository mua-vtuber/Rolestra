import { describe, expect, it } from 'vitest';
import { createLateBoundActivityProbe } from '../room-activity-probe';

describe('createLateBoundActivityProbe', () => {
  it('throws a named error when used before bind', () => {
    const probe = createLateBoundActivityProbe();
    expect(() => probe.isRoundActive('c1')).toThrow(/RoomActivityProbe not bound: isRoundActive/);
    expect(() => probe.hasUserWhisperReplyRunning('c1')).toThrow(/RoomActivityProbe not bound: hasUserWhisperReplyRunning/);
    expect(() => probe.autoRunState('c1')).toThrow(/RoomActivityProbe not bound: autoRunState/);
    expect(() => probe.hasRunningVote('c1')).toThrow(/RoomActivityProbe not bound: hasRunningVote/);
    expect(() => probe.hasPendingUserBallot('c1')).toThrow(/RoomActivityProbe not bound: hasPendingUserBallot/);
  });

  it('delegates to bound parts', () => {
    const probe = createLateBoundActivityProbe();
    probe.bind({
      rounds: {
        isRoundActive: (id) => id === 'active',
        hasUserWhisperReplyRunning: (id) => id === 'reply',
      },
      autoRun: {
        autoRunState: (id) => (id === 'run' ? 'running' : 'idle'),
      },
      votes: {
        hasRunningVote: (id) => id === 'vote',
        hasPendingUserBallot: (id) => id === 'ballot',
      },
    });
    expect(probe.isRoundActive('active')).toBe(true);
    expect(probe.isRoundActive('other')).toBe(false);
    expect(probe.hasUserWhisperReplyRunning('reply')).toBe(true);
    expect(probe.autoRunState('run')).toBe('running');
    expect(probe.autoRunState('other')).toBe('idle');
    expect(probe.hasRunningVote('vote')).toBe(true);
    expect(probe.hasPendingUserBallot('ballot')).toBe(true);
  });

  it('throws when bound twice', () => {
    const probe = createLateBoundActivityProbe();
    const parts = {
      rounds: { isRoundActive: () => false, hasUserWhisperReplyRunning: () => false },
      autoRun: { autoRunState: () => 'idle' as const },
      votes: { hasRunningVote: () => false, hasPendingUserBallot: () => false },
    };
    probe.bind(parts);
    expect(() => probe.bind(parts)).toThrow(/already bound/i);
  });
});
