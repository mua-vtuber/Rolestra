import { afterEach, describe, expect, it } from 'vitest';
import { ProviderUsageLimitError } from '../../providers/provider-usage-limit-error';
import { ProviderCallError } from '../../providers/provider-call-error';
import type { ProviderFailureCause } from '../../../shared/provider-failure-types';
import { createChatRuntime, publicReply, whisperTo, type ChatRuntime, type ModelStep } from './chat-runtime-harness';

let runtime: ChatRuntime | null = null;
afterEach(() => {
  runtime?.close();
  runtime = null;
});

const failWith = (message: string): ModelStep => async function* () {
  yield* [];
  throw new Error(message);
};

const failWithCause = (message: string, cause: ProviderFailureCause, detail: string | null): ModelStep =>
  async function* () {
    yield* [];
    throw new ProviderCallError(message, cause, detail);
  };

const usageLimited: ModelStep = async function* () {
  yield* [];
  throw new ProviderUsageLimitError("You've hit your session limit · resets 8pm (Asia/Seoul)");
};

describe('Chat failure notices are stored as codes (A5)', () => {
  it('stores CLI usage exhaustion with the configured name and no assistant reply or raw detail', async () => {
    const rt = runtime = createChatRuntime({ cli: ['bob'], names: { bob: '달빛' } });
    const room = rt.createRoom('Room', ['bob']);
    rt.script('bob', usageLimited);

    await rt.sendUser(room, 'hello');

    expect(rt.publicReplies(room.id, 'bob')).toEqual([]);
    expect(rt.observer(room.id).filter((m) => m.role === 'system')).toEqual([
      expect.objectContaining({ authorId: 'bob', content: 'usage_limit',
        meta: { chatError: 'usage_limit', chatErrorSpeakerName: '달빛', chatErrorScope: 'public_turn' } }),
    ]);
  });

  it('continues to the next room participant without exposing the usage notice to their model', async () => {
    const rt = runtime = createChatRuntime({ cli: ['bob'], api: ['alice'] });
    const room = rt.createRoom('Room', ['bob', 'alice']);
    rt.script('bob', usageLimited);
    rt.script('alice', publicReply('Still here'));

    await rt.sendUser(room, 'hello');

    expect(rt.notices(room.id)).toEqual(['usage_limit']);
    expect(rt.publicReplies(room.id, 'bob')).toEqual([]);
    expect(rt.publicReplies(room.id, 'alice')).toEqual(['Still here']);
    const input = JSON.stringify(rt.callsFor('alice').map((call) => call.messages));
    expect(input).not.toContain('usage_limit');
    expect(input).not.toContain("You've hit your session limit");
  });

  it('reports an exhausted whisper recipient without storing the provider error as a private reply', async () => {
    const rt = runtime = createChatRuntime({ api: ['alice'], cli: ['bob'] });
    const room = rt.createRoom('Room', ['alice', 'bob']);
    rt.script('alice', whisperTo('bob', 'A secret'));
    rt.script('bob', usageLimited, publicReply('Back later'));

    await rt.sendUser(room, 'hello');

    expect(rt.notices(room.id)).toEqual(['usage_limit']);
    expect(rt.observer(room.id).filter((m) => m.visibility === 'whisper')).toHaveLength(1);
    expect(rt.publicReplies(room.id, 'bob')).toEqual(['Back later']);
  });

  it('stores an unregistered room provider as a code without detail', async () => {
    const rt = runtime = createChatRuntime({ api: ['bob'] });
    const room = rt.createRoom('Room', ['bob']);
    rt.providers.delete('bob');

    await rt.sendUser(room, 'hello');

    expect(rt.observer(room.id).filter((m) => m.role === 'system')).toEqual([
      expect.objectContaining({ authorId: 'system', authorKind: 'system', content: 'provider_unavailable',
        meta: { chatError: 'provider_unavailable', chatErrorScope: 'public_turn' } }),
    ]);
  });

  it('keeps room failure notices free of provider detail', async () => {
    const rt = runtime = createChatRuntime({ api: ['bob'] });
    const room = rt.createRoom('Room', ['bob']);
    rt.script('bob', failWith('upstream said something private'));

    await rt.sendUser(room, 'hello');

    expect(rt.observer(room.id).filter((m) => m.role === 'system').map((m) => m.meta))
      .toEqual([{ chatError: 'provider_error', chatErrorScope: 'public_turn' }]);
  });

  it('stores a known room cause instead of the raw line (spec 2026-10-08 F3)', async () => {
    const rt = runtime = createChatRuntime({ api: ['bob'] });
    const room = rt.createRoom('Room', ['bob']);
    rt.script('bob', failWithCause('Google API error 503: provider text', 'service-busy', 'HTTP 503'));

    await rt.sendUser(room, 'hello');

    expect(rt.observer(room.id).filter((m) => m.role === 'system').map((m) => m.meta)).toEqual([
      {
        chatError: 'provider_error',
        chatErrorCause: 'service-busy',
        chatErrorCauseDetail: 'HTTP 503',
        chatErrorScope: 'public_turn',
      },
    ]);
  });

  it('names a CLI cause by the configured CLI and stores a room cause without provider text', async () => {
    const rt = runtime = createChatRuntime({ cli: ['bob'] });
    const room = rt.createRoom('Room', ['bob']);
    rt.script('bob', failWithCause('CLI command failed: Failed to authenticate: OAuth session expired',
      'cli-login-required', null));

    await rt.sendUser(room, 'hello');

    const metas = rt.observer(room.id).filter((m) => m.role === 'system').map((m) => m.meta);
    expect(metas).toEqual([
      {
        chatError: 'provider_error',
        chatErrorCause: 'cli-login-required',
        chatErrorCauseDetail: 'codex',
        chatErrorScope: 'public_turn',
      },
    ]);
    expect(JSON.stringify(metas)).not.toContain('OAuth');
  });
});
