import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_ROUND_ADVANCED_CODE,
  CHAT_TURN_FAILED_NEUTRAL_CODE,
  type Message,
  type MessageViewer,
} from '../../../shared/message-types';
import { LIVE_STREAM_EVENTS, type StreamEvent } from '../../../shared/stream-events';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel } from '../../database/__tests__/_helpers';
import { ChannelRepository } from '../../channels/channel-repository';
import { ChatRoomRepository } from '../../channels/chat-room-repository';
import { ChatRoomService } from '../../channels/chat-room-service';
import type { RoomActivityProbe } from '../../channels/room-activity-probe';
import { RoomOptionsService } from '../../channels/room-options-service';
import { StreamBridge } from '../stream-bridge';
import { filterChannelMessageForScreen, shouldEmitActivity } from '../stream-visibility-filter';

const OBSERVER: MessageViewer = { kind: 'observer' };
const USER_PLAYER: MessageViewer = { kind: 'user-player' };

const IDLE_PROBE: RoomActivityProbe = {
  isRoundActive: () => false,
  hasUserWhisperReplyRunning: () => false,
  autoRunState: () => 'idle',
  hasRunningVote: () => false,
  hasPendingUserBallot: () => false,
};

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      out.push(...walkTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

const aiWhisper: Message = {
  id: 'w1', channelId: 'r-hid', meetingId: null, authorId: 'alice',
  authorKind: 'member', role: 'assistant', content: 'secret',
  meta: null, createdAt: 1, visibility: 'whisper',
  whisper: {
    recipientId: 'bob', recipientKind: 'member',
    senderName: 'Alice', recipientName: 'Bob',
    sourceMessageId: 's1', replyToMessageId: null, threadSeq: 1,
  },
};

const aiWhisperFailure: Message = {
  id: 'e1', channelId: 'r-hid', meetingId: null, authorId: 'alice',
  authorKind: 'member', role: 'system', content: 'provider_error',
  meta: { chatError: 'provider_error', chatErrorScope: 'ai_whisper', chatErrorCause: 'service-busy' },
  createdAt: 2, visibility: 'public',
};

const roundAdvanced = (channelId: string): Message => ({
  id: `adv-${channelId}`, channelId, meetingId: null, authorId: 'system',
  authorKind: 'system', role: 'system', content: CHAT_ROUND_ADVANCED_CODE,
  meta: { chatRoundAdvanced: {} }, createdAt: 3, visibility: 'public',
});

describe('stream visibility filter and room state events (spec 2026-12-10 §3-4, §6-2)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('never emits an AI-to-AI whisper to a user-player screen on either message path', () => {
    expect(filterChannelMessageForScreen(USER_PLAYER, aiWhisper)).toBeNull();

    const bridge = new StreamBridge();
    const messages = new EventEmitter();
    const received: StreamEvent[] = [];
    bridge.onOutbound((e) => received.push(e));
    bridge.connect({
      messages,
      screenViewers: { resolveScreenViewer: () => USER_PLAYER },
    });

    messages.emit('message', aiWhisper);
    bridge.emitChannelMessage({ message: aiWhisper });
    expect(received).toEqual([]);
  });

  it('emits a neutral failure row to a user-player screen', () => {
    const projected = filterChannelMessageForScreen(USER_PLAYER, aiWhisperFailure);
    expect(projected?.content).toBe(CHAT_TURN_FAILED_NEUTRAL_CODE);
    expect(projected?.meta).toEqual({ chatErrorNeutral: true });

    const bridge = new StreamBridge();
    const messages = new EventEmitter();
    const received: StreamEvent[] = [];
    bridge.onOutbound((e) => received.push(e));
    bridge.connect({
      messages,
      screenViewers: { resolveScreenViewer: () => USER_PLAYER },
    });
    messages.emit('message', aiWhisperFailure);
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({
      type: 'stream:channel-message',
      payload: {
        message: expect.objectContaining({
          id: 'e1',
          authorId: 'alice',
          content: CHAT_TURN_FAILED_NEUTRAL_CODE,
          meta: { chatErrorNeutral: true },
        }),
      },
    });
  });

  it('never emits round_advanced on either path for observer and user-player', () => {
    const bridge = new StreamBridge();
    const messages = new EventEmitter();
    const received: StreamEvent[] = [];
    bridge.onOutbound((e) => received.push(e));
    bridge.connect({
      messages,
      screenViewers: {
        resolveScreenViewer: (id) => (id === 'r-hid' ? USER_PLAYER : OBSERVER),
      },
    });

    for (const channelId of ['r-vis', 'r-hid']) {
      const row = roundAdvanced(channelId);
      messages.emit('message', row);
      bridge.emitChannelMessage({ message: row });
    }
    expect(received).toEqual([]);
  });

  it('drops a whisper writing signal but passes idle for a user-player room', () => {
    const writing = {
      channelId: 'r-hid', providerId: 'alice', callId: 'c1',
      phase: 'writing' as const, kind: 'whisper' as const, peerProviderId: 'bob',
    };
    const queued = { ...writing, phase: 'queued' as const };
    const idle = { ...writing, phase: 'idle' as const };
    const turn = {
      channelId: 'r-hid', providerId: 'alice', callId: 'c2',
      phase: 'writing' as const, kind: 'turn' as const,
    };

    expect(shouldEmitActivity(USER_PLAYER, writing)).toBe(false);
    expect(shouldEmitActivity(USER_PLAYER, queued)).toBe(false);
    expect(shouldEmitActivity(USER_PLAYER, idle)).toBe(true);
    expect(shouldEmitActivity(USER_PLAYER, turn)).toBe(true);

    const bridge = new StreamBridge();
    const responder = new EventEmitter();
    const received: StreamEvent[] = [];
    bridge.onOutbound((e) => received.push(e));
    bridge.connect({
      chatResponder: { source: responder, activityEvent: 'activity', roundEvent: 'round' },
      screenViewers: { resolveScreenViewer: () => USER_PLAYER },
    });
    responder.emit('activity', queued);
    responder.emit('activity', writing);
    responder.emit('activity', idle);
    responder.emit('activity', turn);
    expect(received).toEqual([
      { type: 'stream:chat-activity', payload: idle },
      { type: 'stream:chat-activity', payload: turn },
    ]);
  });

  it('passes whisper writing signals for observer rooms', () => {
    const writing = {
      channelId: 'r-vis', providerId: 'alice', callId: 'c1',
      phase: 'writing' as const, kind: 'whisper' as const, peerProviderId: 'bob',
    };
    expect(shouldEmitActivity(OBSERVER, writing)).toBe(true);
  });

  it('emits stream:room-viewer-changed on whisper toggle and on archive of a hidden room', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    insertChannel(db, 'r-hid', null, 'user');
    db.prepare("INSERT INTO chat_rooms (channel_id, created_at, whisper_visibility) VALUES ('r-hid', 1, 'visible')").run();
    insertChannel(db, 'r-vis', null, 'user');
    db.prepare("INSERT INTO chat_rooms (channel_id, created_at, whisper_visibility) VALUES ('r-vis', 1, 'visible')").run();

    const channelRepo = new ChannelRepository(db);
    const roomRepo = new ChatRoomRepository(db, channelRepo);
    const roomService = new ChatRoomService(roomRepo, channelRepo, { get: () => undefined }, {
      getProfile: () => { throw new Error('unused'); },
    });
    const optionsService = new RoomOptionsService({
      repo: roomRepo,
      probe: IDLE_PROBE,
      guards: { assertNoGameOwner: () => undefined },
    });

    const bridge = new StreamBridge();
    const received: StreamEvent[] = [];
    bridge.onOutbound((e) => received.push(e));
    bridge.connect({
      roomOptions: optionsService,
      chatRooms: roomService,
      screenViewers: { resolveScreenViewer: () => OBSERVER },
    });

    optionsService.updateOptions('r-hid', { whisperVisibility: 'hidden' });
    expect(received).toEqual([
      { type: 'stream:room-options-changed', payload: { channelId: 'r-hid', options: { whisperVisibility: 'hidden', progressionMode: 'manual' } } },
      { type: 'stream:room-viewer-changed', payload: { channelId: 'r-hid' } },
    ]);

    received.length = 0;
    roomService.archive('r-hid');
    expect(received).toEqual([{ type: 'stream:room-viewer-changed', payload: { channelId: 'r-hid' } }]);

    received.length = 0;
    roomService.archive('r-vis');
    expect(received).toEqual([]);

    db.close();
  });

  it('does not emit viewer-changed on seat change', () => {
    const bridge = new StreamBridge();
    const seats = new EventEmitter();
    const received: StreamEvent[] = [];
    bridge.onOutbound((e) => received.push(e));
    bridge.connect({
      roomSeats: seats,
      screenViewers: { resolveScreenViewer: () => USER_PLAYER },
    });
    seats.emit('seat-changed', { channelId: 'r-hid', seat: 'spectator' });
    expect(received).toEqual([
      { type: 'stream:room-seat-changed', payload: { channelId: 'r-hid', seat: 'spectator' } },
    ]);
  });

  it('emits each of the five new events with a valid shape and drops a malformed one', () => {
    const bridge = new StreamBridge();
    const received: StreamEvent[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    bridge.onOutbound((e) => received.push(e));

    const validEvents: StreamEvent[] = [
      { type: 'stream:room-seat-changed', payload: { channelId: 'r1', seat: 'spectator' } },
      { type: 'stream:room-viewer-changed', payload: { channelId: 'r1' } },
      {
        type: 'stream:room-options-changed',
        payload: { channelId: 'r1', options: { whisperVisibility: 'hidden', progressionMode: 'auto', autoRoundLimit: 5 } },
      },
      {
        type: 'stream:room-auto-run',
        payload: { channelId: 'r1', state: { kind: 'running', runId: 'run-1', roundsDone: 2, limit: 5 } },
      },
      {
        type: 'stream:room-auto-run',
        payload: { channelId: 'r1', state: { kind: 'idle' }, stopReason: 'notice_write_failed' },
      },
      {
        type: 'stream:room-game-owner-changed',
        payload: { channelId: 'r1', gameOwner: { game: 'mafia', gameId: 'g1' } },
      },
      {
        type: 'stream:room-game-owner-changed',
        payload: { channelId: 'r1', gameOwner: null },
      },
    ];
    for (const event of validEvents) {
      expect(bridge.emit(event), event.type).toBe(true);
    }
    expect(received).toEqual(validEvents);

    const invalidEvents: unknown[] = [
      { type: 'stream:room-seat-changed', payload: { channelId: 'r1', seat: 'host' } },
      { type: 'stream:room-viewer-changed', payload: { channelId: 123 } },
      {
        type: 'stream:room-options-changed',
        payload: { channelId: 'r1', options: { whisperVisibility: 'hidden', progressionMode: 'auto' } },
      },
      {
        type: 'stream:room-options-changed',
        payload: { channelId: 'r1', options: { whisperVisibility: 'hidden', progressionMode: 'manual', autoRoundLimit: 3 } },
      },
      {
        type: 'stream:room-auto-run',
        payload: { channelId: 'r1', state: { kind: 'running', runId: 'run-1', roundsDone: 6, limit: 5 } },
      },
      {
        type: 'stream:room-auto-run',
        payload: { channelId: 'r1', state: { kind: 'running', runId: 'run-1', roundsDone: 1, limit: 5 }, stopReason: 'notice_write_failed' },
      },
      {
        type: 'stream:room-game-owner-changed',
        payload: { channelId: 'r1', gameOwner: { game: 'chess', gameId: 'g1' } },
      },
    ];
    for (const bad of invalidEvents) {
      expect(bridge.emit(bad)).toBe(false);
    }
    expect(warn).toHaveBeenCalledTimes(invalidEvents.length);
  });

  it('no file other than stream-bridge emits stream:channel-message', () => {
    const mainDir = join(__dirname, '..', '..');
    const files: string[] = [];
    for (const file of walkTsFiles(mainDir)) {
      const text = readFileSync(file, 'utf8');
      if (text.includes("'stream:channel-message'") || text.includes('"stream:channel-message"')) {
        files.push(relative(mainDir, file).replace(/\\/g, '/'));
      }
    }
    expect(files).toEqual(['streams/stream-bridge.ts']);
  });

  it('LIVE_STREAM_EVENTS lists the five new events', () => {
    expect([...LIVE_STREAM_EVENTS]).toEqual(expect.arrayContaining([
      'stream:room-seat-changed',
      'stream:room-viewer-changed',
      'stream:room-options-changed',
      'stream:room-auto-run',
      'stream:room-game-owner-changed',
    ]));
  });
});
