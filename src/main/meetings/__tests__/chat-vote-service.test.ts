import { afterEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { ChatVoteRepository } from '../chat-vote-repository';
import { ChatVoteService } from '../chat-vote-service';
import type { BaseProvider } from '../../providers/provider-interface';
import { asAbsolutePath } from '../../../shared/absolute-path';
import { SystemRowInModelInputError } from '../../channels/message-visibility';
import { CHAT_RUNTIME_ENVIRONMENT_RULE, withChatRuntimeRules } from '../../members/persona-builder';
import { CHAT_PASS_MODEL_LINE, userNameHintLine } from '../../channels/chat-whisper-output';
import { CHAT_PASS_CODE, type MessageViewer } from '../../../shared/message-types';
import { ProviderCallError } from '../../providers/provider-call-error';
import type { Message as ProviderMessage } from '../../../shared/provider-types';
import { createChatRuntime, type ChatRuntime } from '../../channels/__tests__/chat-runtime-harness';
import {
  setupVoteRoom, settle, stalled, held, type HistoryRow, type MockResponse,
} from './chat-vote-fixtures';
import { InvalidUserNicknameSettingError } from '../../user-profile/model-user-name';

const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) if (db.open) db.close(); });

function setup(responses: Record<string, MockResponse> = {}, timeoutMs = 60_000, history?: HistoryRow[]) {
  const ctx = setupVoteRoom(responses, timeoutMs, history);
  opened.push(ctx.db);
  return ctx;
}

describe('chat vote runtime', () => {
  it('refuses a stored system row in the vote context instead of sending it to any model', () => {
    // The public viewer SQL excludes stored system rows; this simulates that
    // filter regressing with a legacy failure line (spec 2026-09-29 §C).
    const { service, calls, open, count } = setup({}, 60_000, [
      { role: 'system', content: '응답 실패: codex.cmd exited 1', authorKind: 'member', authorId: 'a', meta: null },
    ]);
    expect(() => open()).toThrow(SystemRowInModelInputError);
    expect(service.listVotes('room')).toEqual([]);
    expect(count('opinion')).toBe(0);
    expect(calls).toEqual([]);
  });

  it('shows a pass row in the vote context as the pass line, never as its stored code (spec 2026-10-01 F1)', async () => {
    const { calls, open } = setup({}, 60_000, [
      { role: 'user', content: CHAT_PASS_CODE, authorKind: 'user', authorId: 'user', meta: { chatPass: CHAT_PASS_CODE } },
    ]);
    open();
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    const context = JSON.stringify(calls[0]?.messages);
    expect(context).toContain(CHAT_PASS_MODEL_LINE);
    expect(context).not.toContain(CHAT_PASS_CODE);
  });

  it('labels the user by the nickname and names them in the question, never "User" (spec 2026-10-22 6-1, 6-3)', async () => {
    const { calls, open, userName } = setup();
    userName.current = 'Mina';
    open();
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    for (const call of calls) {
      expect(call.messages[0]?.content).toBe('[Speaker: "Mina"]\nroom history');
      expect(call.messages.at(-1)?.content.endsWith(userNameHintLine('Mina'))).toBe(true);
      expect(JSON.stringify(call.messages)).not.toContain('"User"');
    }
  });

  it('refuses to open a vote while the user is named like an AI of the room (spec 2026-10-22 6-4)', () => {
    const { service, calls, open, count, userName } = setup();
    userName.current = ' b ';
    expect(() => open()).toThrow('vote_open_rejected:user_name_in_use');
    expect(service.listVotes('room')).toEqual([]);
    expect(count('opinion')).toBe(0);
    expect(calls).toEqual([]);
  });

  it('refuses to open a vote with its own code while the stored nickname is broken', () => {
    const { service, calls, open, count, userName } = setup();
    userName.read = () => { throw new InvalidUserNicknameSettingError(); };
    expect(() => open()).toThrow('vote_open_rejected:user_name_invalid');
    expect(service.listVotes('room')).toEqual([]);
    expect(count('opinion')).toBe(0);
    expect(calls).toEqual([]);
  });

  it('reads an invite notice as the join line and still refuses any other system row (spec 2026-10-22 7-2)', async () => {
    const invite: HistoryRow = { role: 'system', content: 'member_invited', authorKind: 'system', authorId: 'system',
      meta: { chatMemberInvited: { providerId: 'c', displayName: 'Old C' } } };
    const { calls, open } = setup({}, 60_000, [invite]);
    open();
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[0]?.messages[0]).toEqual({ role: 'user', content: '[Room notice]\n"C" joined the room.' });
    const broken = setup({}, 60_000, [{ ...invite, meta: { chatError: 'timeout' } }]);
    expect(() => broken.open()).toThrow(SystemRowInModelInputError);
  });

  it('runs every AI once and counts three votes separately', async () => {
    const { service, calls, viewers, open } = setup({
      a: '{"opinion":"yes","vote":"agree"}',
      b: '{"opinion":"no","vote":"oppose"}',
      c: '{"opinion":"maybe","vote":"abstain"}',
    });
    const first = open();
    expect(first.status).toBe('running');
    expect(first.userBallot).toBeNull();
    await settle();
    const result = service.getVote(first.questionId);
    expect(result?.counts).toEqual({ agree: 1, oppose: 1, abstain: 1, pending: 0, failed: 0, skipped: 0, total: 3 });
    expect(result?.status).toBe('completed');
    expect(calls).toHaveLength(3);
    // The stored snapshot plus the runtime rule, added once at call time (spec 2026-10-01 F4-6).
    expect(calls.every((call) => call.persona === withChatRuntimeRules(`persona-${call.id}`))).toBe(true);
    expect(calls.every((call) => call.persona.split(CHAT_RUNTIME_ENVIRONMENT_RULE).length === 2)).toBe(true);
    expect(viewers).toEqual(['a', 'b', 'c'].map((providerId) => ({ kind: 'member-public', providerId })));
  });

  it('sends a new vote the question line only and never teaches the proposal syntax (spec 5-2, 7)', async () => {
    const { calls, open } = setup();
    open({ question: '  Should we adopt plan B?  ' });
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    const prompt = calls[0]!.messages.at(-1)!;
    expect(prompt).toEqual({ role: 'user', content: 'Vote question: Should we adopt plan B?\n' +
      'Respond with only JSON {"opinion":"non-empty opinion","vote":"agree|oppose|abstain"}. No other fields or text.\n' +
      userNameHintLine('User') });
    for (const call of calls) expect(JSON.stringify(call)).not.toContain('[##');
  });

  it('fails malformed or forged replies without turning failures into abstentions', async () => {
    const { service, open } = setup({ a: '{"opinion":"", "vote":"agree"}', b: '{"opinion":"ok","vote":"oppose","providerId":"a"}', c: new Error('offline') });
    const vote = open(); await settle();
    const result = service.getVote(vote.questionId);
    expect(result?.counts).toEqual({ agree: 0, oppose: 0, abstain: 0, pending: 0, failed: 3, skipped: 0, total: 3 });
    expect(result?.participants.map((part) => part.error)).toEqual(['invalid_response','invalid_response','provider_error']);
  });

  it('stores a known provider failure cause and leaves every other failure without one (spec 2026-10-08 F3)', async () => {
    const { service, db, open } = setup({
      a: new ProviderCallError('Local LLM error 503: busy', 'service-busy', 'HTTP 503'),
      b: '{"opinion":"", "vote":"agree"}',
      c: new Error('offline'),
    });
    const vote = open(); await settle();
    expect(service.getVote(vote.questionId)?.participants.map((part) => [part.error, part.errorCause, part.errorDetail])).toEqual([
      ['provider_error', 'service-busy', 'HTTP 503'],
      ['invalid_response', null, null],
      ['provider_error', null, null],
    ]);
    // An unknown stored cause is broken data and is not hidden.
    db.prepare("UPDATE chat_vote_participants SET error_cause = 'mystery' WHERE provider_id = 'c'").run();
    expect(() => service.getVote(vote.questionId)).toThrow(/Unknown vote failure cause "mystery"/);
  });

  it('interrupts on archive and rejects late responses', async () => {
    const response = held();
    const { service, roomService, open } = setup({ a: response.promise });
    const vote = open();
    await settle();
    roomService.archive('room');
    expect(() => open()).toThrow(/archived/);
    response.resolve('{"opinion":"late","vote":"agree"}');
    await settle();
    expect(service.getVote(vote.questionId)?.status).toBe('interrupted');
    expect(service.getVote(vote.questionId)?.counts).toEqual({
      agree: 0, oppose: 0, abstain: 0, pending: 0, failed: 3, skipped: 0, total: 3 });
  });

  it('marks persisted running votes with waiting AIs interrupted after restart without calling providers', () => {
    const { service, db, calls, open } = setup();
    const vote = open();
    new ChatVoteRepository(db).interruptRunning();
    expect(service.getVote(vote.questionId)?.status).toBe('interrupted');
    expect(calls).toHaveLength(0);
  });

  it('preserves participant identity after provider removal and cascades on room delete', async () => {
    const { service, db, roomService, available, open } = setup();
    available.delete('b');
    const vote = open(); await settle();
    db.prepare("DELETE FROM providers WHERE id = 'b'").run();
    expect(service.getVote(vote.questionId)?.participants[1]).toMatchObject({
      providerId: 'b', displayName: 'B', status: 'failed', error: 'provider_unavailable',
    });
    roomService.archive('room'); roomService.delete('room');
    expect(service.getVote(vote.questionId)).toBeNull();
  });

  it('rejects a valid late ballot when its provider disappears during generation', async () => {
    const response = held();
    const { service, db, available, calls, open } = setup({ a: response.promise });
    const vote = open();
    await settle();
    expect(calls.map((call) => call.id)).toEqual(['a']);
    available.delete('a');
    db.prepare("DELETE FROM providers WHERE id = 'a'").run();
    response.resolve('{"opinion":"late yes","vote":"agree"}');
    await settle();
    expect(service.getVote(vote.questionId)?.participants[0]).toMatchObject({
      providerId: 'a', displayName: 'A', status: 'failed', vote: null,
      opinion: null, error: 'provider_unavailable',
    });
    expect(service.getVote(vote.questionId)?.counts).toEqual({
      agree: 2, oppose: 0, abstain: 0, pending: 0, failed: 1, skipped: 0, total: 3,
    });
    expect(calls.map((call) => call.id)).toEqual(['a', 'b', 'c']);
  });

  it('times out after a partial response and continues to the next participant', async () => {
    const { service, calls, open } = setup({ a: { partial: '{"opinion":', rest: stalled() } }, 5);
    const vote = open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(service.getVote(vote.questionId)?.participants[0]).toMatchObject({ status: 'failed', error: 'timeout' });
    expect(calls.map((call) => call.id)).toEqual(['a','b','c']);
  });

  it('shutdown interrupts a stalled provider and waits for runner cleanup', async () => {
    const { service, open } = setup({ a: stalled() });
    const vote = open(); await settle();
    await service.shutdown();
    expect(service.getVote(vote.questionId)?.status).toBe('interrupted');
    expect(service.getVote(vote.questionId)?.counts.pending).toBe(0);
    expect(() => open()).toThrow(/shutting down/);
  });

  it('marks an oversized reply invalid even when its abort wins the race', async () => {
    const { service, open } = setup({ a: 'x'.repeat(65 * 1024) });
    const vote = open(); await settle();
    expect(service.getVote(vote.questionId)?.participants[0]).toMatchObject({
      status: 'failed', error: 'invalid_response',
    });
    expect(service.getVote(vote.questionId)?.counts).toEqual({
      agree: 2, oppose: 0, abstain: 0, pending: 0, failed: 1, skipped: 0, total: 3,
    });
  });

  it('accepts a ballot wrapped in exactly one code fence, or a leading BOM (W9)', async () => {
    const { service, open } = setup({
      a: '```json\n{"opinion":"fenced yes","vote":"agree"}\n```',
      b: '```\n{"opinion":"bare fence","vote":"oppose"}\n```',
      c: '﻿{"opinion":"bom only","vote":"abstain"}',
    });
    const vote = open(); await settle();
    const result = service.getVote(vote.questionId);
    expect(result?.counts).toEqual({ agree: 1, oppose: 1, abstain: 1, pending: 0, failed: 0, skipped: 0, total: 3 });
    expect(result?.participants.map((part) => part.opinion))
      .toEqual(['fenced yes', 'bare fence', 'bom only']);
  });

  it.each([
    ['prose before the block', 'Sure:\n```json\n{"opinion":"x","vote":"agree"}\n```'],
    ['prose after the block', '```json\n{"opinion":"x","vote":"agree"}\n```\nDone.'],
    ['two blocks', '```json\n{"opinion":"x","vote":"agree"}\n```\n```json\n{"opinion":"y","vote":"oppose"}\n```'],
    ['text after the closing fence', '```json\n{"opinion":"x","vote":"agree"}\n``` extra'],
    ['a fence around invalid JSON', '```json\n{"opinion":\n```'],
  ])('still fails a ballot with %s', async (_label, raw) => {
    const { service, open } = setup({ a: raw });
    const vote = open(); await settle();
    expect(service.getVote(vote.questionId)?.participants[0]).toMatchObject({ status: 'failed', error: 'invalid_response' });
  });
});

/**
 * Vote context per participant (spec 2026-10-20 §8, user decisions 4 and 8):
 * real rooms, messages and invites, so the join boundary comes from the DB.
 * `p1`, `p2` are original members; `late` is invited after `PRE_JOIN` rows.
 */
const INSTRUCTIONS_DIR = asAbsolutePath('C:/test-app-data/chat-cli-instructions', 'vote invite test');
function invitedVoteRoom() {
  const rt: ChatRuntime = createChatRuntime({ api: ['p1', 'p2', 'late'] });
  opened.push(rt.db);
  const room = rt.createRoom('Room', ['p1', 'p2']);
  const say = (content: string) => rt.messages.append({ channelId: room.id, meetingId: null,
    authorId: 'user', authorKind: 'user', role: 'user', content });
  const viewers: MessageViewer[] = [];
  const calls: Array<{ providerId: string; messages: ProviderMessage[] }> = [];
  const holds = new Map<string, Promise<void>>();
  const service = new ChatVoteService(new ChatVoteRepository(rt.db), rt.rooms,
    { listByChannel: (channelId, options, viewer) => {
      if (!viewer) throw new Error('Vote context read without a viewer');
      viewers.push(viewer);
      return rt.messages.listByChannel(channelId, options, viewer);
    } },
    rt.readUserName,
    { get: (id: string) => rt.providers.get(id) },
    (provider: BaseProvider) => ({
      async *streamCompletion(messages: ProviderMessage[]) {
        calls.push({ providerId: provider.id, messages });
        await holds.get(provider.id);
        yield '{"opinion":"ok","vote":"agree"}';
      },
      cooldown: vi.fn(async () => undefined),
    }) as never, () => 'C:/test-consensus', INSTRUCTIONS_DIR, undefined, undefined,
    { assertNoGameOwner: () => undefined, assertUserCanSpeak: () => undefined, assertUserCanVote: () => undefined });
  const open = (question: string) => service.openVote({ channelId: room.id, question, participate: false, proposalId: null });
  const holdProvider = (providerId: string) => {
    let release!: () => void;
    holds.set(providerId, new Promise<void>((done) => { release = done; }));
    return { release };
  };
  const completed = (questionId: string) =>
    vi.waitFor(() => expect(service.getVote(questionId)?.status).toBe('completed'));
  const contextOf = (providerId: string) =>
    calls.find((call) => call.providerId === providerId)?.messages.map((m) => m.content) ?? [];
  return { rt, room, say, open, viewers, calls, service, holdProvider, completed, contextOf };
}

describe('chat vote context per participant (spec 2026-10-20 §8)', () => {
  it('reads one member-public context per participant before any vote runs', async () => {
    const { open, viewers, calls, completed } = invitedVoteRoom();
    const vote = open('First');
    expect(viewers).toEqual([{ kind: 'member-public', providerId: 'p1' }, { kind: 'member-public', providerId: 'p2' }]);
    expect(calls).toEqual([]);
    await completed(vote.questionId);
    expect(viewers).toHaveLength(2);
  });

  it('gives an invited participant with no post-join rows its own join notice and the question (spec 2026-10-22 7-3)', async () => {
    const { rt, room, say, open, service, completed, contextOf } = invitedVoteRoom();
    say('PRE_JOIN_MARK_0');
    rt.invite(room, ['late']);
    const vote = open('Earlier question'); await completed(vote.questionId);
    const late = contextOf('late');
    expect(late).toHaveLength(2);
    expect(late[0]).toBe('[Room notice]\n"LATE" joined the room.');
    expect(late[1]).toContain('Vote question: Earlier question');
    expect(service.getVote(vote.questionId)?.participants.find((p) => p.providerId === 'late')?.status).toBe('submitted');
  });

  it('keeps pre-join public rows out of the invited participant only', async () => {
    const { rt, room, say, open, service, completed, contextOf } = invitedVoteRoom();
    say('PRE_JOIN_MARK_0');
    rt.invite(room, ['late']);
    say('POST_JOIN_0');
    const vote = open('Question'); await completed(vote.questionId);
    expect(service.getVote(vote.questionId)?.participants.map((p) => p.providerId)).toEqual(['p1', 'p2', 'late']);
    const late = contextOf('late').join('\n');
    expect(late).toContain('POST_JOIN_0');
    expect(late).not.toContain('PRE_JOIN_MARK_0');
    for (const original of ['p1', 'p2']) {
      const context = contextOf(original).join('\n');
      expect(context).toContain('PRE_JOIN_MARK_0');
      expect(context).toContain('POST_JOIN_0');
    }
  });

  it('does not add an AI invited during a running vote to that vote', async () => {
    const { rt, room, open, service, holdProvider, completed, calls } = invitedVoteRoom();
    const hold = holdProvider('p1');
    const first = open('First');
    await vi.waitFor(() => expect(calls.map((c) => c.providerId)).toEqual(['p1']));
    rt.invite(room, ['late']);
    hold.release(); await completed(first.questionId);
    expect(service.getVote(first.questionId)?.participants.map((p) => p.providerId)).toEqual(['p1', 'p2']);
    expect(calls.some((c) => c.providerId === 'late')).toBe(false);
    const second = open('Second'); await completed(second.questionId);
    expect(service.getVote(second.questionId)?.participants.map((p) => p.providerId)).toEqual(['p1', 'p2', 'late']);
  });
});

describe('restarting an interrupted vote (spec 2026-10-21 §1)', () => {
  function interrupted(responses: Record<string, MockResponse> = {}) {
    const ctx = setup(responses);
    const first = ctx.open();
    // The run is queued in a microtask; interrupting first leaves it without a call.
    new ChatVoteRepository(ctx.db).interruptRunning();
    return { ...ctx, first };
  }

  it('refuses a restart with its own code while the stored nickname is broken, keeping the interrupted vote', async () => {
    const { service, calls, first, userName } = interrupted();
    await settle();
    userName.read = () => { throw new InvalidUserNicknameSettingError(); };
    expect(() => service.restartVote(first.questionId)).toThrow('vote_open_rejected:user_name_invalid');
    expect(service.listVotes('room').map((vote) => [vote.id, vote.status])).toEqual([[first.id, 'interrupted']]);
    expect(calls).toEqual([]);
  });

  it('replaces the interrupted record with a fresh run over the current members', async () => {
    const { service, db, calls, first, count } = interrupted();
    await settle();
    expect(calls).toHaveLength(0);
    db.prepare("DELETE FROM chat_room_members WHERE channel_id = 'room' AND provider_id = 'c'").run();
    const restarted = service.restartVote(first.questionId);
    expect(restarted.id).not.toBe(first.id);
    expect(restarted.questionId).toBe(first.questionId);
    expect(restarted.status).toBe('running');
    expect(restarted.participants.map((part) => [part.providerId, part.status])).toEqual([['a', 'pending'], ['b', 'pending']]);
    await settle();
    expect(calls.map((call) => call.id)).toEqual(['a', 'b']);
    expect(service.getVote(first.questionId)).toMatchObject({ id: restarted.id, status: 'completed' });
    expect(count('chat_votes')).toBe(1);
    expect(count('chat_vote_participants')).toBe(2);
    expect(count('opinion')).toBe(1);
  });

  it('reads the conversation again at restart, so rows after the interruption reach every participant', async () => {
    const history: HistoryRow[] = [{ role: 'user', content: 'before the interruption', authorKind: 'user', authorId: 'user', meta: null }];
    const { service, db, calls, open } = setup({}, 60_000, history);
    const vote = open();
    new ChatVoteRepository(db).interruptRunning();
    await settle();
    history.unshift({ role: 'user', content: 'after the interruption', authorKind: 'user', authorId: 'user', meta: null });
    service.restartVote(vote.questionId);
    await settle();
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(JSON.stringify(call.messages)).toContain('after the interruption');
  });

  it('starts one run for a double request and returns running or completed votes unchanged', async () => {
    const { service, calls, first } = interrupted();
    const restarted = service.restartVote(first.questionId);
    expect(service.restartVote(first.questionId).id).toBe(restarted.id);
    await settle();
    expect(calls).toHaveLength(3);
    const completed = service.getVote(first.questionId);
    expect(completed?.status).toBe('completed');
    expect(service.restartVote(first.questionId)).toEqual(completed);
    await settle();
    expect(calls).toHaveLength(3);
  });

  it('refuses an unknown question and an archived room', () => {
    const fresh = setup();
    expect(() => fresh.service.restartVote('no-such-question')).toThrow(/vote not found/);
    const { service, roomService, first } = interrupted();
    roomService.archive('room');
    expect(() => service.restartVote(first.questionId)).toThrow(/archived/);
    expect(service.getVote(first.questionId)).toMatchObject({ id: first.id, status: 'interrupted' });
  });

  it('keeps the interrupted record when another vote is running in the same room', async () => {
    const { service, first, open } = interrupted({ a: stalled() });
    open({ question: 'Second' });
    expect(() => service.restartVote(first.questionId)).toThrow(/vote_open_rejected:vote_running/);
    expect(service.getVote(first.questionId)).toMatchObject({ id: first.id, status: 'interrupted' });
    expect(service.getVote(first.questionId)?.participants).toHaveLength(3);
    await service.shutdown();
  });

  it('restarts an old opinion card vote with the card body on the line after the question (spec 5-2)', async () => {
    const { db, service, calls } = setup();
    db.prepare(`INSERT INTO opinion(id,meeting_id,channel_id,kind,author_label,title,content,status,round,created_at,updated_at)
      VALUES ('old-card',NULL,'room','self-raised','a_1','Card title','Card body','pending',0,1,1)`).run();
    db.prepare(`INSERT INTO chat_votes (id, opinion_id, channel_id, status, created_at, completed_at)
      VALUES ('old-vote', 'old-card', 'room', 'interrupted', 1, 2)`).run();
    expect(service.getVote('old-card')).toMatchObject({ question: 'Card title', questionDetail: 'Card body', userBallot: null });
    service.restartVote('old-card');
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[0]!.messages.at(-1)!.content).toBe('Vote question: Card title\nCard body\n' +
      'Respond with only JSON {"opinion":"non-empty opinion","vote":"agree|oppose|abstain"}. No other fields or text.\n' +
      userNameHintLine('User'));
    await vi.waitFor(() => expect(service.getVote('old-card')?.status).toBe('completed'));
    expect(service.getVote('old-card')?.userBallot).toBeNull();
  });
});
