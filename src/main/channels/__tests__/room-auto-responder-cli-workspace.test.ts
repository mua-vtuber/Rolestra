/**
 * RoomAutoResponder: the CLI working folder of chat room turns (R12-X T4), split
 * out of room-auto-responder.test.ts to keep each file under the 800-line ceiling.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseProvider } from '../../providers/provider-interface';
import { RoomAutoResponder, type RoomAutoResponderDeps } from '../room-auto-responder';
import {
  CONSENSUS_PATH,
  roomChannel,
  mkRoomService,
  publicTurn,
  mkChannelMessage,
  yieldChunks,
  mkProvider,
  mkCliProvider,
} from './room-auto-responder-fixtures';
import { MODEL_USER_DEFAULT_NAME } from '../../../shared/user-profile-types';

const BOUNDED_WORKSPACE = {
  cliWorkspace: {
    scope: 'consensus-only',
    cwd: CONSENSUS_PATH,
    consensusPath: CONSENSUS_PATH,
    projectId: null,
  },
};

describe('RoomAutoResponder — CLI workspace (R12-X T4)', () => {
  let messageService: {
    listByChannel: ReturnType<typeof vi.fn>;
    append: ReturnType<typeof vi.fn>;
  };
  let providerLookup: { get: ReturnType<typeof vi.fn> };
  let consensusPath: ReturnType<typeof vi.fn>;

  function build(): RoomAutoResponder {
    const cliSessionCoordinator = {
      respond: async (input: {
        provider: BaseProvider;
        persona: string;
        options: unknown;
        appendReply: (content: string) => unknown;
        signal?: AbortSignal;
      }): Promise<string | null> => {
        let content = '';
        for await (const token of input.provider.streamCompletion(
          [{ role: 'user', content: 'hi' }], input.persona,
          input.options as never, input.signal,
        )) content += token;
        if (content) input.appendReply(content);
        return content || null;
      },
      closeRoom: async () => undefined,
      shutdown: async () => undefined,
    };
    return new RoomAutoResponder({
      channelService: {},
      messageService,
      providerLookup,
      consensusPath,
      roomService: mkRoomService(),
      cliSessionCoordinator,
      userWhisperReplies: { finish: vi.fn(), interruptChannel: vi.fn() },
      readUserName: () => MODEL_USER_DEFAULT_NAME,
      readUserSeat: () => 'player',
    } as unknown as RoomAutoResponderDeps);
  }

  beforeEach(() => {
    messageService = {
      listByChannel: vi.fn().mockReturnValue([mkChannelMessage('hi')]),
      append: vi.fn(),
    };
    providerLookup = { get: vi.fn() };
    consensusPath = vi.fn().mockReturnValue(CONSENSUS_PATH);
  });

  it('채팅방 CLI 차례는 합의 폴더에서 CLI 를 띄운다', async () => {
    const stream = vi.fn(
      (_m: unknown, _p: string, _o?: unknown): AsyncGenerator<string> =>
        yieldChunks([publicTurn('ok')]),
    );
    providerLookup.get.mockReturnValue(
      mkCliProvider(stream as unknown as never),
    );

    await build().enqueueRound(roomChannel, mkChannelMessage('hi'), 'user_message');

    expect(stream.mock.calls[0]![2]).toEqual(BOUNDED_WORKSPACE);
    expect(messageService.append.mock.calls[0]![0]).toMatchObject({ role: 'assistant', content: 'ok' });
  });

  it('channel permission columns cannot expand the chat CLI workspace', async () => {
    const permissions = {
      fileRead: true,
      fileWrite: true,
      commandExec: true,
      webSearch: true,
      dbRead: true,
    };
    const stream = vi.fn(
      (_m: unknown, _p: string, _o?: unknown): AsyncGenerator<string> =>
        yieldChunks([publicTurn('ok')]),
    );
    providerLookup.get.mockReturnValue(
      mkCliProvider(stream as unknown as never),
    );

    await build().enqueueRound({ ...roomChannel, permissions }, mkChannelMessage('hi'), 'user_message');

    expect(stream.mock.calls[0]![2]).toEqual(BOUNDED_WORKSPACE);
  });

  it('CLI 가 아닌 캐릭터에게는 workspace 를 붙이지 않는다', async () => {
    const stream = vi.fn(
      (_m: unknown, _p: string, _o?: unknown): AsyncGenerator<string> =>
        yieldChunks([publicTurn('ok')]),
    );
    providerLookup.get.mockReturnValue(
      mkProvider(stream as unknown as () => AsyncGenerator<string>),
    );

    await build().enqueueRound(roomChannel, mkChannelMessage('hi'), 'user_message');

    expect(stream.mock.calls[0]![2]).not.toHaveProperty('cliWorkspace');
  });

  it('refuses a restored unknown CLI before starting completion', async () => {
    const stream = vi.fn(
      (_m: unknown, _p: string, _o?: unknown): AsyncGenerator<string> =>
        yieldChunks(['unsafe']),
    );
    const provider = mkCliProvider(stream as unknown as never);
    provider.config = {
      type: 'cli', command: 'unknown-helper', args: ['--dangerous'],
      inputFormat: 'args', outputFormat: 'raw-stdout',
      sessionStrategy: 'per-turn', hangTimeout: { first: 1000, subsequent: 1000 },
      model: 'unknown',
    };
    providerLookup.get.mockReturnValue(provider);
    await build().enqueueRound(roomChannel, mkChannelMessage('hi'), 'user_message');
    expect(stream).not.toHaveBeenCalled();
    expect(messageService.append.mock.calls[0]?.[0]).toMatchObject({
      role: 'system', content: 'provider_error', meta: { chatError: 'provider_error' },
    });
  });

  it('CLI 실행 폴더를 못 정하면 채팅방에 오류 알림으로 보인다', async () => {
    const stream = vi.fn(() => yieldChunks([publicTurn('ok')]));
    providerLookup.get.mockReturnValue(mkCliProvider(stream as unknown as never));
    consensusPath.mockImplementation(() => {
      throw new Error('[arena-root] consensus folder unavailable: EACCES');
    });

    await build().enqueueRound(roomChannel, mkChannelMessage('hi'), 'user_message');

    expect(stream).not.toHaveBeenCalled();
    expect(messageService.append.mock.calls[0]![0]).toMatchObject({
      role: 'system', content: 'provider_error', meta: { chatError: 'provider_error' },
    });
  });
});
