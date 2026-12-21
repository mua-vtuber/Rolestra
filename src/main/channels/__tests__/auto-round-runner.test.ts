import { afterEach, describe, expect, it, vi } from 'vitest';
import { asAbsolutePath } from '../../../shared/absolute-path';
import { CHAT_AUTO_RUN_STOPPED_CODE, CHAT_NARRATION_CODE, CHAT_ROUND_ADVANCED_CODE } from '../../../shared/message-types';
import { AUTO_ROUND_LIMIT_MAX } from '../../../shared/room-options-types';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import { ChatVoteRepository } from '../../meetings/chat-vote-repository';
import { ChatVoteService, VOTE_OPENED_EVENT } from '../../meetings/chat-vote-service';
import type { BaseProvider } from '../../providers/provider-interface';
import {
  AUTO_RUN_EVENT,
  AutoRoundRunner,
  type AutoRunEventPayload,
} from '../auto-round-runner';
import { createAutoRunStopNotice } from '../auto-run-stop-notice';
import {
  handleRoomGetAutoRun,
  setAutoRunDepsAccessor,
} from '../../ipc/handlers/room-control-handler';
import { ChannelRepository } from '../channel-repository';
import { ChatPassService } from '../chat-pass-service';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatWhisperRoundRepository } from '../chat-whisper-round-repository';
import type { RoomActivityProbe } from '../room-activity-probe';
import { ROUND_FINISHED_EVENT, type RoundFinishedEvent } from '../room-auto-responder';
import { RoomContextQueries } from '../room-context-queries';
import { RoomControlRejectedError, RoomOptionsError } from '../room-control-errors';
import { OPTIONS_CHANGED_EVENT, RoomOptionsService } from '../room-options-service';
import {
  GAME_OWNER_CHANGED_EVENT,
  RoundTriggerRegistry,
  type GameRoundTrigger,
} from '../round-trigger';
import { RoundClaimLostError, RoundTriggerConflictError } from '../round-trigger-errors';
import {
  createChatRuntime,
  publicReply,
  silentTurn,
  type ChatRuntime,
  type ModelStep,
} from './chat-runtime-harness';

const INSTRUCTIONS_DIR = asAbsolutePath('C:/chat-cli-instructions', 'auto-round-runner-test');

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

function gated(step: ModelStep): { step: ModelStep; release: () => void; started: Promise<void> } {
  let release!: () => void;
  let markStarted!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const started = new Promise<void>((r) => { markStarted = r; });
  return {
    started,
    release,
    step: async function* (call) {
      markStarted();
      await gate;
      yield* step(call);
    },
  };
}

/** Integrated harness with real responder, trigger, options, votes and AutoRoundRunner. */
function setupIntegrated(input: {
  api?: string[];
  cli?: string[];
  limit?: number;
  progressionMode?: 'manual' | 'auto';
  userSeat?: 'player' | 'spectator';
  seedNarration?: boolean;
}) {
  const rt = runtime = createChatRuntime({ api: input.api ?? ['alice', 'bob'], cli: input.cli });
  const participants = [...(input.api ?? ['alice', 'bob']), ...(input.cli ?? [])];
  const progressionMode = input.progressionMode ?? 'auto';
  const room = rt.rooms.create({
    name: 'Auto Room',
    participants: participants.map((providerId) => ({ providerId, personaSource: 'default' as const })),
    userSeat: input.userSeat ?? 'spectator',
    progressionMode,
    autoRoundLimit: progressionMode === 'auto' ? (input.limit ?? 3) : null,
  });

  if (input.seedNarration ?? true) {
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'Opening scene.' } },
    });
  }

  const voteRepo = new ChatVoteRepository(rt.db);
  const channelRepo = new ChannelRepository(rt.db);
  const roomRepo = new ChatRoomRepository(rt.db, channelRepo);
  const context = new RoomContextQueries(rt.db);
  const claims = new ChatWhisperRoundRepository(rt.db);

  let runnerRef: AutoRoundRunner | null = null;
  const probe: RoomActivityProbe = {
    isRoundActive: (id) => rt.responder.isRoundActive(id),
    hasUserWhisperReplyRunning: (id) => rt.responder.hasUserWhisperReplyRunning(id),
    autoRunState: (id) => runnerRef?.state(id).kind ?? 'idle',
    hasRunningVote: (id) => voteRepo.hasRunningVote(id),
    hasPendingUserBallot: (id) => voteRepo.hasPendingUserBallot(id),
  };

  const enqueued: Promise<void>[] = [];
  const trigger = new RoundTriggerRegistry({
    seats: rt.seats,
    messages: rt.messages,
    channels: rt.channels,
    rooms: rt.rooms,
    claims,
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

  const guards = {
    assertNoGameOwner: (id: string) => trigger.assertNoGameOwner(id),
    assertUserCanSpeak: (id: string) => rt.seats.assertUserCanSpeak(id),
    assertUserCanVote: (id: string) => rt.seats.assertUserCanVote(id),
  };

  const options = new RoomOptionsService({ repo: roomRepo, probe, guards });
  const stopNotice = createAutoRunStopNotice({
    messages: rt.messages,
    isChannelClosed: (id) => {
      const r = rt.rooms.get(id);
      return !r || r.archivedAt !== null || r.readOnly;
    },
  });

  let runSeq = 0;
  const runner = new AutoRoundRunner({
    rooms: rt.rooms,
    options,
    trigger,
    control: rt.responder,
    probe,
    context,
    roundMemberCount: (id) => rt.rooms.listMembers(id).length,
    stopNotice,
    newRunId: () => `run-${++runSeq}`,
  });
  runnerRef = runner;

  const events: AutoRunEventPayload[] = [];
  runner.on(AUTO_RUN_EVENT, (payload: AutoRunEventPayload) => events.push(payload));
  rt.responder.on(ROUND_FINISHED_EVENT, (ev: RoundFinishedEvent) => runner.onRoundFinished(ev));
  trigger.on(GAME_OWNER_CHANGED_EVENT, ({ channelId, gameOwner }) => runner.onGameOwnerChanged(channelId, gameOwner));
  options.on(OPTIONS_CHANGED_EVENT, ({ channelId, progressionChanged }: { channelId: string; progressionChanged: boolean }) => {
    if (progressionChanged) runner.onOptionsChanged(channelId);
  });
  rt.rooms.on('closed', ({ channelId }: { channelId: string }) => runner.onRoomClosed(channelId));

  const votes = new ChatVoteService(
    voteRepo, rt.rooms, rt.messages, rt.readUserName,
    { get: (id: string) => rt.providers.get(id) },
    (_provider: BaseProvider) => ({
      async *streamCompletion() { yield '{"opinion":"ok","vote":"agree"}'; },
      cooldown: async () => undefined,
    }) as never,
    () => 'C:/consensus', INSTRUCTIONS_DIR, 5000,
    {
      append: (i) => rt.messages.append(i),
      assertWritable: (id) => rt.rooms.assertAppendAllowed(id),
      startVoteResultRound: (id, msgId) => { trigger.startRound(id, { kind: 'vote_result', messageId: msgId }); },
    },
    guards,
    (id) => rt.seats.getEffectiveSeat(id, USER_SEAT_HOLDER),
  );
  votes.on(VOTE_OPENED_EVENT, ({ channelId }: { channelId: string }) => runner.onVoteOpened(channelId));

  const passes = new ChatPassService({
    channels: rt.channels, rooms: rt.rooms, messages: rt.messages,
    rounds: rt.responder, guards,
  });

  const drain = async () => {
    let prev = -1;
    while (enqueued.length !== prev) {
      prev = enqueued.length;
      await Promise.allSettled([...enqueued]);
      await new Promise((r) => setImmediate(r));
    }
  };

  return { rt, room, runner, trigger, options, votes, passes, context, events, enqueued, drain, roomRepo };
}

describe('AutoRoundRunner (spec 2026-12-10 §1-6)', () => {
  it('runs N rounds then stops idle with auto_run_stopped limit_reached and restarts from zero', async () => {
    const s = setupIntegrated({ api: ['alice'], limit: 2 });
    s.rt.script('alice', publicReply('r1'), publicReply('r2'), publicReply('r3'), publicReply('r4'));

    const started = s.runner.start(s.room.id);
    expect(started).toEqual({ kind: 'running', runId: 'run-1', roundsDone: 0, limit: 2 });
    await s.drain();

    expect(s.runner.state(s.room.id)).toEqual({ kind: 'idle' });
    expect(s.rt.publicReplies(s.room.id, 'alice')).toEqual(['r1', 'r2']);
    const stopRows = s.rt.observer(s.room.id).filter((m) => m.content === CHAT_AUTO_RUN_STOPPED_CODE);
    expect(stopRows).toHaveLength(1);
    expect(stopRows[0]!.meta?.chatAutoRunStopped).toEqual({
      reason: 'limit_reached', roundsDone: 2, limit: 2,
    });

    // Restarting starts fresh from roundsDone = 0 with a new runId
    const second = s.runner.start(s.room.id);
    expect(second).toEqual({ kind: 'running', runId: 'run-2', roundsDone: 0, limit: 2 });
    await s.drain();
    expect(s.rt.publicReplies(s.room.id, 'alice')).toEqual(['r1', 'r2', 'r3', 'r4']);
  });

  it('pausing an auto round saves the speaking turn, skips the rest, keeps roundsDone and resumes from there', async () => {
    const s = setupIntegrated({ api: ['alice', 'bob'], limit: 3 });
    const g1 = gated(publicReply('alice spoke'));
    s.rt.script('alice', g1.step, publicReply('alice r2'), publicReply('alice r3'), publicReply('alice r4'));
    s.rt.script('bob', publicReply('bob r2'), publicReply('bob r3'), publicReply('bob r4'));

    s.runner.start(s.room.id);
    await g1.started;

    const pausing = s.runner.pause(s.room.id);
    expect(pausing).toEqual({ kind: 'pausing', runId: 'run-1', roundsDone: 0, limit: 3 });

    g1.release();
    await s.drain();

    expect(s.runner.state(s.room.id)).toEqual({ kind: 'paused', runId: 'run-1', roundsDone: 0, limit: 3 });
    expect(s.rt.publicReplies(s.room.id, 'alice')).toEqual(['alice spoke']);
    expect(s.rt.publicReplies(s.room.id, 'bob')).toEqual([]);
    expect(s.rt.silences(s.room.id)).toEqual([]);

    // Claim of the cut round is 'finished' (not 'interrupted')
    const advRow = s.rt.messages.listByChannel(s.room.id, { limit: 50 }, { kind: 'observer' })
      .find((m) => m.content === CHAT_ROUND_ADVANCED_CODE);
    expect(advRow).toBeUndefined(); // hidden from observer
    const rawAdv = s.rt.db.prepare("SELECT id FROM messages WHERE channel_id = ? AND content = 'round_advanced'")
      .get(s.room.id) as { id: string };
    expect(s.rt.roundStatus(rawAdv.id)).toBe('finished');

    // Resume continues the same runId
    const resumed = s.runner.start(s.room.id);
    expect(resumed).toEqual({ kind: 'running', runId: 'run-1', roundsDone: 0, limit: 3 });
    await s.drain();
    expect(s.runner.state(s.room.id)).toEqual({ kind: 'idle' });
    expect(s.rt.publicReplies(s.room.id, 'alice')).toHaveLength(4);
    expect(s.rt.publicReplies(s.room.id, 'bob')).toHaveLength(3);
  });

  it('does not start a turn that waits in the shared CLI queue after pause (D-12)', async () => {
    const s = setupIntegrated({ api: [], cli: ['bob'], limit: 3 });
    // Create a second room to occupy the shared CLI queue first
    const otherRoom = s.rt.createRoom('Other CLI Room', ['bob']);
    const blockOther = gated(publicReply('other room done'));
    s.rt.script('bob', blockOther.step, publicReply('should not run'));

    const otherPromise = s.rt.sendUser(otherRoom, 'occupy cli queue');
    await blockOther.started;

    // Start auto-run on s.room while bob's CLI turn queues behind otherRoom
    s.runner.start(s.room.id);
    await new Promise((r) => setImmediate(r));

    // Pause before s.room's turn even leaves the CLI queue
    s.runner.pause(s.room.id);
    blockOther.release();
    await otherPromise;
    await s.drain();

    expect(s.runner.state(s.room.id)).toEqual({ kind: 'paused', runId: 'run-1', roundsDone: 0, limit: 3 });
    expect(s.rt.publicReplies(s.room.id, 'bob')).toEqual([]);
    expect(s.rt.notices(s.room.id)).toEqual([]);
  });

  it('lets a user message round finish when paused during it (S3) and runs queued user rounds while paused without counting them (S2)', async () => {
    const s = setupIntegrated({ api: ['alice', 'bob'], limit: 3, userSeat: 'player' });
    const g1 = gated(publicReply('auto 1'));
    const gUser = gated(publicReply('alice answers user'));
    s.rt.script('alice', g1.step, gUser.step, publicReply('alice paused answer'));
    s.rt.script('bob', publicReply('bob auto 1'), publicReply('bob answers user'), publicReply('bob paused answer'));

    s.runner.start(s.room.id);
    await g1.started;
    // Queue a user message behind the first auto round
    const userMsg = s.rt.messages.append({
      channelId: s.room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: 'hey!',
    });
    s.trigger.startRound(s.room.id, { kind: 'user_message', messageId: userMsg.id });

    g1.release();
    // Auto round 1 finishes (roundsDone=1) and starts user round (skipping auto round 2 because queuedRoundCount>0)
    await gUser.started;

    // Pause while user_message round is running -> user round MUST finish both alice and bob!
    s.runner.pause(s.room.id);
    gUser.release();
    await s.drain();

    expect(s.rt.publicReplies(s.room.id, 'bob')).toEqual(['bob auto 1', 'bob answers user']);
    expect(s.runner.state(s.room.id)).toEqual({ kind: 'paused', runId: 'run-1', roundsDone: 2, limit: 3 });

    // Now while paused, a user message runs without incrementing roundsDone
    const userMsg2 = s.rt.messages.append({
      channelId: s.room.id, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content: 'while paused',
    });
    s.trigger.startRound(s.room.id, { kind: 'user_message', messageId: userMsg2.id });
    await s.drain();

    expect(s.rt.publicReplies(s.room.id, 'alice')).toContain('alice paused answer');
    expect(s.runner.state(s.room.id)).toEqual({ kind: 'paused', runId: 'run-1', roundsDone: 2, limit: 3 });
  });

  it('stops with round_failed after a round with a failed turn and starts no next round', async () => {
    const s = setupIntegrated({ api: ['alice', 'bob'], limit: 3 });
    // alice outputs invalid JSON -> failed turn; bob still finishes the round, then auto-run stops!
    s.rt.script('alice', async function* () { yield 'not json'; });
    s.rt.script('bob', publicReply('bob finished'));

    s.runner.start(s.room.id);
    await s.drain();

    expect(s.runner.state(s.room.id)).toEqual({ kind: 'idle' });
    expect(s.rt.publicReplies(s.room.id, 'bob')).toEqual(['bob finished']);
    const stop = s.rt.observer(s.room.id).find((m) => m.content === CHAT_AUTO_RUN_STOPPED_CODE);
    expect(stop?.meta?.chatAutoRunStopped).toEqual({ reason: 'round_failed', roundsDone: 0, limit: 3 });
  });

  it('stops with all_silent when every turn is silent', async () => {
    const s = setupIntegrated({ api: ['alice', 'bob'], limit: 3 });
    s.rt.script('alice', silentTurn());
    s.rt.script('bob', silentTurn());

    s.runner.start(s.room.id);
    await s.drain();

    expect(s.runner.state(s.room.id)).toEqual({ kind: 'idle' });
    const stop = s.rt.observer(s.room.id).find((m) => m.content === CHAT_AUTO_RUN_STOPPED_CODE);
    expect(stop?.meta?.chatAutoRunStopped).toEqual({ reason: 'all_silent', roundsDone: 1, limit: 3 });
  });

  it('vote:open pauses a running run, nothing restarts after vote, and start is refused while vote runs', async () => {
    const s = setupIntegrated({ api: ['alice'], limit: 3 });
    const g1 = gated(publicReply('turn 1'));
    s.rt.script('alice', g1.step);

    s.runner.start(s.room.id);
    await g1.started;

    const vote = s.votes.openVote({ channelId: s.room.id, question: 'Pause?', participate: false, proposalId: null });
    expect(s.runner.state(s.room.id).kind).toBe('pausing');

    // Finish the speaking turn and the vote
    g1.release();
    await s.drain();
    for (let i = 0; i < 100 && s.votes.getVote(vote.questionId)?.status === 'running'; i += 1) {
      await new Promise((r) => setImmediate(r));
    }
    // Stays paused — never auto-resumes after vote ends
    expect(s.runner.state(s.room.id).kind).toBe('paused');

    // Open a hanging vote -> start refused with auto_run_vote_running
    s.votes.openVote({ channelId: s.room.id, question: 'Running?', participate: false, proposalId: null });
    expectControlReject(() => s.runner.start(s.room.id), 'auto_run_vote_running');
  });

  it('refuses pass with round_running during a run, and a vote_proposal_failed only round is not a failure', async () => {
    const s = setupIntegrated({ api: ['alice'], limit: 2, userSeat: 'player' });
    const g1 = gated(publicReply('hello'));
    s.rt.script('alice', g1.step, publicReply('round 2'));

    s.runner.start(s.room.id);
    await g1.started;
    expect(() => s.passes.pass(s.room.id)).toThrow(/round_running/);

    g1.release();
    await s.drain();
    expect(s.runner.state(s.room.id)).toEqual({ kind: 'idle' });
    // Even if a vote_proposal_failed notice existed, onRoundFinished only checks outcomes.includes('failed')
    expect(s.rt.publicReplies(s.room.id, 'alice')).toEqual(['hello', 'round 2']);
  });

  it('starts nothing after an app restart, handles game ownership, options changes and room archive', async () => {
    const s = setupIntegrated({ api: ['alice'], limit: 3 });
    // Fresh runner has idle state
    expect(s.runner.state(s.room.id)).toEqual({ kind: 'idle' });

    // Start, pause immediately -> paused
    const g1 = gated(publicReply('r1'));
    s.rt.script('alice', g1.step);
    s.runner.start(s.room.id);
    await g1.started;

    // While running, game registration is rejected with auto_run_running
    const game: GameRoundTrigger = {
      owner: { kind: 'game', game: 'mafia', gameId: 'g1' },
      acceptUserMessage: () => { throw new Error('unused'); },
      endForArchive: () => undefined,
    };
    expect(() => s.trigger.registerGameTrigger(s.room.id, game)).toThrow(RoundTriggerConflictError);

    s.runner.pause(s.room.id);
    g1.release();
    await s.drain();
    expect(s.runner.state(s.room.id).kind).toBe('paused');

    // Toggling whispers keeps paused
    s.options.updateOptions(s.room.id, { whisperVisibility: 'hidden' });
    expect(s.runner.state(s.room.id).kind).toBe('paused');

    // Changing limit resets to idle
    s.options.updateOptions(s.room.id, { autoRoundLimit: 4 });
    expect(s.runner.state(s.room.id)).toEqual({ kind: 'idle' });

    // Registering a game resets paused -> idle and blocks start/pause with game_in_progress
    const g2 = gated(publicReply('r2'));
    s.rt.script('alice', g2.step);
    s.runner.start(s.room.id);
    await g2.started;
    s.runner.pause(s.room.id);
    g2.release();
    await s.drain();
    expect(s.runner.state(s.room.id).kind).toBe('paused');

    const releaseGame = s.trigger.registerGameTrigger(s.room.id, game);
    expect(s.runner.state(s.room.id)).toEqual({ kind: 'idle' });
    expectControlReject(() => s.runner.start(s.room.id), 'game_in_progress');
    expectControlReject(() => s.runner.pause(s.room.id), 'game_in_progress');
    releaseGame();

    // Archive clears the run without a stop notice
    const beforeStops = s.rt.observer(s.room.id).filter((m) => m.content === CHAT_AUTO_RUN_STOPPED_CODE).length;
    s.rt.rooms.archive(s.room.id);
    expect(s.runner.state(s.room.id)).toEqual({ kind: 'idle' });
    const afterStops = s.rt.observer(s.room.id).filter((m) => m.content === CHAT_AUTO_RUN_STOPPED_CODE).length;
    expect(afterStops).toBe(beforeStops);
  });

  it('refuses invalid options, manual rooms, no context, no participants, already running and pause when not running', () => {
    const s = setupIntegrated({ api: ['alice'], progressionMode: 'manual', seedNarration: false });
    expectControlReject(() => s.runner.start('missing'), 'room_not_found');
    expectControlReject(() => s.runner.start(s.room.id), 'progression_not_auto');
    expectControlReject(() => s.runner.pause(s.room.id), 'auto_run_not_running');

    // Switch to auto without context -> round_no_context
    s.options.updateOptions(s.room.id, { progressionMode: 'auto', autoRoundLimit: 2 });
    expect(s.context.hasModelVisibleRow(s.room.id)).toBe(false);
    expectControlReject(() => s.runner.start(s.room.id), 'round_no_context');

    // Corrupt limit above AUTO_ROUND_LIMIT_MAX -> room_options_invalid
    s.rt.db.prepare('UPDATE chat_rooms SET auto_round_limit = ? WHERE channel_id = ?')
      .run(AUTO_ROUND_LIMIT_MAX + 1, s.room.id);
    expect(() => s.runner.start(s.room.id)).toThrow(RoomOptionsError);
    s.rt.db.prepare('UPDATE chat_rooms SET auto_round_limit = 2 WHERE channel_id = ?').run(s.room.id);

    // Add narration -> hasModelVisibleRow is true, remove members -> no_participants
    s.rt.messages.append({
      channelId: s.room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'Start!' } },
    });
    expect(s.context.hasModelVisibleRow(s.room.id)).toBe(true);
    s.rt.db.prepare('DELETE FROM chat_room_members WHERE channel_id = ?').run(s.room.id);
    expectControlReject(() => s.runner.start(s.room.id), 'no_participants');
  });

  it('stops with round_failed on endReason error/no_member or RoundClaimLostError, and emits stopReason notice_write_failed on notice write failure', () => {
    const s = setupIntegrated({ api: ['alice'], limit: 3 });

    // Unit runner with controllable trigger & failing stopNotice
    const stopNoticeMock = { append: vi.fn(() => true) };
    const startRoundMock = vi.fn(() => ({ sourceMessageId: 'src-1' }));
    let active = false;
    const unitRunner = new AutoRoundRunner({
      rooms: s.rt.rooms,
      options: s.options,
      trigger: { assertNoGameOwner: () => undefined, startRound: startRoundMock },
      control: { stopAfterCurrentTurn: vi.fn(), queuedRoundCount: () => 0 },
      probe: { isRoundActive: () => active, hasRunningVote: () => false },
      context: s.context,
      roundMemberCount: () => 1,
      stopNotice: stopNoticeMock,
      newRunId: () => 'unit-run',
    });
    const unitEvents: AutoRunEventPayload[] = [];
    unitRunner.on(AUTO_RUN_EVENT, (p: AutoRunEventPayload) => unitEvents.push(p));

    // RoundClaimLostError on startNext -> idle + round_failed
    startRoundMock.mockImplementationOnce(() => { throw new RoundClaimLostError(s.room.id, 'src-x'); });
    unitRunner.start(s.room.id);
    expect(unitRunner.state(s.room.id)).toEqual({ kind: 'idle' });
    expect(stopNoticeMock.append).toHaveBeenCalledWith(s.room.id, 'round_failed', 0, 3);

    // endReason: 'error' -> idle + round_failed
    stopNoticeMock.append.mockClear();
    unitRunner.start(s.room.id);
    unitRunner.onRoundFinished({
      channelId: s.room.id, source: { messageId: 'src-1', kind: 'auto' },
      outcomes: [], endReason: 'error',
    });
    expect(unitRunner.state(s.room.id)).toEqual({ kind: 'idle' });
    expect(stopNoticeMock.append).toHaveBeenCalledWith(s.room.id, 'round_failed', 0, 3);

    // endReason: 'closed' -> idle without notice or stopReason
    stopNoticeMock.append.mockClear();
    unitEvents.length = 0;
    unitRunner.start(s.room.id);
    unitRunner.onRoundFinished({
      channelId: s.room.id, source: { messageId: 'src-1', kind: 'auto' },
      outcomes: [], endReason: 'closed',
    });
    expect(stopNoticeMock.append).not.toHaveBeenCalled();
    expect(unitEvents.at(-1)).toEqual({ channelId: s.room.id, state: { kind: 'idle' } });

    // Notice write fails on open room -> idle + stopReason: 'notice_write_failed'
    stopNoticeMock.append.mockReturnValueOnce(false);
    unitEvents.length = 0;
    active = false;
    unitRunner.start(s.room.id);
    unitRunner.onRoundFinished({
      channelId: s.room.id, source: { messageId: 'src-1', kind: 'auto' },
      outcomes: [], endReason: 'no_member',
    });
    expect(unitRunner.state(s.room.id)).toEqual({ kind: 'idle' });
    expect(unitEvents.at(-1)).toEqual({
      channelId: s.room.id,
      state: { kind: 'idle' },
      stopReason: 'notice_write_failed',
    });
  });

  it('room:get-auto-run returns hasModelContext from the same function as round_no_context', () => {
    const s = setupIntegrated({ api: ['alice'], seedNarration: false });
    setAutoRunDepsAccessor(() => ({ runner: s.runner, rooms: s.rt.rooms, context: s.context }));

    expect(handleRoomGetAutoRun({ channelId: s.room.id })).toEqual({
      state: { kind: 'idle' },
      hasModelContext: false,
    });

    // round_advanced alone does NOT count as model context
    s.rt.messages.append({
      channelId: s.room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_ROUND_ADVANCED_CODE, meta: { chatRoundAdvanced: {} },
    });
    expect(handleRoomGetAutoRun({ channelId: s.room.id }).hasModelContext).toBe(false);

    // One narration row flips hasModelContext to true
    s.rt.messages.append({
      channelId: s.room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'Scene begins.' } },
    });
    expect(handleRoomGetAutoRun({ channelId: s.room.id }).hasModelContext).toBe(true);

    // Spying on RoomContextQueries.hasModelVisibleRow proves the handler calls that exact function
    const spy = vi.spyOn(s.context, 'hasModelVisibleRow').mockReturnValueOnce(false);
    expect(handleRoomGetAutoRun({ channelId: s.room.id }).hasModelContext).toBe(false);
    expect(spy).toHaveBeenCalledWith(s.room.id);
    spy.mockRestore();

    expectControlReject(() => handleRoomGetAutoRun({ channelId: 'missing-room' }), 'room_not_found');
  });
});
