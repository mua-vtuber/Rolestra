import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_NARRATION_CODE } from '../../../shared/message-types';
import { NARRATION_MAX_CHARS, validateNarrationText } from '../../../shared/room-narration-types';
import { hasForbiddenDisplayCharacter } from '../../../shared/user-profile-types';
import type { ApiProviderConfig, LocalProviderConfig } from '../../../shared/provider-types';
import { collectTokens, mockSSEResponse, openAiTokenLines } from '../../../test-utils';
import { ApiProvider } from '../../providers/api/api-provider';
import { LocalProvider } from '../../providers/local/local-provider';
import { ChannelRepository } from '../channel-repository';
import { ChannelSummaryRepository } from '../channel-summary-repository';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatWhisperRoundRepository } from '../chat-whisper-round-repository';
import { toModelInputMessage } from '../chat-model-text';
import { NarrationService } from '../narration-service';
import type { RoomActivityProbe } from '../room-activity-probe';
import { RoomControlRejectedError } from '../room-control-errors';
import { RoomOptionsService } from '../room-options-service';
import { RoundTriggerRegistry, type GameRoundTrigger } from '../round-trigger';
import { ScreenViewerResolver } from '../screen-viewer';
import {
  createChatRuntime,
  publicReply,
  type ChatRuntime,
  type ModelStep,
} from './chat-runtime-harness';

let runtime: ChatRuntime | null = null;
afterEach(() => {
  vi.unstubAllGlobals();
  runtime?.close();
  runtime = null;
});

function expectControlReject(fn: () => unknown, code: string): void {
  try {
    fn();
    expect.unreachable(`Expected RoomControlRejectedError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(RoomControlRejectedError);
    expect((err as RoomControlRejectedError).code).toBe(code);
  }
}

function setup(initialSeat: 'player' | 'spectator' = 'spectator') {
  const rt = runtime = createChatRuntime({ api: ['alice'] });
  const room = rt.rooms.create({
    name: 'Narration Room',
    participants: [{ providerId: 'alice', personaSource: 'default' }],
    userSeat: initialSeat,
    progressionMode: 'manual',
    autoRoundLimit: null,
  });

  const enqueued: Promise<void>[] = [];
  const probe: RoomActivityProbe = {
    isRoundActive: (id) => rt.responder.isRoundActive(id),
    hasUserWhisperReplyRunning: () => false,
    autoRunState: () => 'idle',
    hasRunningVote: () => false,
    hasPendingUserBallot: () => false,
  };
  const trigger = new RoundTriggerRegistry({
    seats: rt.seats,
    messages: rt.messages,
    channels: rt.channels,
    rooms: rt.rooms,
    claims: new ChatWhisperRoundRepository(rt.db),
    enqueuer: {
      enqueueRound: (ch, src, kind) => {
        const p = rt.responder.enqueueRound(ch, src, kind);
        enqueued.push(p);
        return p;
      },
      isRoundActive: (id) => rt.responder.isRoundActive(id),
    },
    probe,
    now: () => 1,
  });

  const service = new NarrationService({
    rooms: rt.rooms,
    seats: rt.seats,
    messages: rt.messages,
    trigger,
  });

  return { rt, room, trigger, service, enqueued, probe };
}

describe('NarrationService and room:post-narration (spec 2026-12-10 §1-4)', () => {
  it('rejects a player with seat_not_allowed', () => {
    const s = setup('player');
    expectControlReject(() => s.service.post(s.room.id, 'Thunder rumbles.'), 'seat_not_allowed');
  });

  it('rejects 501 code points, empty string and control/bidi characters with narration_invalid and accepts 500 code points', () => {
    const s = setup('spectator');
    expect(NARRATION_MAX_CHARS).toBe(500);
    expect(hasForbiddenDisplayCharacter('ok')).toBe(false);
    expect(hasForbiddenDisplayCharacter('bad\u0007bell')).toBe(true);
    expect(hasForbiddenDisplayCharacter('bad\u202ebidi')).toBe(true);

    expectControlReject(() => s.service.post(s.room.id, '   '), 'narration_invalid');
    expectControlReject(() => s.service.post(s.room.id, 'a'.repeat(501)), 'narration_invalid');
    expectControlReject(() => s.service.post(s.room.id, 'line1\nline2'), 'narration_invalid');
    expectControlReject(() => s.service.post(s.room.id, 'bad\u202etext'), 'narration_invalid');

    // 500 astral emoji code points (1000 UTF-16 code units) must pass (D-14, Q-B)
    const fiveHundredEmoji = '🌙'.repeat(500);
    expect(fiveHundredEmoji.length).toBe(1000);
    expect(validateNarrationText(fiveHundredEmoji)).toEqual({ ok: true, value: fiveHundredEmoji });
    expect(validateNarrationText('🌙'.repeat(501))).toEqual({ ok: false });

    s.rt.script('alice', publicReply('Moonlight!'));
    const res = s.service.post(s.room.id, `  ${fiveHundredEmoji}  `);
    expect(res.messageId).toBeTruthy();
  });

  it('rejects with game_in_progress, room_archived and room_not_found', () => {
    const s = setup('spectator');
    expectControlReject(() => s.service.post('missing', 'Hi'), 'room_not_found');

    const game: GameRoundTrigger = {
      owner: { kind: 'game', game: 'mafia', gameId: 'g1' },
      acceptUserMessage: () => { throw new Error('unused'); },
      endForArchive: () => undefined,
    };
    s.trigger.registerGameTrigger(s.room.id, game);
    expectControlReject(() => s.service.post(s.room.id, 'Scene'), 'game_in_progress');

    s.rt.db.prepare('UPDATE chat_rooms SET archived_at = 123 WHERE channel_id = ?').run(s.room.id);
    expectControlReject(() => s.service.post(s.room.id, 'Scene'), 'room_archived');
  });

  it('stores a narration row and starts a round from it with [Narration] in model input', async () => {
    const s = setup('spectator');
    s.rt.script('alice', publicReply('Who goes there?'));

    const { messageId } = s.service.post(s.room.id, '  A knock echoes at the door.  ');
    await Promise.all(s.enqueued);

    const row = s.rt.messages.get(messageId)!;
    expect(row.role).toBe('system');
    expect(row.authorKind).toBe('system');
    expect(row.authorId).toBe('system');
    expect(row.content).toBe(CHAT_NARRATION_CODE);
    expect(row.meta).toEqual({ chatNarration: { text: 'A knock echoes at the door.' } });
    expect(s.rt.roundStatus(messageId)).toBe('finished');

    const aliceInput = s.rt.callsFor('alice')[0]!.messages.map((m) => m.content).join('\n');
    expect(aliceInput).toContain('[Narration] A knock echoes at the door.');
  });

  it('queues behind a running round instead of rejecting', async () => {
    const s = setup('spectator');
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const gatedFirst: ModelStep = async function* () {
      await gate;
      yield JSON.stringify({ public: 'First reply', whispers: [] });
    };
    s.rt.script('alice', gatedFirst, publicReply('Second reply'));

    const first = s.service.post(s.room.id, 'First event.');
    expect(s.rt.responder.isRoundActive(s.room.id)).toBe(true);

    // Post a second narration while the first round is still running
    const second = s.service.post(s.room.id, 'Second event.');
    expect(second.messageId).not.toBe(first.messageId);

    releaseFirst();
    await Promise.all(s.enqueued);

    expect(s.rt.roundStatus(first.messageId)).toBe('finished');
    expect(s.rt.roundStatus(second.messageId)).toBe('finished');
    expect(s.rt.publicReplies(s.room.id, 'alice')).toEqual(['First reply', 'Second reply']);
  });

  it('the sidebar preview shows the narration text via chatNarration meta', () => {
    const s = setup('spectator');
    s.rt.script('alice', publicReply('')); // not awaited yet; read summary right after append
    const roomRepo = new ChatRoomRepository(s.rt.db, new ChannelRepository(s.rt.db));
    const options = new RoomOptionsService({
      repo: roomRepo,
      probe: s.probe,
      guards: { assertNoGameOwner: () => undefined },
    });
    const summaryRepo = new ChannelSummaryRepository(
      s.rt.db,
      new ScreenViewerResolver({ options, rooms: s.rt.rooms }),
    );
    const narRow = s.rt.messages.append({
      channelId: s.room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'Rain taps on the glass.' } },
    });
    const summaries = summaryRepo.listSummaries();
    const roomSummary = summaries.find((item) => item.channelId === s.room.id)!;
    expect(roomSummary.lastMessage?.id).toBe(narRow.id);
    expect(roomSummary.lastMessage?.notice?.chatNarration).toEqual({ text: 'Rain taps on the glass.' });
  });

  it('sends a narration-only history in a valid shape to every provider kind', async () => {
    const s = setup('spectator');
    const narRow = s.rt.messages.append({
      channelId: s.room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'The lanterns flicker.' } },
    });
    const history = [
      toModelInputMessage(narRow, (id) => id, 'User'),
      { role: 'system' as const, content: 'Room turn hint' },
    ];
    expect(history[0]).toEqual({ role: 'user', content: '[Narration] The lanterns flicker.' });

    // 1. Claude API (Anthropic)
    {
      const fetchMock = vi.fn().mockResolvedValue(mockSSEResponse([
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}',
        'data: {"type":"message_stop"}',
      ]));
      vi.stubGlobal('fetch', fetchMock);
      const api = new ApiProvider({
        id: 'claude-api', displayName: 'Claude', model: 'claude-test',
        config: { type: 'api', endpoint: 'https://api.anthropic.com/v1', model: 'claude-test', apiKeyRef: 'k' } satisfies ApiProviderConfig,
        resolveApiKey: async () => 'test-key',
      });
      await collectTokens(api.streamCompletion(history, 'Persona'));
      const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string) as {
        system?: string; messages: Array<{ role: string; content: string }>;
      };
      expect(body.messages.some((m) => m.role === 'user' && m.content.includes('[Narration] The lanterns flicker.'))).toBe(true);
      expect(body.messages.some((m) => m.role === 'system' && m.content.includes('Room turn hint'))).toBe(true);
      expect(body.system).toBe('Persona');
    }

    // 2. OpenAI Responses (Codex model)
    {
      const fetchMock = vi.fn().mockResolvedValue(mockSSEResponse([
        'data: {"type":"response.output_text.delta","delta":"ok"}',
        'data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2}}}',
      ]));
      vi.stubGlobal('fetch', fetchMock);
      const api = new ApiProvider({
        id: 'codex-api', displayName: 'Codex', model: 'gpt-5.3-codex',
        config: { type: 'api', endpoint: 'https://api.openai.com/v1', model: 'gpt-5.3-codex', apiKeyRef: 'k' } satisfies ApiProviderConfig,
        resolveApiKey: async () => 'test-key',
      });
      await collectTokens(api.streamCompletion(history, 'Persona'));
      const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string) as {
        instructions?: string; input: Array<{ role: string; content: string }>;
      };
      expect(body.input.some((m) => m.role === 'user' && m.content.includes('[Narration] The lanterns flicker.'))).toBe(true);
      expect(body.input.some((m) => m.role === 'system' && m.content.includes('Room turn hint'))).toBe(true);
      expect(body.instructions).toBe('Persona');
    }

    // 3. OpenAI-compatible Chat Completions
    {
      const fetchMock = vi.fn().mockResolvedValue(mockSSEResponse(openAiTokenLines(['ok'])));
      vi.stubGlobal('fetch', fetchMock);
      const api = new ApiProvider({
        id: 'openai-chat', displayName: 'GPT', model: 'gpt-4o',
        config: { type: 'api', endpoint: 'https://api.openai.com/v1', model: 'gpt-4o', apiKeyRef: 'k' } satisfies ApiProviderConfig,
        resolveApiKey: async () => 'test-key',
      });
      await collectTokens(api.streamCompletion(history, 'Persona'));
      const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string) as {
        messages: Array<{ role: string; content: string }>;
      };
      expect(body.messages.some((m) => m.role === 'user' && m.content.includes('[Narration] The lanterns flicker.'))).toBe(true);
      expect(body.messages.some((m) => m.role === 'system' && m.content.includes('Room turn hint'))).toBe(true);
    }

    // 4. Gemini API
    {
      const fetchMock = vi.fn().mockResolvedValue(mockSSEResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}',
      ]));
      vi.stubGlobal('fetch', fetchMock);
      const api = new ApiProvider({
        id: 'gemini-api', displayName: 'Gemini', model: 'gemini-2.5-flash',
        config: { type: 'api', endpoint: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', apiKeyRef: 'k' } satisfies ApiProviderConfig,
        resolveApiKey: async () => 'test-key',
      });
      await collectTokens(api.streamCompletion(history, 'Persona'));
      const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string) as {
        systemInstruction?: { parts: Array<{ text: string }> };
        contents: Array<{ role: string; parts: Array<{ text: string }> }>;
      };
      expect(body.contents.some((c) => c.role === 'user' && c.parts.some((p) => p.text.includes('[Narration] The lanterns flicker.')))).toBe(true);
      expect(body.contents.some((c) => c.parts.some((p) => p.text.includes('Room turn hint')))).toBe(true);
      expect(body.systemInstruction?.parts.some((p) => p.text === 'Persona')).toBe(true);
    }

    // 5. Local provider
    {
      const fetchMock = vi.fn().mockResolvedValue(mockSSEResponse(openAiTokenLines(['ok'])));
      vi.stubGlobal('fetch', fetchMock);
      const local = new LocalProvider({
        id: 'local-1', displayName: 'Local', model: 'llama3',
        config: { type: 'local', baseUrl: 'http://localhost:11434', model: 'llama3' } satisfies LocalProviderConfig,
      });
      await collectTokens(local.streamCompletion(history, 'Persona'));
      const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string) as {
        messages: Array<{ role: string; content: string }>;
      };
      expect(body.messages.some((m) => m.role === 'user' && m.content.includes('[Narration] The lanterns flicker.'))).toBe(true);
      expect(body.messages.some((m) => m.role === 'system' && m.content.includes('Room turn hint'))).toBe(true);
    }
  });
});
