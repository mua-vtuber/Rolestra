import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLoggerAccessor, setLoggerAccessor } from '../../log/logger-accessor';
import { StructuredLogger } from '../../log/structured-logger';
import { RoomAutoResponder, type RoomAutoResponderDeps } from '../room-auto-responder';
import { createChatRuntime, type ChatRuntime } from './chat-runtime-harness';
import { MODEL_USER_DEFAULT_NAME } from '../../../shared/user-profile-types';

let runtime: ChatRuntime | null = null;
afterEach(() => {
  runtime?.close();
  runtime = null;
});

describe('close-listener failures route to the project logger, not console.warn (D3)', () => {
  let logger: StructuredLogger;
  let consoleWarn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logger = new StructuredLogger({ console: false, level: 'debug' });
    setLoggerAccessor(() => logger);
    consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    clearLoggerAccessor();
    consoleWarn.mockRestore();
  });

  it('ChatRoomService: archive still resolves and the row is still archived when a closed listener throws', () => {
    const rt = runtime = createChatRuntime({ api: ['bob'] });
    const room = rt.createRoom('Room', ['bob']);
    rt.rooms.removeAllListeners('closed');
    rt.rooms.on('closed', () => { throw new Error('listener boom'); });

    expect(() => rt.rooms.archive(room.id)).not.toThrow();

    expect(rt.rooms.get(room.id)?.archivedAt).not.toBeNull();
    const errorEntries = logger.getEntries({ level: 'error' })
      .filter((e) => e.component === 'chat-room' && e.action === 'close-listener');
    expect(errorEntries).toHaveLength(1);
    expect((errorEntries[0]?.metadata as { channelId: string }).channelId).toBe(room.id);
    expect(consoleWarn).not.toHaveBeenCalled();
  });
});

describe('RoomAutoResponder.closeRoom cleans up the CLI coordinator even if the round interrupt throws (D3)', () => {
  it('still calls cliSessionCoordinator.closeRoom when roundRepository.interruptChannel throws', () => {
    const closeRoom = vi.fn().mockResolvedValue(undefined);
    const interruptChannel = vi.fn(() => { throw new Error('round boom'); });
    const responder = new RoomAutoResponder({
      channelService: {},
      messageService: { listByChannel: () => [], append: vi.fn(), appendWhisper: vi.fn() },
      providerLookup: { get: () => undefined },
      consensusPath: () => '/arena/consensus',
      cliSessionCoordinator: { respond: vi.fn(), closeRoom, shutdown: vi.fn() },
      roundRepository: {
        claim: () => true, finish: vi.fn(), interrupt: vi.fn(),
        interruptChannel, interruptRunning: vi.fn(),
      },
      userWhisperReplies: { finish: vi.fn(), interruptChannel: vi.fn() },
      readUserName: () => MODEL_USER_DEFAULT_NAME,
      readUserSeat: () => 'player',
    } as unknown as RoomAutoResponderDeps);

    expect(() => responder.closeRoom('room-1')).not.toThrow();

    expect(interruptChannel).toHaveBeenCalledWith('room-1');
    expect(closeRoom).toHaveBeenCalledWith('room-1');
  });
});
