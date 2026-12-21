import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import type { Message } from '../../../shared/message-types';
import type { ChatServices } from '../chat-services';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  streamCompletion: vi.fn(async function* () { yield '{"public":"hello back","whispers":[]}'; }),
}));
vi.mock('../../database/connection', () => ({ getDatabase: () => ({}) }));
vi.mock('../../channels/chat-whisper-round-repository', () => ({
  ChatWhisperRoundRepository: class {
    claim() { return true; }
    finish() { /* fixture */ }
    interrupt() { /* fixture */ }
    interruptChannel() { /* fixture */ }
    interruptRunning() { /* fixture */ }
  },
}));
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{
    webContents: { isDestroyed: () => false, send: mocks.send },
  }] },
}));
vi.mock('../../providers/registry', () => ({
  providerRegistry: { get: () => ({
    id: 'bot', displayName: 'Bot', persona: '', type: 'api',
    resetConversationContext: () => undefined,
    streamCompletion: mocks.streamCompletion,
  }) },
}));

import { createChatStreamBridge, wireChatMessageFlows } from '../chat-event-bridges';
import { MODEL_USER_DEFAULT_NAME } from '../../../shared/user-profile-types';

const room = { id: 'room', kind: 'user', projectId: null } as Channel;
const work = { id: 'work', kind: 'user', projectId: 'old-project' } as Channel;
const userMessage = (channelId: string): Message => ({
  id: 'message-1', channelId, meetingId: null, authorId: 'user',
  authorKind: 'user', role: 'user', content: 'hello', meta: null, createdAt: 1, visibility: 'public',
});

/** No reply call was running when the app last ended. */
const noUserWhisperReplies = () => ({
  listRunningAtStartup: vi.fn((): unknown[] => []), markInterrupted: vi.fn(), finish: vi.fn(),
  interruptChannel: vi.fn(),
});

/** An open chat room 'room' with one AI seat, the bot. */
function roomServiceFake(): EventEmitter {
  const seat = { providerId: 'bot', displayName: 'Bot', effectivePersona: 'Bot persona', sortOrder: 0 };
  return Object.assign(new EventEmitter(), {
    get: (id: string) => id === 'room' ? { channelId: 'room', archivedAt: null } : null,
    listMembers: () => [seat],
    listRoundMembers: () => [seat],
    getEffectivePersona: () => 'Bot persona',
    assertActive: () => undefined,
  });
}

/** Fake services for an open chat room, whose message events reach the listener. */
function roomServices(messages: EventEmitter, append: ReturnType<typeof vi.fn>,
  replies = noUserWhisperReplies()): ChatServices {
  return {
    channelService: {
      get: (id: string) => id === 'room' ? room : work,
      listMembers: () => [{ providerId: 'bot' }],
    },
    chatRoomService: roomServiceFake(),
    screenViewerResolver: { resolveScreenViewer: () => ({ kind: 'observer' }) },
    activityProbe: {
      bind: () => undefined,
      isRoundActive: () => false,
      hasUserWhisperReplyRunning: () => false,
      autoRunState: () => 'idle',
      hasRunningVote: () => false,
      hasPendingUserBallot: () => false,
    },
    messageService: Object.assign(messages, {
      append,
      get: (id: string) => (id === 'message-1' ? userMessage('room') : null),
      listByChannel: () => [userMessage('room')],
    }),
    roomSeatService: Object.assign(new EventEmitter(), {
      assertUserCanSpeak: () => undefined,
      getEffectiveSeat: () => 'player',
    }),
    roomOptionsService: Object.assign(new EventEmitter(), {
      getOptions: () => ({ whisperVisibility: 'visible', progressionMode: 'manual' }),
    }),
    memberProfileService: Object.assign(new EventEmitter(), {
      getProfile: () => ({ characterSheet: 'Role: friend\nPersonality: warm\nExpertise: chat' }),
    }),
    chatVoteProposalRepository: { insertOpen: vi.fn(() => 0) },
    chatVoteService: Object.assign(new EventEmitter(), { interruptChannel: vi.fn() }),
    chatUserWhisperReplyRepository: replies,
    arenaRoot: { consensusPath: () => 'C:/arena/consensus' },
    readModelUserName: () => MODEL_USER_DEFAULT_NAME,
  } as unknown as ChatServices;
}

describe('active chat event wiring', () => {
  it('does not start a round from a user whisper row', async () => {
    mocks.send.mockClear();
    mocks.streamCompletion.mockClear();
    const messages = new EventEmitter();
    const append = vi.fn();
    const services = roomServices(messages, append);
    const { responder, roundTrigger } = wireChatMessageFlows(services);
    createChatStreamBridge(services, responder, roundTrigger);

    services.messageService.emit('message', { ...userMessage('room'), visibility: 'whisper',
      whisper: { recipientId: 'bot', recipientKind: 'member', senderName: 'user', recipientName: 'Bot',
        sourceMessageId: 'message-1', replyToMessageId: null, threadSeq: 1 } } satisfies Message);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.streamCompletion).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(responder.hasActiveRound('room')).toBe(false);
    expect(mocks.send.mock.calls.filter(([type]) => type === 'stream:chat-round')).toEqual([]);
    // The row itself still reaches the window.
    expect(mocks.send).toHaveBeenCalledWith('stream:channel-message', expect.any(Object));
  });

  it('reports user whisper replies the last run cut off before any message flows', () => {
    const replies = noUserWhisperReplies();
    replies.listRunningAtStartup.mockReturnValueOnce([
      { whisperMessageId: 'w1', channelId: 'room', recipientProviderId: 'bot', roomOpen: true },
    ]);
    // The notice's transaction callback is what interrupts the reply.
    const append = vi.fn((_input: unknown, withinTransaction?: () => void) => withinTransaction?.());
    wireChatMessageFlows(roomServices(new EventEmitter(), append, replies));

    expect(replies.listRunningAtStartup).toHaveBeenCalledOnce();
    expect(append).toHaveBeenCalledWith({ channelId: 'room', meetingId: null, authorId: 'bot',
      authorKind: 'member', role: 'system', content: 'reply_interrupted',
      meta: { chatError: 'reply_interrupted', chatErrorScope: 'user_whisper' } },
    expect.any(Function));
    expect(replies.markInterrupted).toHaveBeenCalledWith('w1');
  });

  it('streams a chat room reply while ignoring archived project messages', async () => {
    const messages = new EventEmitter();
    const append = vi.fn((input: Omit<Message, 'id' | 'createdAt' | 'meta'>) => {
      const message = { ...input, id: 'reply', createdAt: 2, meta: null } as Message;
      messages.emit('message', message);
      return message;
    });
    const services = {
      channelService: {
        get: (id: string) => id === 'room' ? room : work,
        listMembers: () => [{ providerId: 'bot' }],
      },
        chatRoomService: roomServiceFake(),
    screenViewerResolver: { resolveScreenViewer: () => ({ kind: 'observer' }) },
    activityProbe: {
      bind: () => undefined,
      isRoundActive: () => false,
      hasUserWhisperReplyRunning: () => false,
      autoRunState: () => 'idle',
      hasRunningVote: () => false,
      hasPendingUserBallot: () => false,
    },
      messageService: Object.assign(messages, {
        append,
        get: (id: string) => (id === 'message-1' ? userMessage('room') : null),
        listByChannel: () => [userMessage('room')],
      }),
      roomSeatService: Object.assign(new EventEmitter(), {
        assertUserCanSpeak: () => undefined,
        getEffectiveSeat: () => 'player',
      }),
      roomOptionsService: Object.assign(new EventEmitter(), {
        getOptions: () => ({ whisperVisibility: 'visible', progressionMode: 'manual' }),
      }),
      memberProfileService: Object.assign(new EventEmitter(), {
        getProfile: () => ({ characterSheet: 'Role: friend\nPersonality: warm\nExpertise: chat' }),
      }),
      chatVoteProposalRepository: { insertOpen: vi.fn(() => 0) },
      chatVoteService: Object.assign(new EventEmitter(), { interruptChannel: vi.fn() }),
      chatUserWhisperReplyRepository: noUserWhisperReplies(),
      arenaRoot: { consensusPath: () => 'C:/arena/consensus' },
      readModelUserName: () => MODEL_USER_DEFAULT_NAME,
  } as unknown as ChatServices;
    const { responder, roundTrigger } = wireChatMessageFlows(services);
    createChatStreamBridge(services, responder, roundTrigger);
    services.messageService.emit('message', userMessage('room'));
    await vi.waitFor(() => expect(append).toHaveBeenCalledOnce());
    expect(append.mock.calls[0]?.[0]).toMatchObject({
      channelId: 'room', role: 'assistant', content: 'hello back',
    });
    expect(mocks.send).toHaveBeenCalledWith('stream:channel-message', expect.any(Object));
    // The writing indicator reaches the window too (spec 2026-10-01 F5).
    const activity = mocks.send.mock.calls.filter(([type]) => type === 'stream:chat-activity').map(([, payload]) => payload);
    expect(activity).toEqual([
      { channelId: 'room', providerId: 'bot', callId: expect.any(String), phase: 'writing', kind: 'turn' },
      { channelId: 'room', providerId: 'bot', callId: expect.any(String), phase: 'idle', kind: 'turn' },
    ]);
    expect(new Set(activity.map((payload) => (payload as { callId: string }).callId)).size).toBe(1);
    // So does the round signal around it (QA M1).
    expect(mocks.send.mock.calls.filter(([type]) => type === 'stream:chat-round').map(([, payload]) => payload))
      .toEqual([{ channelId: 'room', active: true }, { channelId: 'room', active: false }]);

    services.messageService.emit('message', userMessage('work'));
    await Promise.resolve();
    expect(append).toHaveBeenCalledOnce();
  });

  it('isolates a synchronous throw in the chat-flow listener from the stream-bridge listener (D2)', async () => {
    // D2 (2026-09-28): MessageService is a plain node:events EventEmitter,
    // so a synchronous throw from the FIRST 'message' listener
    // (wireChatMessageFlows, registered before createChatStreamBridge in
    // src/main/index.ts) would stop the SECOND listener (the stream
    // bridge) from running at all — the message would silently never
    // reach the renderer. This guards the try/catch added around the
    // chat-flow listener body: channelService.get() throwing must not
    // prevent stream:channel-message from still firing.
    const messages = new EventEmitter();
    const append = vi.fn((input: Omit<Message, 'id' | 'createdAt' | 'meta'>) => {
      const message = { ...input, id: 'reply', createdAt: 2, meta: null } as Message;
      messages.emit('message', message);
      return message;
    });
    const services = {
      channelService: {
        get: vi.fn(() => {
          throw new Error('boom: channel lookup exploded');
        }),
        listMembers: () => [{ providerId: 'bot' }],
      },
        chatRoomService: roomServiceFake(),
    screenViewerResolver: { resolveScreenViewer: () => ({ kind: 'observer' }) },
    activityProbe: {
      bind: () => undefined,
      isRoundActive: () => false,
      hasUserWhisperReplyRunning: () => false,
      autoRunState: () => 'idle',
      hasRunningVote: () => false,
      hasPendingUserBallot: () => false,
    },
      messageService: Object.assign(messages, {
        append,
        get: (id: string) => (id === 'message-1' ? userMessage('room') : null),
        listByChannel: () => [userMessage('room')],
      }),
      roomSeatService: Object.assign(new EventEmitter(), {
        assertUserCanSpeak: () => undefined,
        getEffectiveSeat: () => 'player',
      }),
      roomOptionsService: Object.assign(new EventEmitter(), {
        getOptions: () => ({ whisperVisibility: 'visible', progressionMode: 'manual' }),
      }),
      memberProfileService: Object.assign(new EventEmitter(), {
        getProfile: () => ({ characterSheet: 'Role: friend\nPersonality: warm\nExpertise: chat' }),
      }),
      chatVoteProposalRepository: { insertOpen: vi.fn(() => 0) },
      chatVoteService: Object.assign(new EventEmitter(), { interruptChannel: vi.fn() }),
      chatUserWhisperReplyRepository: noUserWhisperReplies(),
      arenaRoot: { consensusPath: () => 'C:/arena/consensus' },
      readModelUserName: () => MODEL_USER_DEFAULT_NAME,
  } as unknown as ChatServices;
    const { responder, roundTrigger } = wireChatMessageFlows(services);
    createChatStreamBridge(services, responder, roundTrigger);

    // Must not throw out of emit() — the chat-flow listener catches its
    // own failure internally.
    expect(() => {
      services.messageService.emit('message', userMessage('room'));
    }).not.toThrow();

    // The stream-bridge listener (registered AFTER the chat-flow
    // listener) must still have run and forwarded the message.
    expect(mocks.send).toHaveBeenCalledWith(
      'stream:channel-message',
      expect.objectContaining({ message: expect.objectContaining({ channelId: 'room' }) }),
    );
    // The chat-flow listener bailed before calling the auto-responder.
    expect(append).not.toHaveBeenCalled();
  });

  it('bridge skips rounds and vote proposals for a game-owned room (spec 2026-12-10 §1-5)', async () => {
    mocks.send.mockClear();
    mocks.streamCompletion.mockClear();
    const messages = new EventEmitter();
    const append = vi.fn();
    const services = roomServices(messages, append);
    const { responder, roundTrigger } = wireChatMessageFlows(services);
    createChatStreamBridge(services, responder, roundTrigger);

    roundTrigger.registerGameTrigger('room', {
      owner: { kind: 'game', game: 'mafia', gameId: 'g1' },
      acceptUserMessage: () => userMessage('room'),
      endForArchive: () => undefined,
    });
    services.messageService.emit('message', userMessage('room'));
    services.messageService.emit('message', {
      ...userMessage('room'),
      id: 'ai-prop',
      authorId: 'bot',
      authorKind: 'member',
      role: 'assistant',
      content: 'Should we start? [##Start the game?]',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.streamCompletion).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(services.chatVoteProposalRepository.insertOpen).not.toHaveBeenCalled();
  });

});
