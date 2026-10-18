import { beforeEach, describe, expect, it } from 'vitest';

import { useWhisperDraftStore } from '../whisper-draft-store';

beforeEach(() => useWhisperDraftStore.setState({ recipientByChannel: {}, textByChannel: {}, focusRequest: 0 }));

describe('whisper draft store (spec 2026-10-18 10-1, 10-2)', () => {
  it('keeps the whisper recipient per room', () => {
    useWhisperDraftStore.getState().setRecipient('room-a', 'x');
    const { recipientByChannel } = useWhisperDraftStore.getState();
    expect(recipientByChannel['room-a']).toBe('x');
    expect(recipientByChannel['room-b']).toBeUndefined();
  });

  it('clears the recipient of one room only', () => {
    const { setRecipient, clearRecipient } = useWhisperDraftStore.getState();
    setRecipient('room-a', 'x');
    setRecipient('room-b', 'y');
    clearRecipient('room-a');
    expect(useWhisperDraftStore.getState().recipientByChannel).toEqual({ 'room-b': 'y' });
  });

  it('setRecipient does not ask for focus', () => {
    useWhisperDraftStore.getState().setRecipient('room-a', 'x');
    expect(useWhisperDraftStore.getState().focusRequest).toBe(0);
  });

  it('replyTo replaces the recipient and bumps the focus request', () => {
    const { setRecipient, replyTo } = useWhisperDraftStore.getState();
    setRecipient('room-a', 'x');
    replyTo('room-a', 'y');
    expect(useWhisperDraftStore.getState().recipientByChannel['room-a']).toBe('y');
    expect(useWhisperDraftStore.getState().focusRequest).toBe(1);
    replyTo('room-a', 'y');
    expect(useWhisperDraftStore.getState().focusRequest).toBe(2);
  });

  it('keeps the unsent text per room and drops an emptied entry', () => {
    const { setText } = useWhisperDraftStore.getState();
    setText('room-a', 'public draft');
    setText('room-b', 'whisper body');
    expect(useWhisperDraftStore.getState().textByChannel).toEqual({ 'room-a': 'public draft', 'room-b': 'whisper body' });
    setText('room-a', '');
    expect(useWhisperDraftStore.getState().textByChannel).toEqual({ 'room-b': 'whisper body' });
  });
});
