import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { migrations } from '../migrations';
import { runMigrations } from '../migrator';
import { insertChannel, insertProvider } from './_helpers';

const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });

const MIGRATION_ID = '044-cli-session-user-name';

function open(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  opened.push(db);
  return db;
}

describe('044 cli session user name (spec 2026-10-22 user-nickname 6-2)', () => {
  it('applies to an empty database and gives new rows the default "User"', () => {
    const db = open();
    runMigrations(db, migrations.filter((item) => item.id <= MIGRATION_ID));
    insertProvider(db, 'p1');
    insertChannel(db, 'room', null, 'user');
    db.prepare(`INSERT INTO cli_chat_sessions (channel_id, provider_id, session_id, context_fingerprint,
      last_message_id, updated_at) VALUES ('room', 'p1', 's', 'fp', NULL, 1)`).run();
    expect(db.prepare('SELECT user_name_delivered AS name FROM cli_chat_sessions').get()).toEqual({ name: 'User' });
  });

  it('marks every existing session as having received "User", and a second run is skipped', () => {
    const db = open();
    runMigrations(db, migrations.filter((item) => item.id < MIGRATION_ID));
    insertProvider(db, 'p1');
    insertProvider(db, 'p2');
    insertChannel(db, 'room', null, 'user');
    for (const provider of ['p1', 'p2']) {
      db.prepare(`INSERT INTO cli_chat_sessions (channel_id, provider_id, session_id, context_fingerprint,
        last_message_id, updated_at) VALUES ('room', ?, 's', 'fp', NULL, 1)`).run(provider);
    }

    runMigrations(db, migrations.filter((item) => item.id <= MIGRATION_ID));
    expect(db.prepare('SELECT provider_id, user_name_delivered FROM cli_chat_sessions ORDER BY provider_id').all())
      .toEqual([
        { provider_id: 'p1', user_name_delivered: 'User' },
        { provider_id: 'p2', user_name_delivered: 'User' },
      ]);
    expect(() => runMigrations(db, migrations)).not.toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM migrations WHERE id = ?').get(MIGRATION_ID)).toEqual({ n: 1 });
  });
});
