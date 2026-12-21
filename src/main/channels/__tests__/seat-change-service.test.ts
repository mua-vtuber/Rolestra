import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_SEAT_CHANGED_CODE } from '../../../shared/message-types';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import { ChatVoteRepository } from '../../meetings/chat-vote-repository';
import { StreamBridge } from '../../streams/stream-bridge';
import { AutoRoundRunner } from '../auto-round-runner';
import { ChannelRepository } from '../channel-repository';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatWhisperRoundRepository } from '../chat-whisper-round-repository';
import type { RoomActivityProbe } from '../room-activity-probe';
import { RoomControlRejectedError } from '../room-control-errors';
import { RoomOptionsService } from '../room-options-service';
import { SEAT_CHANGED_EVENT } from '../room-seat-service';
import { RoundTriggerRegistry, type GameRoundTrigger } from '../round-trigger';
import { ScreenViewerResolver } from '../screen-viewer';
import { SeatChangeService } from '../seat-change-service';
import {
  createChatRuntime,
  privateReply,
  publicReply,
  type ChatRuntime,
} from './chat-runtime-harness';

let runtime: ChatRuntime | null = null;
afterEach(() => {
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

function setup(initialSeat: 'player' | 'spectator' = 'player') {
  const rt = runtime = createChatRuntime({ api: ['alice'] });
  rt.setUserNickname('Mina');
  const room = rt.rooms.create({
    name: 'Seat Room',
    participants: [{ providerId: 'alice', personaSource: 'default' }],
    userSeat: initialSeat,
    progressionMode: 'auto',
    autoRoundLimit: 5,
  });

  const voteRepo = new ChatVoteRepository(rt.db);
  let roundActive = false;
  let whisperReplyRunning = false;
  const autoRunner = new AutoRoundRunner();
  let overrideAutoState: 'idle' | 'running' | 'pausing' | 'paused' | null = null;

  const probe: RoomActivityProbe = {
    isRoundActive: () => roundActive,
    hasUserWhisperReplyRunning: () => whisperReplyRunning,
    autoRunState: (id) => overrideAutoState ?? autoRunner.state(id).kind,
    hasRunningVote: (id) => voteRepo.hasRunningVote(id),
    hasPendingUserBallot: (id) => voteRepo.hasPendingUserBallot(id),
  };

  const trigger = new RoundTriggerRegistry({
    seats: rt.seats,
    messages: rt.messages,
    channels: rt.channels,
    rooms: rt.rooms,
    claims: new ChatWhisperRoundRepository(rt.db),
    enqueuer: { enqueueRound: vi.fn(() => Promise.resolve()), isRoundActive: () => roundActive },
    probe,
    now: () => 1,
  });

  const resetAutoRun = vi.fn((id: string) => autoRunner.reset(id));

  const service = new SeatChangeService({
    db: rt.db,
    rooms: rt.rooms,
    seats: rt.seats,
    messages: rt.messages,
    probe,
    guards: { assertNoGameOwner: (id) => trigger.assertNoGameOwner(id) },
    resetAutoRun,
  });

  return {
    rt, room, service, voteRepo, trigger, autoRunner, probe, resetAutoRun,
    setRoundActive: (v: boolean) => { roundActive = v; },
    setWhisperReplyRunning: (v: boolean) => { whisperReplyRunning = v; },
    setOverrideAutoState: (v: 'idle' | 'running' | 'pausing' | 'paused' | null) => { overrideAutoState = v; },
  };
}

describe('SeatChangeService (spec 2026-12-10 §4-1, §4-2)', () => {
  it('rejects with seat_change_round_running while a round runs or a user whisper reply runs', () => {
    const s = setup('player');
    s.setRoundActive(true);
    expectControlReject(() => s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator'), 'seat_change_round_running');

    s.setRoundActive(false);
    s.setWhisperReplyRunning(true);
    expectControlReject(() => s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator'), 'seat_change_round_running');
  });

  it('rejects with seat_change_auto_running while auto run is running or pausing', () => {
    const s = setup('player');
    s.setOverrideAutoState('running');
    expectControlReject(() => s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator'), 'seat_change_auto_running');

    s.setOverrideAutoState('pausing');
    expectControlReject(() => s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator'), 'seat_change_auto_running');
  });

  it('rejects with seat_change_vote_pending for a running or an interrupted vote waiting for the user ballot', () => {
    const s = setup('player');
    s.voteRepo.open({
      voteId: 'v1', questionId: 'q1', channelId: s.room.id, question: 'Vote?',
      participants: [{ providerId: 'alice', displayName: 'ALICE', persona: 'p' }],
      participate: true, proposalId: null, openedSeat: 'player',
    });
    expectControlReject(() => s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator'), 'seat_change_vote_pending');

    // Interrupted vote with pending user ballot still blocks switching to spectator
    s.voteRepo.interruptRunning();
    expectControlReject(() => s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator'), 'seat_change_vote_pending');
  });

  it('rejects with game_in_progress, room_archived and room_not_found in spec order', () => {
    const s = setup('player');
    expectControlReject(() => s.service.setSeat('missing-room', USER_SEAT_HOLDER, 'spectator'), 'room_not_found');

    const game: GameRoundTrigger = {
      owner: { kind: 'game', game: 'mafia', gameId: 'g1' },
      acceptUserMessage: () => { throw new Error('unused'); },
      endForArchive: () => undefined,
    };
    s.trigger.registerGameTrigger(s.room.id, game);
    expectControlReject(() => s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator'), 'game_in_progress');

    s.rt.db.prepare('UPDATE chat_rooms SET archived_at = 123 WHERE channel_id = ?').run(s.room.id);
    expectControlReject(() => s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator'), 'room_archived');
  });

  it('stores the seat and a seat_changed row in one transaction and rolls back both on notice failure', () => {
    const s = setup('player');
    const failingService = new SeatChangeService({
      db: s.rt.db,
      rooms: s.rt.rooms,
      seats: s.rt.seats,
      messages: { append: () => { throw new Error('notice write failed'); } },
      probe: s.probe,
      guards: { assertNoGameOwner: () => undefined },
      resetAutoRun: s.resetAutoRun,
    });
    expect(() => failingService.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator')).toThrow('notice write failed');
    // Seat must have rolled back to 'player'
    expect(s.rt.seats.getEffectiveSeat(s.room.id, USER_SEAT_HOLDER)).toBe('player');

    const result = s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator');
    expect(result).toEqual({ seat: 'spectator', changed: true });
    expect(s.rt.seats.getEffectiveSeat(s.room.id, USER_SEAT_HOLDER)).toBe('spectator');
    const rows = s.rt.observer(s.room.id);
    expect(rows.some((m) => m.role === 'system' && m.content === CHAT_SEAT_CHANGED_CODE &&
      m.meta?.chatSeatChanged?.seat === 'spectator')).toBe(true);
  });

  it('returns changed false without a notice or event for the same seat', () => {
    const s = setup('player');
    const onSeatChanged = vi.fn();
    s.rt.seats.on(SEAT_CHANGED_EVENT, onSeatChanged);

    const res = s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'player');
    expect(res).toEqual({ seat: 'player', changed: false });
    expect(onSeatChanged).not.toHaveBeenCalled();
    expect(s.rt.observer(s.room.id)).toHaveLength(0);
  });

  it('resets a paused auto run to idle on seat change', () => {
    const s = setup('player');
    s.setOverrideAutoState('paused');
    s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator');
    expect(s.resetAutoRun).toHaveBeenCalledWith(s.room.id);
  });

  it('emits stream:room-seat-changed and no viewer-changed', () => {
    const s = setup('player');
    const options = new RoomOptionsService({
      repo: new ChatRoomRepository(s.rt.db, new ChannelRepository(s.rt.db)),
      probe: s.probe,
      guards: { assertNoGameOwner: () => undefined },
    });
    const bridge = new StreamBridge();
    const events: Array<{ type: string; payload: unknown }> = [];
    bridge.onOutbound((ev) => events.push(ev));
    bridge.connect({
      screenViewers: new ScreenViewerResolver({ options, rooms: s.rt.rooms }),
      roomSeats: s.rt.seats,
      roomOptions: options,
    });

    s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator');
    expect(events.some((ev) => ev.type === 'stream:room-seat-changed')).toBe(true);
    expect(events.some((ev) => ev.type === 'stream:room-viewer-changed')).toBe(false);
  });

  it('keeps old AI-to-user whispers visible after switching to spectator', async () => {
    const s = setup('player');
    s.rt.script('alice', privateReply('secret answer'));
    await s.rt.sendWhisper(s.room, 'alice', 'secret question');

    s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator');

    const visibleForPlayer = s.rt.messages.listByChannel(s.room.id, { limit: 50 }, { kind: 'user-player' });
    const contents = visibleForPlayer.map((m) => m.content);
    expect(contents).toContain('secret question');
    expect(contents).toContain('secret answer');
  });

  it('the next model input shows the left-the-conversation line', async () => {
    const s = setup('player');
    s.service.setSeat(s.room.id, USER_SEAT_HOLDER, 'spectator');

    const adv = s.rt.messages.append({
      channelId: s.room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: 'round_advanced', meta: { chatRoundAdvanced: {} },
    });
    s.rt.script('alice', publicReply('Goodbye Mina!'));
    await s.rt.startRound(s.room, adv, 'advance');

    const input = s.rt.callsFor('alice')[0]!.messages.map((m) => m.content).join('\n');
    expect(input).toContain('[Room notice] "Mina" left the conversation.');
  });
});
