import Database from 'better-sqlite3';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readIpcErrorCause } from '../../../shared/ipc-error';
import { SettingsStore } from '../../config/settings-store';
import { ChannelRepository } from '../../channels/channel-repository';
import { ChatRoomRepository } from '../../channels/chat-room-repository';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import { toTransportError } from '../../ipc/ipc-transport-error';
import { InvalidUserNicknameSettingError } from '../model-user-name';
import { UserNameInUseError } from '../user-name-collision';
import { InvalidUserNicknameError, UserNicknameService } from '../user-nickname-service';

let db: Database.Database;
let dir: string;
let store: SettingsStore;
let registered: Array<{ displayName: string }>;
let service: UserNicknameService;

function snapshot(roomId: string, providerId: string, displayName: string, archived = false): void {
  insertChannel(db, roomId, null, 'user');
  db.prepare('INSERT OR IGNORE INTO chat_rooms(channel_id, created_at, archived_at) VALUES (?, 1, ?)')
    .run(roomId, archived ? 2 : null);
  db.prepare(`INSERT INTO chat_room_members(channel_id,provider_id,sort_order,display_name,persona_source,role,
    personality,expertise,legacy_persona,effective_persona) VALUES (?, ?, 0, ?, 'default','','','','','p')`)
    .run(roomId, providerId, displayName);
}

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rolestra-nickname-'));
  store = new SettingsStore(dir);
  registered = [{ displayName: 'Ari' }];
  service = new UserNicknameService({
    config: store, providers: { listAll: () => registered },
    rooms: new ChatRoomRepository(db, new ChannelRepository(db)),
  });
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const readFile = (): Record<string, unknown> =>
  JSON.parse(fs.readFileSync(store.getFilePath(), 'utf-8')) as Record<string, unknown>;

describe('UserNicknameService (spec 2026-10-22 user-nickname §5)', () => {
  it('starts with no nickname and the default model name', () => {
    expect(service.get()).toEqual({ nickname: null, modelName: 'User' });
  });

  it('saves a trimmed nickname to the file and the in-memory settings at once', () => {
    expect(service.set('  Mina ')).toEqual({ nickname: 'Mina', modelName: 'Mina' });
    expect(store.getSettings().userNickname).toBe('Mina');
    expect(readFile().userNickname).toBe('Mina');
    expect(service.get()).toEqual({ nickname: 'Mina', modelName: 'Mina' });
  });

  it('clears with null back to the default name', () => {
    service.set('Mina');
    expect(service.set(null)).toEqual({ nickname: null, modelName: 'User' });
    expect(store.getSettings().userNickname).toBeNull();
    expect(readFile().userNickname).toBeNull();
  });

  it.each([
    ['a registered AI, ignoring case and spaces', () => undefined, ' ari '],
    ['a removed AI kept in a room snapshot', () => snapshot('room-a', 'gone', 'Bora'), 'BORA'],
    ['an AI snapshot of an archived room', () => snapshot('room-b', 'old', 'Chae', true), 'chae'],
  ])('refuses a name equal to %s and writes nothing', (_label, seed, wanted) => {
    insertProvider(db, 'gone');
    insertProvider(db, 'old');
    seed();
    expect(() => service.set(wanted)).toThrow(UserNameInUseError);
    expect(store.getSettings().userNickname).toBeNull();
    expect(fs.existsSync(store.getFilePath())).toBe(false);
  });

  it('refuses clearing while an AI is named "User", since clearing makes the user "User"', () => {
    service.set('Mina');
    registered.push({ displayName: 'user' });
    expect(() => service.set(null)).toThrow(UserNameInUseError);
    expect(store.getSettings().userNickname).toBe('Mina');
  });

  it('writes nothing when the stored value is saved again', () => {
    service.set('Mina');
    // A marker only a rewrite of the file would drop.
    fs.writeFileSync(store.getFilePath(), JSON.stringify({ ...readFile(), marker: 'untouched' }));
    // Even a now-colliding AI does not matter: nothing changes, so nothing is checked or written.
    registered.push({ displayName: 'Mina' });
    expect(service.set(' Mina ')).toEqual({ nickname: 'Mina', modelName: 'Mina' });
    expect(readFile().marker).toBe('untouched');
  });

  it('refuses a value that breaks the nickname rule with its own cause', () => {
    expect(() => service.set('Mi\nna')).toThrow(InvalidUserNicknameError);
    expect(() => service.set('a'.repeat(33))).toThrow(InvalidUserNicknameError);
  });

  it('reports a broken stored value on get, and still lets a valid save fix it', () => {
    fs.writeFileSync(store.getFilePath(), JSON.stringify({ userNickname: 42 }));
    const fresh = new UserNicknameService({
      config: new SettingsStore(dir), providers: { listAll: () => registered },
      rooms: new ChatRoomRepository(db, new ChannelRepository(db)),
    });
    expect(() => fresh.get()).toThrow(InvalidUserNicknameSettingError);
    expect(fresh.set('Mina')).toEqual({ nickname: 'Mina', modelName: 'Mina' });
    expect(fresh.get()).toEqual({ nickname: 'Mina', modelName: 'Mina' });
  });

  it('never touches CLI sessions: the notice waits for each session\'s next turn (spec 6-2)', () => {
    insertProvider(db, 'cli-ai');
    snapshot('room-c', 'cli-ai', 'Dami');
    db.prepare(`INSERT INTO cli_chat_sessions (channel_id, provider_id, session_id, context_fingerprint,
      last_message_id, updated_at) VALUES ('room-c', 'cli-ai', 's1', 'fp', NULL, 1)`).run();
    const before = db.prepare('SELECT * FROM cli_chat_sessions').all();
    service.set('Mina');
    expect(db.prepare('SELECT * FROM cli_chat_sessions').all()).toEqual(before);
  });

  it('sends the collision cause across IPC so the renderer can name it (spec 10-2)', () => {
    let thrown: unknown;
    try { service.set('Ari'); } catch (error) { thrown = error; }
    const transported = new Error(`Error invoking remote method 'user:set-nickname': ${toTransportError(thrown).message}`);
    expect(readIpcErrorCause(transported)).toBe('user-name-in-use');
    let invalid: unknown;
    try { service.set('Mi\nna'); } catch (error) { invalid = error; }
    expect(readIpcErrorCause(toTransportError(invalid))).toBe('invalid-user-nickname');
  });
});
