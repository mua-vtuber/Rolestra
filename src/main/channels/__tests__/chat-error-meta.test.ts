import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildChatErrorMeta, scopeForActivity } from '../chat-error-meta';
import { ChatVoteProposalFlow } from '../chat-vote-proposal-flow';
import {
  createChatRuntime,
  emptyReply,
  reply,
  whisperTo,
  whisperToUser,
  type ChatRuntime,
} from './chat-runtime-harness';

const runtimes: ChatRuntime[] = [];
afterEach(() => { for (const rt of runtimes.splice(0)) rt.close(); });

function makeRuntime(input: { cli?: string[]; api?: string[] }): ChatRuntime {
  const rt = createChatRuntime(input);
  runtimes.push(rt);
  return rt;
}

function collectMainFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === '__tests__') continue;
      out.push(...collectMainFiles(full));
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.type-test.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('buildChatErrorMeta and chatErrorScope', () => {
  it('builds the same keys as the old inline meta plus chatErrorScope', () => {
    expect(buildChatErrorMeta({ code: 'timeout', scope: 'public_turn' })).toEqual({
      chatError: 'timeout',
      chatErrorScope: 'public_turn',
    });
    expect(buildChatErrorMeta({
      code: 'provider_error', scope: 'ai_whisper', cause: 'service-busy', causeDetail: 'HTTP 503',
    })).toEqual({
      chatError: 'provider_error',
      chatErrorScope: 'ai_whisper',
      chatErrorCause: 'service-busy',
      chatErrorCauseDetail: 'HTTP 503',
    });
    expect(buildChatErrorMeta({
      code: 'provider_error', scope: 'user_whisper', cause: null, causeDetail: 'ignored-without-cause',
    })).toEqual({
      chatError: 'provider_error',
      chatErrorScope: 'user_whisper',
    });
    expect(buildChatErrorMeta({
      code: 'usage_limit', scope: 'public_turn', speakerName: 'Alice',
    })).toEqual({
      chatError: 'usage_limit',
      chatErrorScope: 'public_turn',
      chatErrorSpeakerName: 'Alice',
    });
  });

  it('scopeForActivity maps turn, whisper and user_whisper', () => {
    expect(scopeForActivity({ kind: 'turn' })).toBe('public_turn');
    expect(scopeForActivity({ kind: 'whisper', peerProviderId: 'bob' })).toBe('ai_whisper');
    expect(scopeForActivity({ kind: 'user_whisper' })).toBe('user_whisper');
  });

  it('records public_turn for a failed room turn', async () => {
    const rt = makeRuntime({ api: ['alice'] });
    const room = rt.createRoom('Room', ['alice']);
    rt.script('alice', emptyReply());
    await rt.sendUser(room, 'hello');

    const errorRows = rt.observer(room.id).filter((m) => m.meta?.chatError !== undefined);
    expect(errorRows).toHaveLength(1);
    expect(errorRows[0].meta?.chatErrorScope).toBe('public_turn');
  });

  it('records public_turn for vote_proposal_failed', () => {
    const rt = makeRuntime({ api: ['alice'] });
    const room = rt.createRoom('Room', ['alice']);
    const msg = rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'alice', authorKind: 'member', role: 'assistant',
      content: 'Let us vote [##Lunch?]',
    });
    const flow = new ChatVoteProposalFlow({
      channelService: rt.channels,
      roomService: rt.rooms,
      proposals: {
        insertOpen: () => { throw new Error('disk full'); },
      },
      messageService: rt.messages,
    });
    flow.onMessage(msg);

    const errorRows = rt.observer(room.id).filter((m) => m.meta?.chatError === 'vote_proposal_failed');
    expect(errorRows).toHaveLength(1);
    expect(errorRows[0].meta?.chatErrorScope).toBe('public_turn');
  });

  it('records user_whisper for a failed user whisper reply, reply_interrupted, and a failed storeUserRoot', async () => {
    const rt = makeRuntime({ api: ['alice'] });
    const room = rt.createRoom('Room', ['alice']);
    rt.script('alice', reply('not json'));
    await rt.sendWhisper(room, 'alice', 'psst');

    const replyErrs = rt.observer(room.id).filter((m) => m.meta?.chatError !== undefined);
    expect(replyErrs).toHaveLength(1);
    expect(replyErrs[0].meta?.chatErrorScope).toBe('user_whisper');

    // reply_interrupted via restart recovery.
    const w2 = rt.sendUserWhisperRow(room, 'alice', 'cut off');
    rt.userReplies.start(w2.id, room.id);
    rt.restart();
    const interrupted = rt.observer(room.id).filter((m) => m.meta?.chatError === 'reply_interrupted');
    expect(interrupted).toHaveLength(1);
    expect(interrupted[0].meta?.chatErrorScope).toBe('user_whisper');

    // Failed storeUserRoot: AI whispers to user, then appendWhisper fails inside storeUserRoot.
    const rt3 = makeRuntime({ api: ['alice'] });
    const room3 = rt3.createRoom('Room3', ['alice']);
    const origAppendWhisper = rt3.messages.appendWhisper.bind(rt3.messages);
    rt3.messages.appendWhisper = ((input: Parameters<typeof origAppendWhisper>[0]) => {
      if (input.recipientKind === 'user') throw new Error('simulated user whisper store failure');
      return origAppendWhisper(input);
    }) as typeof rt3.messages.appendWhisper;
    rt3.script('alice', whisperToUser('hello user'));
    await rt3.sendUser(room3, 'hi again');
    const storeUserErrs = rt3.observer(room3.id).filter((m) => m.meta?.chatError !== undefined);
    expect(storeUserErrs).toHaveLength(1);
    expect(storeUserErrs[0].meta?.chatErrorScope).toBe('user_whisper');
  });

  it('records ai_whisper for a failed AI whisper reply and a failed AI root whisper store', async () => {
    const rt = makeRuntime({ api: ['alice', 'bob'] });
    const room = rt.createRoom('Room', ['alice', 'bob']);

    // Failed AI whisper reply: alice whispers to bob, bob returns invalid JSON.
    rt.script('alice', whisperTo('bob', 'secret'));
    rt.script('bob', reply('bad-json'), reply('{"public":null,"whispers":[]}'));
    await rt.sendUser(room, 'start');

    const replyErrs = rt.observer(room.id).filter((m) => m.meta?.chatError !== undefined);
    expect(replyErrs).toHaveLength(1);
    expect(replyErrs[0].meta?.chatErrorScope).toBe('ai_whisper');

    // Failed AI root whisper store: bob removed mid-turn before root whisper stores.
    const rt2 = makeRuntime({ api: ['alice', 'bob'] });
    const room2 = rt2.createRoom('Room2', ['alice', 'bob']);
    rt2.script('alice', async function* (call) {
      const gen = whisperTo('bob', 'late')(call);
      rt2.providers.delete('bob');
      yield* gen;
    });
    rt2.script('bob', reply('{"public":null,"whispers":[]}'));
    await rt2.sendUser(room2, 'go');
    const storeErrs = rt2.observer(room2.id).filter((m) => m.meta?.chatError === 'recipient_unavailable');
    expect(storeErrs).toHaveLength(1);
    expect(storeErrs[0].meta?.chatErrorScope).toBe('ai_whisper');
  });

  it('no source file writes meta.chatError outside buildChatErrorMeta', () => {
    const mainDir = join(__dirname, '..', '..');
    const writers = collectMainFiles(mainDir)
      .filter((file) => /\bchatError\s*:/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(mainDir, file).replace(/\\/g, '/'));
    expect(writers).toEqual(['channels/chat-error-meta.ts']);
  });
});
