import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../migrator';
import { migrations } from '../migrations';
import { indexExists, tableExists } from './_helpers';

const MIGRATION_ID = '043-unified-vote';

/** Tables that existed before 043 and must keep every row. */
const OLD_TABLES = [
  'channels', 'messages', 'opinion', 'opinion_vote', 'chat_votes', 'chat_vote_participants',
  'chat_vote_result_deliveries', 'chat_rooms', 'chat_room_members',
] as const;

const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });

function openAt(lastAppliedId: string): Database.Database {
  const db = new Database(':memory:');
  opened.push(db);
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations.filter((item) => item.id <= lastAppliedId));
  return db;
}

function count(db: Database.Database, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

/** A 042 room with an old card, a light ballot, a card vote and its sent result. */
function seed042(db: Database.Database): void {
  db.prepare(`INSERT INTO providers (id, display_name, kind, config_json, created_at, updated_at)
    VALUES ('p1', 'P1', 'api', '{}', 1, 1)`).run();
  db.prepare(`INSERT INTO channels (id, project_id, name, kind, created_at) VALUES ('room', NULL, 'Room', 'user', 1)`).run();
  db.prepare("INSERT INTO chat_rooms (channel_id, created_at) VALUES ('room', 1)").run();
  db.prepare(`INSERT INTO chat_room_members (channel_id, provider_id, sort_order, display_name, persona_source,
      role, personality, expertise, legacy_persona, effective_persona)
    VALUES ('room', 'p1', 0, 'P1', 'default', '', '', '', '', '')`).run();
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at)
    VALUES ('m1', 'room', 'p1', 'member', 'assistant', 'hello [##old card]', 1)`).run();
  for (const id of ['card-voted', 'card-plain']) {
    db.prepare(`INSERT INTO opinion (id, channel_id, kind, author_label, title, content, status, created_at, updated_at)
      VALUES (?, 'room', 'self-raised', 'p1_1', 'Card', 'Card body', 'pending', 1, 1)`).run(id);
  }
  db.prepare(`INSERT INTO opinion_vote (id, target_id, voter_provider_id, vote, round_kind, created_at)
    VALUES ('light', 'card-plain', NULL, 'agree', 'light', 1)`).run();
  db.prepare(`INSERT INTO chat_votes (id, opinion_id, channel_id, status, created_at, completed_at)
    VALUES ('v1', 'card-voted', 'room', 'completed', 1, 2)`).run();
  db.prepare(`INSERT INTO chat_vote_participants (vote_id, provider_id, display_name, persona, sort_order, status,
      opinion, vote) VALUES ('v1', 'p1', 'P1', '', 0, 'submitted', 'yes', 'agree')`).run();
  db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, meta_json, created_at)
    VALUES ('result', 'room', 'user', 'user', 'user', 'vote_result', ?, 3)`)
    .run(JSON.stringify({ chatVoteResult: { voteId: 'v1', title: 'Card',
      counts: { agree: 1, oppose: 0, abstain: 0, failed: 0 } } }));
}

function migrated(): Database.Database {
  const db = openAt('042-default-room-and-invites');
  seed042(db);
  runMigrations(db, migrations.filter((item) => item.id <= MIGRATION_ID));
  return db;
}

const ballot = (db: Database.Database, values: {
  status: string; vote?: string | null; reason?: string | null; settledAt?: number | null; voteId?: string;
}) => db.prepare(`INSERT INTO chat_vote_user_ballots (vote_id, status, vote, reason, settled_at)
  VALUES (?, ?, ?, ?, ?)`).run(values.voteId ?? 'v1', values.status, values.vote ?? null,
  values.reason ?? null, values.settledAt ?? null);

const proposal = (db: Database.Database, id: string, question: string, status = 'open', messageId = 'm1') =>
  db.prepare(`INSERT INTO chat_vote_proposals (id, channel_id, message_id, proposer_provider_id, proposer_name,
      question, status, created_at, resolved_at) VALUES (?, 'room', ?, 'p1', 'P1', ?, ?, 1, ?)`)
    .run(id, messageId, question, status, status === 'open' ? null : 2);

describe('043 unified vote', () => {
  it('adds both tables and indexes to a 042 DB and keeps every old row', () => {
    const db = openAt('042-default-room-and-invites');
    seed042(db);
    const before = Object.fromEntries(OLD_TABLES.map((table) => [table, count(db, table)]));
    runMigrations(db, migrations.filter((item) => item.id <= MIGRATION_ID));
    expect(Object.fromEntries(OLD_TABLES.map((table) => [table, count(db, table)]))).toEqual(before);
    expect(before.opinion_vote).toBe(1);
    expect(before.chat_vote_result_deliveries).toBe(1);
    expect(tableExists(db, 'chat_vote_user_ballots')).toBe(true);
    expect(tableExists(db, 'chat_vote_proposals')).toBe(true);
    expect(indexExists(db, 'chat_vote_proposals_one_open_text')).toBe(true);
    expect(indexExists(db, 'chat_vote_proposals_by_channel')).toBe(true);
    expect(count(db, 'chat_vote_user_ballots')).toBe(0);
    expect(count(db, 'chat_vote_proposals')).toBe(0);
  });

  it('is skipped on a second run and its SQL is safe to run again', () => {
    const db = migrated();
    const applied = () => (db.prepare('SELECT COUNT(*) AS n FROM migrations WHERE id = ?')
      .get(MIGRATION_ID) as { n: number }).n;
    expect(applied()).toBe(1);
    runMigrations(db, migrations);
    expect(applied()).toBe(1);
    const own = migrations.find((item) => item.id === MIGRATION_ID);
    expect(() => db.exec(own!.sql)).not.toThrow();
  });

  it('accepts the three well-formed user ballot shapes', () => {
    const db = migrated();
    db.prepare(`INSERT INTO chat_votes (id, opinion_id, channel_id, status, created_at)
      VALUES ('v2', 'card-plain', 'room', 'interrupted', 1)`).run();
    expect(() => ballot(db, { status: 'submitted', vote: 'oppose', reason: 'why', settledAt: 5 })).not.toThrow();
    expect(() => ballot(db, { voteId: 'v2', status: 'pending' })).not.toThrow();
    db.prepare('DELETE FROM chat_vote_user_ballots').run();
    expect(() => ballot(db, { status: 'skipped', settledAt: 5 })).not.toThrow();
    db.prepare('DELETE FROM chat_vote_user_ballots').run();
    expect(() => ballot(db, { status: 'submitted', vote: 'abstain', settledAt: 5 })).not.toThrow();
  });

  it.each([
    ['submitted without a choice', { status: 'submitted', settledAt: 5 }],
    ['a choice while pending', { status: 'pending', vote: 'agree' }],
    ['skipped with a reason', { status: 'skipped', reason: 'why', settledAt: 5 }],
    ['pending with a reason', { status: 'pending', reason: 'why' }],
    ['pending with a settle time', { status: 'pending', settledAt: 5 }],
    ['submitted without a settle time', { status: 'submitted', vote: 'agree' }],
    ['an unknown status', { status: 'maybe', settledAt: 5 }],
    ['an unknown choice', { status: 'submitted', vote: 'yes', settledAt: 5 }],
  ])('rejects a user ballot with %s', (_label, values) => {
    const db = migrated();
    expect(() => ballot(db, values)).toThrow(/CHECK constraint failed/);
  });

  it('deletes the user ballot with its vote', () => {
    const db = migrated();
    ballot(db, { status: 'submitted', vote: 'agree', settledAt: 5 });
    db.prepare("DELETE FROM chat_votes WHERE id = 'v1'").run();
    expect(count(db, 'chat_vote_user_ballots')).toBe(0);
  });

  it('rejects an empty proposal and a second open proposal with the same text in one room', () => {
    const db = migrated();
    expect(() => proposal(db, 'blank', '   ')).toThrow(/CHECK constraint failed/);
    expect(() => proposal(db, 'resolved-open', 'Q', 'open', 'm1')).not.toThrow();
    expect(() => proposal(db, 'twin', 'Q')).toThrow(/UNIQUE constraint failed/);
    db.prepare("UPDATE chat_vote_proposals SET status = 'dismissed', resolved_at = 2 WHERE id = 'resolved-open'").run();
    expect(() => proposal(db, 'twin', 'Q')).not.toThrow();
    expect(() => proposal(db, 'opened', 'Q', 'opened')).not.toThrow();
  });

  it('rejects a resolved state that disagrees with the resolve time', () => {
    const db = migrated();
    expect(() => db.prepare(`INSERT INTO chat_vote_proposals (id, channel_id, message_id, proposer_provider_id,
      proposer_name, question, status, created_at, resolved_at) VALUES ('x', 'room', 'm1', 'p1', 'P1', 'Q', 'open', 1, 2)`)
      .run()).toThrow(/CHECK constraint failed/);
    expect(() => db.prepare(`INSERT INTO chat_vote_proposals (id, channel_id, message_id, proposer_provider_id,
      proposer_name, question, status, created_at, resolved_at) VALUES ('y', 'room', 'm1', 'p1', 'P1', 'Q', 'dismissed', 1, NULL)`)
      .run()).toThrow(/CHECK constraint failed/);
  });

  it('deletes proposals with their message, and with their room', () => {
    const db = migrated();
    db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at)
      VALUES ('m2', 'room', 'p1', 'member', 'assistant', '[##second]', 4)`).run();
    proposal(db, 'from-m1', 'first', 'open', 'm1');
    proposal(db, 'from-m2', 'second', 'open', 'm2');
    db.prepare("DELETE FROM messages WHERE id = 'm1'").run();
    expect(db.prepare('SELECT id FROM chat_vote_proposals').all()).toEqual([{ id: 'from-m2' }]);
    ballot(db, { status: 'pending' });
    db.prepare("DELETE FROM channels WHERE id = 'room'").run();
    expect(count(db, 'chat_vote_proposals')).toBe(0);
    expect(count(db, 'chat_vote_user_ballots')).toBe(0);
  });
});
