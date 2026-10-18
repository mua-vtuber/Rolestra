/**
 * Restart handling of user whisper replies (spec 2026-10-18 8-6): a reply
 * call cut off by the app ending becomes `interrupted` at the next start, an
 * open room gets one `reply_interrupted` notice per cut-off reply, and
 * nothing calls the model again.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../shared/message-types';
import { reportInterruptedUserWhisperReplies } from '../user-whisper-recovery';
import { createChatRuntime, hang, type ChatRuntime } from './chat-runtime-harness';

let runtime: ChatRuntime | null = null;
afterEach(() => {
  runtime?.close();
  runtime = null;
});

async function settleUntil(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 500 && !condition(); attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (!condition()) throw new Error('Condition not reached');
}

const noticeRows = (rt: ChatRuntime, channelId: string): Message[] =>
  rt.observer(channelId).filter((m) => m.role === 'system' && m.meta?.chatError !== undefined);

describe.each(['api', 'cli'] as const)('user whisper replies across a restart (%s)', (kind) => {
  it('turns a running reply into interrupted at restart with one reply_interrupted notice by the recipient AI',
    async () => {
      const rt = runtime = createChatRuntime({ [kind]: ['x', 'y'] });
      const room = rt.createRoom('Room', ['x', 'y']);
      rt.script('x', hang());
      const whisper = rt.whispers.send({ channelId: room.id, recipientProviderId: 'x', content: 'Q' });
      await settleUntil(() => rt.callsFor('x').length === 1);

      rt.restart();

      expect(rt.userReplies.status(whisper.id)).toBe('interrupted');
      expect(rt.notices(room.id)).toEqual(['reply_interrupted']);
      expect(noticeRows(rt, room.id)[0]).toMatchObject({ authorId: 'x', authorKind: 'member', role: 'system',
        visibility: 'public', content: 'reply_interrupted', meetingId: null });
      expect(rt.callsFor('x')).toHaveLength(1);
      // A second start finds nothing running: the notice is never repeated.
      rt.restart();
      expect(rt.notices(room.id)).toEqual(['reply_interrupted']);
    });

  it('stores one notice per cut-off reply', async () => {
    const rt = runtime = createChatRuntime({ [kind]: ['x', 'y'] });
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', hang());
    rt.script('y', hang());
    rt.whispers.send({ channelId: room.id, recipientProviderId: 'x', content: 'Q1' });
    rt.whispers.send({ channelId: room.id, recipientProviderId: 'y', content: 'Q2' });

    rt.restart();

    expect(noticeRows(rt, room.id).map((m) => m.authorId)).toEqual(['x', 'y']);
  });
});

describe('user whisper replies across a restart', () => {
  it('stores the notice as system when the recipient AI was removed', () => {
    const rt = runtime = createChatRuntime({ api: ['x', 'y'] });
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', hang());
    const whisper = rt.whispers.send({ channelId: room.id, recipientProviderId: 'x', content: 'Q' });
    rt.db.prepare('DELETE FROM providers WHERE id = ?').run('x');

    rt.restart();

    expect(rt.userReplies.status(whisper.id)).toBe('interrupted');
    expect(noticeRows(rt, room.id)).toEqual([expect.objectContaining({ authorId: 'system', authorKind: 'system',
      role: 'system', content: 'reply_interrupted', meta: { chatError: 'reply_interrupted' } })]);
  });

  it('stores no notice for a reply of an archived room and never calls the model again', async () => {
    const rt = runtime = createChatRuntime({ api: ['x', 'y'] });
    const room = rt.createRoom('Room', ['x', 'y']);
    rt.script('x', hang());
    const whisper = rt.whispers.send({ channelId: room.id, recipientProviderId: 'x', content: 'Q' });
    await settleUntil(() => rt.callsFor('x').length === 1);
    // The app ended before the archive could interrupt the reply.
    rt.db.prepare('UPDATE chat_rooms SET archived_at = ? WHERE channel_id = ?').run(Date.now(), room.id);
    const before = rt.callsFor('x').length;

    rt.restart();
    await new Promise((resolve) => setImmediate(resolve));

    expect(rt.userReplies.status(whisper.id)).toBe('interrupted');
    expect(rt.notices(room.id)).toEqual([]);
    expect(rt.callsFor('x')).toHaveLength(before);
  });

  it('returns the number of notices it stored', () => {
    const append = vi.fn();
    const count = reportInterruptedUserWhisperReplies({
      replies: { interruptRunningAtStartup: () => [
        { whisperMessageId: 'w1', channelId: 'room', recipientProviderId: 'x' },
        { whisperMessageId: 'w2', channelId: 'room', recipientProviderId: null },
      ] },
      messages: { append },
    });

    expect(count).toBe(2);
    expect(append.mock.calls.map(([input]) => input)).toEqual([
      { channelId: 'room', meetingId: null, authorId: 'x', authorKind: 'member', role: 'system',
        content: 'reply_interrupted', meta: { chatError: 'reply_interrupted' } },
      { channelId: 'room', meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
        content: 'reply_interrupted', meta: { chatError: 'reply_interrupted' } },
    ]);
  });
});
