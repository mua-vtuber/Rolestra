import { beforeEach, describe, expect, it } from 'vitest';

import { channelBusy, channelHasActivity, useChatActivityStore } from '../chat-activity-store';

beforeEach(() => useChatActivityStore.getState().reset());

describe('chat activity store (spec 2026-10-01 F5)', () => {
  it('keeps one live entry per call and channel, and drops it on idle', () => {
    const { apply } = useChatActivityStore.getState();
    apply({ channelId: 'room', providerId: 'ai-1', callId: 'call-ai-1', phase: 'queued', kind: 'turn' });
    apply({ channelId: 'room', providerId: 'ai-1', callId: 'call-ai-1', phase: 'writing', kind: 'turn' });
    apply({ channelId: 'other', providerId: 'ai-2', callId: 'call-ai-2', phase: 'writing', kind: 'whisper', peerProviderId: 'ai-3' });

    expect(useChatActivityStore.getState().byChannel).toEqual({
      room: { 'call-ai-1': { callId: 'call-ai-1', providerId: 'ai-1', phase: 'writing', target: { kind: 'turn' } } },
      other: { 'call-ai-2': { callId: 'call-ai-2', providerId: 'ai-2', phase: 'writing', target: { kind: 'whisper', peerProviderId: 'ai-3' } } },
    });
    expect(channelHasActivity(useChatActivityStore.getState(), 'room')).toBe(true);

    apply({ channelId: 'room', providerId: 'ai-1', callId: 'call-ai-1', phase: 'idle', kind: 'turn' });
    expect(useChatActivityStore.getState().byChannel.room).toBeUndefined();
    expect(channelHasActivity(useChatActivityStore.getState(), 'room')).toBe(false);
    expect(channelHasActivity(useChatActivityStore.getState(), 'other')).toBe(true);
  });

  it('keeps a round call and a reply call of the same AI as two entries', () => {
    const { apply } = useChatActivityStore.getState();
    apply({ channelId: 'room', providerId: 'x', callId: 'a', phase: 'writing', kind: 'turn' });
    apply({ channelId: 'room', providerId: 'x', callId: 'b', phase: 'queued', kind: 'user_whisper' });

    expect(useChatActivityStore.getState().byChannel.room).toEqual({
      a: { callId: 'a', providerId: 'x', phase: 'writing', target: { kind: 'turn' } },
      b: { callId: 'b', providerId: 'x', phase: 'queued', target: { kind: 'user_whisper' } },
    });
    apply({ channelId: 'room', providerId: 'x', callId: 'a', phase: 'idle', kind: 'turn' });
    expect(Object.keys(useChatActivityStore.getState().byChannel.room ?? {})).toEqual(['b']);
  });

  it('channelBusy ignores user-whisper reply calls', () => {
    const { apply } = useChatActivityStore.getState();
    apply({ channelId: 'room', providerId: 'x', callId: 'r1', phase: 'writing', kind: 'user_whisper' });
    expect(channelBusy(useChatActivityStore.getState(), 'room')).toBe(false);
    expect(channelHasActivity(useChatActivityStore.getState(), 'room')).toBe(false);
  });

  it('ignores an idle event for a call it never saw start', () => {
    useChatActivityStore.getState().apply({ channelId: 'room', providerId: 'ai-1', callId: 'call-ai-1', phase: 'idle', kind: 'turn' });
    expect(useChatActivityStore.getState().byChannel).toEqual({});
  });
});

describe('chat round state (QA M1)', () => {
  it('stays busy between one turn\'s idle and the next turn while the round is active', () => {
    const { apply, applyRound } = useChatActivityStore.getState();
    applyRound({ channelId: 'room', active: true });
    apply({ channelId: 'room', providerId: 'ai-1', callId: 'call-ai-1', phase: 'writing', kind: 'turn' });
    apply({ channelId: 'room', providerId: 'ai-1', callId: 'call-ai-1', phase: 'idle', kind: 'turn' });
    expect(channelHasActivity(useChatActivityStore.getState(), 'room')).toBe(false);
    expect(channelBusy(useChatActivityStore.getState(), 'room')).toBe(true);
    expect(channelBusy(useChatActivityStore.getState(), 'other')).toBe(false);

    applyRound({ channelId: 'room', active: false });
    expect(channelBusy(useChatActivityStore.getState(), 'room')).toBe(false);
  });

  it('clears what is still shown for a channel when its round ends (QA m6)', () => {
    const { apply, applyRound } = useChatActivityStore.getState();
    applyRound({ channelId: 'room', active: true });
    apply({ channelId: 'room', providerId: 'ai-1', callId: 'call-ai-1', phase: 'queued', kind: 'turn' });
    applyRound({ channelId: 'room', active: false });
    expect(useChatActivityStore.getState().byChannel).toEqual({});
    expect(channelBusy(useChatActivityStore.getState(), 'room')).toBe(false);
  });

  it('clears only round calls when the round ends and keeps reply calls until their own idle', () => {
    const { apply, applyRound } = useChatActivityStore.getState();
    applyRound({ channelId: 'room', active: true });
    apply({ channelId: 'room', providerId: 'x', callId: 'turn-1', phase: 'writing', kind: 'turn' });
    apply({ channelId: 'room', providerId: 'y', callId: 'whisper-1', phase: 'writing', kind: 'whisper', peerProviderId: 'x' });
    apply({ channelId: 'room', providerId: 'x', callId: 'reply-1', phase: 'writing', kind: 'user_whisper' });
    apply({ channelId: 'other', providerId: 'z', callId: 'turn-2', phase: 'writing', kind: 'turn' });

    applyRound({ channelId: 'room', active: false });
    expect(useChatActivityStore.getState().byChannel).toEqual({
      room: { 'reply-1': { callId: 'reply-1', providerId: 'x', phase: 'writing', target: { kind: 'user_whisper' } } },
      other: { 'turn-2': { callId: 'turn-2', providerId: 'z', phase: 'writing', target: { kind: 'turn' } } },
    });
    expect(channelBusy(useChatActivityStore.getState(), 'room')).toBe(false);

    apply({ channelId: 'room', providerId: 'x', callId: 'reply-1', phase: 'idle', kind: 'user_whisper' });
    expect(useChatActivityStore.getState().byChannel.room).toBeUndefined();
  });

  it('starts from the reloaded list of active rounds', () => {
    useChatActivityStore.getState().setActiveRounds(['room', 'general']);
    expect(channelBusy(useChatActivityStore.getState(), 'room')).toBe(true);
    expect(channelBusy(useChatActivityStore.getState(), 'general')).toBe(true);
    useChatActivityStore.getState().setActiveRounds([]);
    expect(channelBusy(useChatActivityStore.getState(), 'room')).toBe(false);
  });
});
