/**
 * DmAutoResponder: the CLI working folder of DM replies (R12-X T4), split out of
 * dm-auto-responder.test.ts to keep each file under the 800-line ceiling.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseProvider } from '../../providers/provider-interface';
import { DmAutoResponder, type DmAutoResponderDeps } from '../dm-auto-responder';
import { PermissionBoundaryError } from '../../files/permission-service';
import {
  CONSENSUS_PATH,
  dmChannel,
  dmMember,
  projectDmChannel,
  project,
  defaultProfile,
  mkChannelMessage,
  yieldChunks,
  mkProvider,
  mkCliProvider,
} from './dm-auto-responder-fixtures';
import { MODEL_USER_DEFAULT_NAME } from '../../../shared/user-profile-types';

describe('DmAutoResponder — CLI workspace (R12-X T4)', () => {
  let channelService: { listMembers: ReturnType<typeof vi.fn> };
  let messageService: {
    listByChannel: ReturnType<typeof vi.fn>;
    append: ReturnType<typeof vi.fn>;
  };
  let providerLookup: { get: ReturnType<typeof vi.fn> };
  let memberProfileLookup: { getProfile: ReturnType<typeof vi.fn> };
  let cliWorkspaceResolver: { resolveForCli: ReturnType<typeof vi.fn> };
  let consensusPath: ReturnType<typeof vi.fn>;

  function build(): DmAutoResponder {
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
    return new DmAutoResponder({
      channelService,
      messageService,
      providerLookup,
      memberProfileLookup,
      cliWorkspaceResolver,
      consensusPath,
      cliSessionCoordinator,
      userWhisperReplies: { finish: vi.fn(), interruptChannel: vi.fn() },
      readUserName: () => MODEL_USER_DEFAULT_NAME,
    } as unknown as DmAutoResponderDeps);
  }

  beforeEach(() => {
    channelService = { listMembers: vi.fn().mockReturnValue([dmMember]) };
    messageService = {
      listByChannel: vi.fn().mockReturnValue([mkChannelMessage('hi')]),
      append: vi.fn(),
    };
    providerLookup = { get: vi.fn() };
    memberProfileLookup = {
      getProfile: vi.fn().mockReturnValue(defaultProfile),
    };
    cliWorkspaceResolver = {
      resolveForCli: vi.fn().mockReturnValue({
        cwd: '/arena/projects/alpha/cwd',
        consensusPath: CONSENSUS_PATH,
        project,
      }),
    };
    consensusPath = vi.fn().mockReturnValue(CONSENSUS_PATH);
  });

  it('legacy project-linked DM also uses the bounded chat workspace', async () => {
    const stream = vi.fn(
      (_m: unknown, _p: string, _o?: unknown): AsyncGenerator<string> =>
        yieldChunks(['ok']),
    );
    providerLookup.get.mockReturnValue(
      mkCliProvider(stream as unknown as never),
    );

    await build().handle(mkChannelMessage('hi'), projectDmChannel);

    expect(cliWorkspaceResolver.resolveForCli).not.toHaveBeenCalled();
    expect(stream.mock.calls[0]![2]).toEqual({
      cliWorkspace: {
        scope: 'consensus-only',
        cwd: CONSENSUS_PATH,
        consensusPath: CONSENSUS_PATH,
        projectId: null,
      },
    });
  });

  it('legacy DM permissions cannot expand chat CLI workspace', async () => {
    const permissions = {
      fileRead: true,
      fileWrite: false,
      commandExec: false,
      webSearch: true,
      dbRead: false,
    };
    const stream = vi.fn(
      (_m: unknown, _p: string, _o?: unknown): AsyncGenerator<string> =>
        yieldChunks(['ok']),
    );
    providerLookup.get.mockReturnValue(
      mkCliProvider(stream as unknown as never),
    );

    await build().handle(mkChannelMessage('hi'), {
      ...projectDmChannel,
      permissions,
    });

    const options = stream.mock.calls[0]![2] as {
      cliWorkspace: { scope: string; permissions?: unknown };
    };
    expect(options.cliWorkspace.scope).toBe('consensus-only');
    expect(options.cliWorkspace.permissions).toBeUndefined();
  });

  it('프로젝트 없는 DM 은 합의 폴더에서 CLI 를 띄운다', async () => {
    const stream = vi.fn(
      (_m: unknown, _p: string, _o?: unknown): AsyncGenerator<string> =>
        yieldChunks(['ok']),
    );
    providerLookup.get.mockReturnValue(
      mkCliProvider(stream as unknown as never),
    );

    await build().handle(mkChannelMessage('hi'), dmChannel);

    expect(cliWorkspaceResolver.resolveForCli).not.toHaveBeenCalled();
    expect(stream.mock.calls[0]![2]).toEqual({
      cliWorkspace: {
        scope: 'consensus-only',
        cwd: CONSENSUS_PATH,
        consensusPath: CONSENSUS_PATH,
        projectId: null,
      },
    });
  });

  it('CLI 가 아닌 직원에게는 workspace 를 붙이지 않는다', async () => {
    const stream = vi.fn(
      (_m: unknown, _p: string, _o?: unknown): AsyncGenerator<string> =>
        yieldChunks(['ok']),
    );
    providerLookup.get.mockReturnValue(
      mkProvider(stream as unknown as () => AsyncGenerator<string>),
    );

    await build().handle(mkChannelMessage('hi'), projectDmChannel);

    expect(stream.mock.calls[0]![2]).toBeUndefined();
    expect(cliWorkspaceResolver.resolveForCli).not.toHaveBeenCalled();
  });

  it('legacy project resolver failure cannot block chat', async () => {
    const stream = vi.fn(
      (_m: unknown, _p: string, _o?: unknown): AsyncGenerator<string> =>
        yieldChunks(['ok']),
    );
    providerLookup.get.mockReturnValue(
      mkCliProvider(stream as unknown as never),
    );
    cliWorkspaceResolver.resolveForCli.mockImplementation(() => {
      throw new PermissionBoundaryError('Project folder missing: alpha');
    });

    await build().handle(mkChannelMessage('hi'), projectDmChannel);

    expect(cliWorkspaceResolver.resolveForCli).not.toHaveBeenCalled();
    expect(stream).toHaveBeenCalledOnce();
    expect(messageService.append).toHaveBeenCalledTimes(1);
    const arg = messageService.append.mock.calls[0]![0];
    expect(arg.role).toBe('assistant');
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
    await build().handle(mkChannelMessage('hi'), dmChannel);
    expect(stream).not.toHaveBeenCalled();
    expect(messageService.append.mock.calls[0]?.[0]).toMatchObject({
      role: 'system', content: 'provider_error',
      meta: { chatError: 'provider_error', chatErrorDetail: 'Unsupported chat CLI provider' },
    });
  });

  it('CLI 실행 폴더를 못 정하면 DM 에 오류로 보인다', async () => {
    providerLookup.get.mockReturnValue(
      mkCliProvider((() => yieldChunks(['ok'])) as unknown as never),
    );
    consensusPath.mockImplementation(() => {
      throw new Error('[arena-root] consensus folder unavailable: EACCES');
    });

    await build().handle(mkChannelMessage('hi'), dmChannel);

    const arg = messageService.append.mock.calls[0]![0];
    expect(arg).toMatchObject({
      role: 'system', content: 'provider_error', meta: { chatError: 'provider_error' },
    });
    expect(arg.meta.chatErrorDetail).toMatch(/consensus folder unavailable/);
  });
});
