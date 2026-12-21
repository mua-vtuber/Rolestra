import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemberProfile } from '../../../shared/member-profile-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { ChannelRepository } from '../channel-repository';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { RoomSeatRepository } from '../room-seat-repository';
import { RoomSeatService } from '../room-seat-service';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';
import { setChatRoomServiceAccessor } from '../../ipc/handlers/room-handler';
import { setChannelMemberServiceAccessor, handleChannelListMembers } from '../../ipc/handlers/channel-handler';
import { v3ChannelSchemas } from '../../../shared/ipc-schemas';
import { roomMember } from './room-join-fixtures';

describe('ChatRoomService', () => {
  let db: Database.Database;
  let rooms: ChatRoomService;
  let messages: MessageService;
  let profile: MemberProfile;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    profile = {
      providerId: 'agent', characterSheet: 'Role: Writer\nPersonality: Calm\nExpertise: Stories',
      avatarKind: 'default', avatarData: null, statusOverride: null, updatedAt: 1,
    };
    const channelRepo = new ChannelRepository(db);
    rooms = new ChatRoomService(
      new ChatRoomRepository(db, channelRepo), channelRepo,
      { get: (id) => id === 'agent' ? { displayName: 'Agent' } : undefined },
      { getProfile: () => profile },
      new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 1 }),
    );
    messages = new MessageService(new MessageRepository(db), rooms);
  });

  afterEach(() => db.close());

  it('creates multiple projectless rooms with independent frozen personas', () => {
    const first = rooms.create({
      name: 'First',
      participants: [{ providerId: 'agent', personaSource: 'default' }],
      userSeat: 'player', progressionMode: 'manual', autoRoundLimit: null,
    });
    const second = rooms.create({
      name: 'Second',
      participants: [{ providerId: 'agent', personaSource: 'custom', customPersona: 'A private role' }],
      userSeat: 'player', progressionMode: 'manual', autoRoundLimit: null,
    });
    profile.characterSheet = 'Changed globally';

    expect(first.kind).toBe('user');
    expect(first.projectId).toBeNull();
    expect(rooms.list()).toHaveLength(2);
    expect(rooms.getEffectivePersona(first.id, 'agent')).toContain('Role: Writer');
    expect(rooms.getEffectivePersona(first.id, 'agent')).not.toContain('Changed globally');
    const custom = rooms.getEffectivePersona(second.id, 'agent');
    expect(custom).toContain('[Chat Conversation Rules]');
    expect(custom).toContain('Name: Agent');
    expect(custom).toContain('A private role');
    expect(custom).not.toContain('Role: Writer');
    expect(rooms.listMembers(first.id)[0]?.displayName).toBe('Agent');
    // F3 (QA defect 1): provider:add no longer collects a persona input,
    // so a NEW room's legacy_persona snapshot column is always empty —
    // there is no live legacy value left to snapshot. The DB column
    // itself (migration 030) is kept; this just proves the write side no
    // longer sources it from BaseProvider.persona.
    expect(rooms.listMembers(first.id)[0]?.legacyPersona).toBe('');
    expect(rooms.listMembers(second.id)[0]?.legacyPersona).toBe('');
  });

  it('preserves archived history, blocks user and late member appends, then deletes only archived rooms', () => {
    const room = rooms.create({
      name: 'To archive',
      participants: [{ providerId: 'agent', personaSource: 'default' }],
      userSeat: 'player', progressionMode: 'manual', autoRoundLimit: null,
    });
    messages.append({
      channelId: room.id, authorId: 'user', authorKind: 'user', role: 'user', content: 'saved',
    });
    const closed = vi.fn();
    rooms.on('closed', closed);
    expect(() => rooms.delete(room.id)).toThrow('Archive');

    const archived = rooms.archive(room.id);
    expect(archived.readOnly).toBe(true);
    expect(archived.archivedAt).not.toBeNull();
    expect(messages.listByChannel(room.id, {}, { kind: 'observer' })).toHaveLength(1);
    expect(() => messages.append({
      channelId: room.id, authorId: 'user', authorKind: 'user', role: 'user', content: 'too late',
    })).toThrow('archived');
    expect(() => messages.append({
      channelId: room.id, authorId: 'agent', authorKind: 'member', role: 'assistant', content: 'late AI',
    })).toThrow('archived');
    expect(closed).toHaveBeenCalledWith({ channelId: room.id });

    rooms.delete(room.id);
    expect(rooms.get(room.id)).toBeNull();
    expect((db.prepare('SELECT count(*) AS n FROM messages WHERE channel_id = ?')
      .get(room.id) as { n: number }).n).toBe(0);
  });

  it('returns frozen room member views even when the provider was removed', () => {
    const room = rooms.create({
      name: 'Snapshot',
      participants: [{ providerId: 'agent', personaSource: 'default' }],
      userSeat: 'player', progressionMode: 'manual', autoRoundLimit: null,
    });
    setChatRoomServiceAccessor(() => rooms);
    setChannelMemberServiceAccessor(() => ({
      getView: () => { throw new Error('provider removed'); },
    }) as never);

    expect(handleChannelListMembers({ channelId: room.id }).members).toEqual([
      expect.objectContaining({
        providerId: 'agent', displayName: 'Agent',
        characterSheet: 'Role: Writer\nPersonality: Calm\nExpertise: Stories',
        workStatus: 'offline-connection', isRoomSnapshot: true,
        roomPersona: expect.stringContaining('Role: Writer'),
      }),
    ]);
  });

  it('rejects duplicate participants and empty custom persona at the IPC boundary', () => {
    const base = { name: 'Test', participants: [
      { providerId: 'agent', personaSource: 'default' as const },
    ] };
    expect(() => v3ChannelSchemas['room:create'].parse(base)).not.toThrow();
    expect(() => v3ChannelSchemas['room:create'].parse({
      ...base, participants: [base.participants[0], base.participants[0]],
    })).toThrow();
    expect(() => rooms.create({
      name: 'Invalid',
      participants: [{ providerId: 'agent', personaSource: 'custom', customPersona: ' ' }],
      userSeat: 'player', progressionMode: 'manual', autoRoundLimit: null,
    })).toThrow('Custom chat room persona');
  });
});

describe('ChatRoomService round members (spec 2026-10-20 7-5)', () => {
  let db: Database.Database;
  let repo: ChatRoomRepository;
  let service: ChatRoomService;
  let messages: MessageService;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    const channelRepo = new ChannelRepository(db);
    repo = new ChatRoomRepository(db, channelRepo);
    service = new ChatRoomService(repo, channelRepo,
      { get: (id) => ['p1', 'p2'].includes(id) ? { displayName: id.toUpperCase() } : undefined },
      { getProfile: (providerId) => ({ providerId, characterSheet: 'Sheet', avatarKind: 'default',
        avatarData: null, statusOverride: null, updatedAt: 1 }) },
      new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 1 }));
    messages = new MessageService(new MessageRepository(db), service);
  });
  afterEach(() => db.close());

  const appendUser = (channelId: string, content: string) => messages.append({
    channelId, authorId: 'user', authorKind: 'user', role: 'user', content });
  const insertInvited = (channelId: string, providerId: string, joinedAfterMessageRowid: number,
    invitedAt: number) => repo.insertMember(roomMember(channelId, providerId, 1),
    { joinedAfterMessageRowid, invitedAt });

  it('lists round members whose boundary lies before the round source', () => {
    const room = service.create({
      name: 'R', participants: [{ providerId: 'p1', personaSource: 'default' }],
      userSeat: 'player', progressionMode: 'manual', autoRoundLimit: null,
    });
    const before = appendUser(room.id, 'before invite');
    insertInvited(room.id, 'p2', repo.maxMessageRowid(), 7); // boundary = rowid of `before`
    const after = appendUser(room.id, 'after invite');
    expect(service.listRoundMembers(room.id, before.id).map((m) => m.providerId)).toEqual(['p1']);
    expect(service.listRoundMembers(room.id, after.id).map((m) => m.providerId)).toEqual(['p1', 'p2']);
    expect(service.listMembers(room.id).map((m) => m.invitedAt)).toEqual([null, 7]);
  });

  it('throws when the round source is not in the room', () => {
    const room = service.create({
      name: 'R', participants: [{ providerId: 'p1', personaSource: 'default' }],
      userSeat: 'player', progressionMode: 'manual', autoRoundLimit: null,
    });
    const other = service.create({
      name: 'O', participants: [{ providerId: 'p1', personaSource: 'default' }],
      userSeat: 'player', progressionMode: 'manual', autoRoundLimit: null,
    });
    const foreign = appendUser(other.id, 'elsewhere');
    expect(() => service.listRoundMembers(room.id, 'missing')).toThrow('Round source not found in channel: missing');
    expect(() => service.listRoundMembers(room.id, foreign.id))
      .toThrow(`Round source not found in channel: ${foreign.id}`);
    expect(() => service.listRoundMembers('no-room', foreign.id)).toThrow('Chat room not found: no-room');
  });

  it('reports the global message rowid maximum, 0 for an empty table', () => {
    expect(repo.maxMessageRowid()).toBe(0);
    const room = service.create({
      name: 'R', participants: [{ providerId: 'p1', personaSource: 'default' }],
      userSeat: 'player', progressionMode: 'manual', autoRoundLimit: null,
    });
    appendUser(room.id, 'one');
    const rowid = (db.prepare('SELECT MAX(rowid) AS n FROM messages').get() as { n: number }).n;
    expect(repo.maxMessageRowid()).toBe(rowid);
  });
});
