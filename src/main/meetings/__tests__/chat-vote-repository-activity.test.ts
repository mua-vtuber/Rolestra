import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { ChatVoteRepository } from '../chat-vote-repository';

const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });

function openRepo() {
  const db = new Database(':memory:');
  opened.push(db);
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations);
  db.prepare(`INSERT INTO providers (id, display_name, kind, config_json, created_at, updated_at)
    VALUES ('p1', 'P1', 'api', '{}', 1, 1)`).run();
  db.prepare(`INSERT INTO channels (id, project_id, name, kind, created_at)
    VALUES ('room-1', NULL, 'Room', 'user', 1)`).run();
  db.prepare(`INSERT INTO chat_rooms (channel_id, created_at) VALUES ('room-1', 1)`).run();
  return { db, repo: new ChatVoteRepository(db) };
}

describe('ChatVoteRepository activity queries', () => {
  it('hasRunningVote is true for a running AI vote and for a running vote waiting for the user', () => {
    const { repo } = openRepo();
    expect(repo.hasRunningVote('room-1')).toBe(false);

    repo.open({
      voteId: 'v1', questionId: 'q1', channelId: 'room-1', question: 'Go?',
      participants: [{ providerId: 'p1', displayName: 'P1', persona: 'p' }],
      participate: true, proposalId: null, openedSeat: 'player',
    });
    expect(repo.hasRunningVote('room-1')).toBe(true);

    // AI finishes, user still pending -> vote stays running.
    repo.settleParticipant('v1', 'p1', {
      status: 'submitted', opinion: 'yes', vote: 'agree', error: null, errorCause: null, errorDetail: null,
    });
    expect(repo.hasRunningVote('room-1')).toBe(true);

    // User submits -> vote completes.
    repo.settleUserBallot('v1', { status: 'submitted', vote: 'agree', reason: null });
    expect(repo.hasRunningVote('room-1')).toBe(false);
  });

  it('hasPendingUserBallot is true for running and interrupted votes with a pending user ballot and false after settled', () => {
    const { repo } = openRepo();
    expect(repo.hasPendingUserBallot('room-1')).toBe(false);

    repo.open({
      voteId: 'v1', questionId: 'q1', channelId: 'room-1', question: 'Q1?',
      participants: [{ providerId: 'p1', displayName: 'P1', persona: 'p' }],
      participate: true, proposalId: null, openedSeat: 'player',
    });
    expect(repo.hasPendingUserBallot('room-1')).toBe(true);

    // Interrupt while AI pending -> vote is interrupted, user ballot still pending!
    repo.interruptRunning();
    expect(repo.hasRunningVote('room-1')).toBe(false);
    expect(repo.hasPendingUserBallot('room-1')).toBe(true);

    // Replace interrupted vote and settle user ballot via skip -> false.
    repo.replaceInterrupted('v1', 'v2', 'q1', 'room-1', [{ providerId: 'p1', displayName: 'P1', persona: 'p' }]);
    expect(repo.hasPendingUserBallot('room-1')).toBe(true);
    repo.settleUserBallot('v2', { status: 'skipped' });
    expect(repo.hasPendingUserBallot('room-1')).toBe(false);

    // Non-participating running vote has no pending user ballot.
    repo.settleParticipant('v2', 'p1', {
      status: 'submitted', opinion: 'ok', vote: 'agree', error: null, errorCause: null, errorDetail: null,
    });
    repo.complete('v2');
    repo.open({
      voteId: 'v3', questionId: 'q3', channelId: 'room-1', question: 'Q3?',
      participants: [{ providerId: 'p1', displayName: 'P1', persona: 'p' }],
      participate: false, proposalId: null, openedSeat: 'player',
    });
    expect(repo.hasPendingUserBallot('room-1')).toBe(false);
  });
});
