import { afterEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { ChatVoteRepository, VOTE_QUESTION_AUTHOR_LABEL } from '../chat-vote-repository';
import { chatVotePhase, CHAT_VOTE_QUESTION_MAX_CHARS } from '../../../shared/chat-vote-types';
import { insertChannel } from '../../database/__tests__/_helpers';
import { setupVoteRoom, settle, stalled, held, type MockResponse } from './chat-vote-fixtures';

const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) if (db.open) db.close(); });

function setup(responses: Record<string, MockResponse> = {}) {
  const ctx = setupVoteRoom(responses);
  opened.push(ctx.db);
  const proposal = (id: string, question: string, channelId = 'room') => {
    ctx.db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at)
      VALUES (?, ?, 'a', 'member', 'assistant', ?, 1)`).run(`msg-${id}`, channelId, `[##${question}]`);
    ctx.repo.proposals.insertOpen([{ id, channelId, messageId: `msg-${id}`, proposerProviderId: 'a',
      proposerName: 'A', question, createdAt: 1 }]);
  };
  const proposalStatus = (id: string) => (ctx.db.prepare('SELECT status FROM chat_vote_proposals WHERE id = ?')
    .get(id) as { status: string } | undefined)?.status;
  return { ...ctx, proposal, proposalStatus };
}

describe('opening a vote (spec 2026-10-21 unified-vote 5-1)', () => {
  it('stores the question row, vote, AI seats and the user seat together', () => {
    const { db, open, count } = setup({ a: stalled() });
    const vote = open({ question: '  Adopt plan B?  ', participate: true });
    expect(db.prepare(`SELECT meeting_id, kind, author_provider_id, author_label, title, content, status, round
      FROM opinion WHERE id = ?`).get(vote.questionId)).toEqual({ meeting_id: null, kind: 'user-raised',
      author_provider_id: null, author_label: VOTE_QUESTION_AUTHOR_LABEL, title: 'Adopt plan B?', content: null,
      status: 'pending', round: 0 });
    expect(vote).toMatchObject({ channelId: 'room', question: 'Adopt plan B?', questionDetail: null, status: 'running',
      userBallot: { status: 'pending', vote: null, reason: null } });
    expect(vote.participants.map((part) => part.providerId)).toEqual(['a', 'b', 'c']);
    expect(vote.counts).toEqual({ agree: 0, oppose: 0, abstain: 0, pending: 4, failed: 0, skipped: 0, total: 4 });
    expect(count('chat_vote_user_ballots')).toBe(1);
  });

  it('stores no user seat when the user only watches', () => {
    const { open, count } = setup({ a: stalled() });
    expect(open().userBallot).toBeNull();
    expect(count('chat_vote_user_ballots')).toBe(0);
  });

  it.each([
    ['blank', '   \n '],
    ['too long', 'x'.repeat(CHAT_VOTE_QUESTION_MAX_CHARS + 1)],
  ])('refuses a %s question without writing anything', (_label, question) => {
    const { open, count, calls } = setup();
    expect(() => open({ question })).toThrow(/Vote question must have/);
    expect(count('opinion')).toBe(0);
    expect(count('chat_votes')).toBe(0);
    expect(calls).toEqual([]);
  });

  it('keeps the longest question whole once trimmed', () => {
    const { open } = setup({ a: stalled() });
    const question = 'q'.repeat(CHAT_VOTE_QUESTION_MAX_CHARS);
    expect(open({ question: `  ${question}  ` }).question).toBe(question);
  });

  it('refuses a room without AIs with no_participants', () => {
    const { db, open, count } = setup();
    db.prepare("DELETE FROM chat_room_members WHERE channel_id = 'room'").run();
    expect(() => open()).toThrow(/vote_open_rejected:no_participants/);
    expect(count('opinion')).toBe(0);
  });

  it.each([false, true])('refuses a second vote while one runs (waiting for the user: %s), leaving no row behind',
    async (awaitingUser) => {
      const { service, open, proposal, proposalStatus, count } = setup(awaitingUser ? {} : { a: stalled() });
      const first = open({ participate: true });
      await settle();
      expect(chatVotePhase(service.getVote(first.questionId)!)).toBe(awaitingUser ? 'awaiting_user' : 'ai_running');
      proposal('p1', 'Next question?');
      expect(() => open({ question: 'Next question?', proposalId: 'p1' })).toThrow(/vote_open_rejected:vote_running/);
      expect(count('opinion')).toBe(1);
      expect(count('chat_votes')).toBe(1);
      expect(proposalStatus('p1')).toBe('open');
      await service.shutdown();
    });

  it('marks the proposal it opens as opened, in the same transaction', () => {
    const { open, proposal, proposalStatus, service } = setup({ a: stalled() });
    proposal('p1', 'Should we?');
    open({ question: 'Should we, really?', proposalId: 'p1' });
    expect(proposalStatus('p1')).toBe('opened');
    expect(service.listProposals('room')).toEqual([]);
  });

  it.each(['dismissed', 'opened', 'other-room', 'missing'])('refuses a %s proposal with proposal_closed and rolls back',
    (state) => {
      const { db, open, proposal, count } = setup();
      insertChannel(db, 'other', null, 'user');
      db.prepare("INSERT INTO chat_rooms(channel_id, created_at) VALUES ('other', 1)").run();
      if (state === 'other-room') proposal('p1', 'Q', 'other');
      else if (state !== 'missing') {
        proposal('p1', 'Q');
        db.prepare('UPDATE chat_vote_proposals SET status = ?, resolved_at = 2').run(state);
      }
      expect(() => open({ proposalId: 'p1' })).toThrow(/vote_open_rejected:proposal_closed/);
      expect(count('opinion')).toBe(0);
      expect(count('chat_votes')).toBe(0);
    });

  it('refuses an archived or read-only room', () => {
    const { db, open, roomService } = setup();
    db.prepare("UPDATE channels SET read_only = 1 WHERE id = 'room'").run();
    expect(() => open()).toThrow('Chat room archived: room');
    db.prepare("UPDATE channels SET read_only = 0 WHERE id = 'room'").run();
    roomService.archive('room');
    expect(() => open()).toThrow('Chat room archived: room');
  });

  it('lists the room votes newest first', async () => {
    const { service, open } = setup();
    const first = open({ question: 'First' });
    await settle();
    const second = open({ question: 'Second' });
    await settle();
    expect(service.listVotes('room').map((vote) => vote.questionId)).toEqual([second.questionId, first.questionId]);
  });
});

describe('the user ballot and completion (spec 5-3 to 5-5)', () => {
  it('waits for the user after the AIs, then completes on a submitted ballot', async () => {
    const { service, open } = setup({ a: '{"opinion":"y","vote":"agree"}', b: '{"opinion":"n","vote":"oppose"}' });
    const vote = open({ participate: true });
    await settle();
    const waiting = service.getVote(vote.questionId)!;
    expect(waiting.status).toBe('running');
    expect(chatVotePhase(waiting)).toBe('awaiting_user');
    const done = service.submitUserBallot({ questionId: vote.questionId, vote: 'oppose', reason: '  my reason  ' });
    expect(done.status).toBe('completed');
    expect(chatVotePhase(done)).toBe('completed');
    expect(done.userBallot).toEqual({ status: 'submitted', vote: 'oppose', reason: 'my reason' });
    expect(done.counts).toEqual({ agree: 2, oppose: 2, abstain: 0, pending: 0, failed: 0, skipped: 0, total: 4 });
  });

  it('completes on a skipped ballot and counts it as skipped', async () => {
    const { service, open } = setup();
    const vote = open({ participate: true });
    await settle();
    const done = service.skipUserBallot({ questionId: vote.questionId });
    expect(done).toMatchObject({ status: 'completed', userBallot: { status: 'skipped', vote: null, reason: null } });
    expect(done.counts).toEqual({ agree: 3, oppose: 0, abstain: 0, pending: 0, failed: 0, skipped: 1, total: 4 });
  });

  it('completes a watched vote as soon as the AIs finish', async () => {
    const { service, open } = setup();
    const vote = open();
    await settle();
    expect(service.getVote(vote.questionId)?.status).toBe('completed');
  });

  it('takes the user ballot while AIs still run and completes when they finish', async () => {
    const response = held();
    const { service, open } = setup({ a: response.promise });
    const vote = open({ participate: true });
    await settle();
    const early = service.submitUserBallot({ questionId: vote.questionId, vote: 'abstain', reason: null });
    expect(early.status).toBe('running');
    expect(chatVotePhase(early)).toBe('ai_running');
    expect(early.userBallot).toEqual({ status: 'submitted', vote: 'abstain', reason: null });
    response.resolve('{"opinion":"y","vote":"agree"}');
    await vi.waitFor(() => expect(service.getVote(vote.questionId)?.status).toBe('completed'));
  });

  it('refuses a watched vote, a second answer, and a finished or interrupted vote', async () => {
    const { db, service, open } = setup();
    const watched = open();
    await settle();
    expect(() => service.submitUserBallot({ questionId: watched.questionId, vote: 'agree', reason: null }))
      .toThrow(/vote_ballot_rejected:vote_not_running/);
    db.prepare("UPDATE chat_votes SET status = 'running', completed_at = NULL").run();
    expect(() => service.skipUserBallot({ questionId: watched.questionId }))
      .toThrow(/vote_ballot_rejected:not_participating/);
    db.prepare("UPDATE chat_votes SET status = 'completed', completed_at = 1").run();

    const joined = open({ participate: true, question: 'Second' });
    await settle();
    service.submitUserBallot({ questionId: joined.questionId, vote: 'agree', reason: null });
    db.prepare("UPDATE chat_votes SET status = 'running', completed_at = NULL WHERE opinion_id = ?").run(joined.questionId);
    expect(() => service.skipUserBallot({ questionId: joined.questionId }))
      .toThrow(/vote_ballot_rejected:already_answered/);
    db.prepare("UPDATE chat_votes SET status = 'interrupted', completed_at = 1 WHERE opinion_id = ?").run(joined.questionId);
    expect(() => service.submitUserBallot({ questionId: joined.questionId, vote: 'agree', reason: null }))
      .toThrow(/vote_ballot_rejected:vote_not_running/);
    expect(() => service.skipUserBallot({ questionId: 'unknown' })).toThrow('Chat vote not found: unknown');
  });

  it('refuses a ballot after the room is archived, and a late write past the service', async () => {
    const { db, repo, service, open, roomService } = setup({ a: stalled() });
    const vote = open({ participate: true });
    await settle();
    // Read-only without the archive close path: the vote still runs, the room refuses.
    db.prepare("UPDATE channels SET read_only = 1 WHERE id = 'room'").run();
    expect(() => service.submitUserBallot({ questionId: vote.questionId, vote: 'agree', reason: null }))
      .toThrow('Chat room archived: room');
    // The storage gate refuses on its own as well.
    expect(repo.settleUserBallot(vote.id, { status: 'skipped' })).toBe(false);
    db.prepare("UPDATE channels SET read_only = 0 WHERE id = 'room'").run();
    roomService.archive('room');
    // Spec 2026-12-10 §1-5: room_archived is checked before vote_not_running.
    expect(() => service.submitUserBallot({ questionId: vote.questionId, vote: 'agree', reason: null }))
      .toThrow('Chat room archived: room');
    expect(service.getVote(vote.questionId)?.userBallot).toEqual({ status: 'pending', vote: null, reason: null });
  });

  it('refuses a blank or too long reason and keeps null', async () => {
    const { service, open } = setup();
    const vote = open({ participate: true });
    await settle();
    expect(() => service.submitUserBallot({ questionId: vote.questionId, vote: 'agree', reason: '   ' }))
      .toThrow(/reason must be null or have/);
    expect(() => service.submitUserBallot({ questionId: vote.questionId, vote: 'agree', reason: 'x'.repeat(2001) }))
      .toThrow(/reason must be null or have/);
    expect(service.getVote(vote.questionId)?.userBallot?.status).toBe('pending');
    expect(service.submitUserBallot({ questionId: vote.questionId, vote: 'agree', reason: null }).userBallot)
      .toEqual({ status: 'submitted', vote: 'agree', reason: null });
  });
});

describe('stopping and restarting with a user seat (spec 5-5)', () => {
  it('interrupts at start-up only votes with a waiting AI and keeps a user-only wait running', async () => {
    const { db, service, open } = setup();
    const waiting = open({ participate: true });
    await settle();
    db.prepare(`INSERT INTO opinion(id,meeting_id,channel_id,kind,author_label,title,status,round,created_at,updated_at)
      VALUES ('q2',NULL,'room','user-raised','vote-question','Q2','pending',0,1,1)`).run();
    // A second room so both kinds of running vote can exist at once.
    insertChannel(db, 'room2', null, 'user');
    db.prepare("INSERT INTO chat_rooms(channel_id, created_at) VALUES ('room2', 1)").run();
    db.prepare("UPDATE opinion SET channel_id = 'room2' WHERE id = 'q2'").run();
    db.prepare(`INSERT INTO chat_votes (id, opinion_id, channel_id, status, created_at) VALUES ('v2', 'q2', 'room2', 'running', 1)`).run();
    db.prepare(`INSERT INTO chat_vote_participants (vote_id, provider_id, display_name, persona, sort_order, status)
      VALUES ('v2', 'a', 'A', '', 0, 'pending')`).run();
    db.prepare("INSERT INTO chat_vote_user_ballots (vote_id, status) VALUES ('v2', 'pending')").run();
    new ChatVoteRepository(db).interruptRunning();
    expect(service.getVote(waiting.questionId)?.status).toBe('running');
    expect(service.getVote('q2')).toMatchObject({ status: 'interrupted', userBallot: { status: 'pending' } });
    expect(service.getVote('q2')?.participants[0]).toMatchObject({ status: 'failed', error: 'interrupted' });
    expect(service.submitUserBallot({ questionId: waiting.questionId, vote: 'oppose', reason: null }).status)
      .toBe('completed');
  });

  it('completes at start-up a running vote whose ballots are all in', async () => {
    const { db, service, open } = setup();
    const vote = open({ participate: true });
    await settle();
    db.prepare("UPDATE chat_vote_user_ballots SET status = 'skipped', settled_at = 5").run();
    new ChatVoteRepository(db).interruptRunning();
    expect(service.getVote(vote.questionId)?.status).toBe('completed');
  });

  it('interrupts both kinds when the room closes, keeping the user ballot row', async () => {
    const { service, open, roomService } = setup();
    const vote = open({ participate: true });
    await settle();
    roomService.archive('room');
    expect(service.getVote(vote.questionId)).toMatchObject({ status: 'interrupted', userBallot: { status: 'pending' } });
  });

  it.each([
    ['submitted', { status: 'submitted', vote: 'oppose', reason: 'kept reason' }],
    ['skipped', { status: 'skipped', vote: null, reason: null }],
    ['pending', { status: 'pending', vote: null, reason: null }],
  ] as const)('carries a %s user ballot to the restarted vote', async (_label, ballot) => {
    const { db, service, open, calls } = setup();
    const first = open({ participate: true });
    if (ballot.status !== 'pending') {
      db.prepare('UPDATE chat_vote_user_ballots SET status = ?, vote = ?, reason = ?, settled_at = 5')
        .run(ballot.status, ballot.vote, ballot.reason);
    }
    new ChatVoteRepository(db).interruptRunning();
    await settle();
    expect(calls).toHaveLength(0);
    const restarted = service.restartVote(first.questionId);
    expect(restarted.id).not.toBe(first.id);
    expect(restarted.questionId).toBe(first.questionId);
    expect(restarted.userBallot).toEqual(ballot);
    expect(restarted.participants.every((part) => part.status === 'pending')).toBe(true);
    await settle();
    expect(calls).toHaveLength(3);
    expect(service.getVote(first.questionId)?.status).toBe(ballot.status === 'pending' ? 'running' : 'completed');
    expect(service.getVote(first.questionId)?.userBallot).toEqual(ballot);
  });
});

describe('vote proposals in the service (spec 6-3)', () => {
  it('lists open proposals newest first and dismisses one', () => {
    const { service, proposal, proposalStatus } = setup();
    proposal('p1', 'First?');
    proposal('p2', 'Second?');
    expect(service.listProposals('room').map((item) => item.id)).toEqual(['p2', 'p1']);
    expect(service.listProposals('room')[0]).toEqual({ id: 'p2', channelId: 'room', proposerName: 'A',
      question: 'Second?', createdAt: 1 });
    expect(service.dismissProposal('p1')).toEqual({ proposalId: 'p1' });
    expect(proposalStatus('p1')).toBe('dismissed');
    expect(() => service.dismissProposal('p1')).toThrow('Vote proposal is not open: p1');
    expect(() => service.dismissProposal('unknown')).toThrow('Vote proposal not found: unknown');
    expect(service.listProposals('room').map((item) => item.id)).toEqual(['p2']);
  });

  it('refuses dismissing in an archived room', () => {
    const { service, proposal, roomService } = setup();
    proposal('p1', 'First?');
    roomService.archive('room');
    expect(() => service.dismissProposal('p1')).toThrow('Chat room archived: room');
  });
});
