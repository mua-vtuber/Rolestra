/**
 * ChatRoomInviteService (spec 2026-10-20 7-2, 7-8, 7-9) on a real migrated
 * database with the real room repository and message service.
 */
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CreateChatRoomParticipant } from '../../../shared/chat-room-types';
import type { MemberProfile } from '../../../shared/member-profile-types';
import type { Message } from '../../../shared/message-types';
import { CHAT_ROOM_MAX_PARTICIPANTS } from '../../../shared/chat-room-types';
import { roomInviteRejectedMessage } from '../../../shared/chat-room-invite-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel } from '../../database/__tests__/_helpers';
import { ChannelRepository } from '../channel-repository';
import { ChatRoomInviteRejectedError, ChatRoomInviteService } from '../chat-room-invite-service';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { RoomSeatRepository } from '../room-seat-repository';
import { RoomSeatService } from '../room-seat-service';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';

const DM_ID = 'dm-1';

let db: Database.Database;
let repo: ChatRoomRepository;
let rooms: ChatRoomService;
let messages: MessageService;
let service: ChatRoomInviteService;
let roomId: string;
let fullRoomId: string;
const names = new Map<string, string>();
const sheets = new Map<string, string>();
/** The user's current model name the invite check reads (spec 2026-10-22 user-nickname 4-5). */
let userName = 'User';

const def = (providerId: string): CreateChatRoomParticipant => ({ providerId, personaSource: 'default' });
const custom = (providerId: string, customPersona: string): CreateChatRoomParticipant =>
  ({ providerId, personaSource: 'custom', customPersona });

function snapshotRows(): unknown {
  return {
    members: db.prepare('SELECT * FROM chat_room_members ORDER BY channel_id, sort_order').all(),
    messages: db.prepare('SELECT id FROM messages ORDER BY rowid').all(),
  };
}

function appendUser(channelId: string, content: string): Message {
  return messages.append({ channelId, meetingId: null, authorId: 'user', authorKind: 'user', role: 'user', content });
}

function observer(channelId: string): Message[] {
  return messages.listByChannel(channelId, { limit: 200 }, { kind: 'observer' }).reverse();
}

function failNextInsert(): void {
  db.exec(`CREATE TEMP TRIGGER fail_message_insert BEFORE INSERT ON messages
    BEGIN SELECT RAISE(ABORT, 'test: message insert refused'); END`);
}

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations);
  names.clear();
  sheets.clear();
  for (const id of ['p1', 'p2', 'p3', 'p4']) names.set(id, id.toUpperCase());
  names.set('p1-twin', 'P1 ');
  names.set('p3-twin', 'p3');
  const providers = { get: (id: string) => {
    const displayName = names.get(id);
    return displayName === undefined ? undefined : { displayName };
  } };
  const profiles = { getProfile: (providerId: string): MemberProfile => ({
    providerId, characterSheet: sheets.get(providerId) ?? `SHEET_${providerId}`,
    avatarKind: 'default', avatarData: null, statusOverride: null, updatedAt: 0,
  }) };
  const channelRepo = new ChannelRepository(db);
  repo = new ChatRoomRepository(db, channelRepo);
  rooms = new ChatRoomService(repo, channelRepo, providers, profiles,
    new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 1 }));
  messages = new MessageService(new MessageRepository(db), rooms);
  userName = 'User';
  service = new ChatRoomInviteService(repo, providers, profiles, messages, () => userName, {
    assertNoGameOwner: () => undefined,
  });
  roomId = rooms.create({
    name: 'Room', participants: [def('p1'), def('p2')],
    userSeat: 'player', progressionMode: 'manual', autoRoundLimit: null,
  }).id;
  const fullIds = Array.from({ length: CHAT_ROOM_MAX_PARTICIPANTS }, (_, n) => `f${n}`);
  for (const id of fullIds) names.set(id, `Full ${id}`);
  fullRoomId = rooms.create({
    name: 'Full', participants: fullIds.map(def),
    userSeat: 'player', progressionMode: 'manual', autoRoundLimit: null,
  }).id;
  insertChannel(db, DM_ID, null, 'dm');
});

afterEach(() => db.close());

describe('ChatRoomInviteService.invite — refusals', () => {
  it.each([
    ['room_not_found', () => service.invite('missing', [def('p3')])],
    ['room_not_found', () => service.invite(DM_ID, [def('p3')])],
    ['room_archived', () => { rooms.archive(roomId); return service.invite(roomId, [def('p3')]); }],
    ['already_member', () => service.invite(roomId, [def('p1')])],
    ['already_member', () => service.invite(roomId, [def('p3'), def('p3')])],
    ['provider_unavailable', () => service.invite(roomId, [def('ghost')])],
    ['name_in_use', () => service.invite(roomId, [def('p1-twin')])],
    ['name_in_use', () => service.invite(roomId, [def('p3'), def('p3-twin')])],
    ['too_many', () => service.invite(fullRoomId, [def('p3')])],
  ] as const)('rejects with %s and stores nothing', (code, run) => {
    const before = snapshotRows();
    expect(run).toThrow(roomInviteRejectedMessage(code));
    expect(snapshotRows()).toEqual(before);
  });

  it('throws the named error class with the code and channel', () => {
    try {
      service.invite(roomId, [def('ghost')]);
      throw new Error('invite did not throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ChatRoomInviteRejectedError);
      expect(error).toMatchObject({ code: 'provider_unavailable', channelId: roomId });
    }
  });

  it('refuses a name kept by a deleted AI snapshot', () => {
    names.delete('p2');
    names.set('p5', 'p2');
    expect(() => service.invite(roomId, [def('p5')])).toThrow(roomInviteRejectedMessage('name_in_use'));
  });

  it('rejects a second invite of the same AI with already_member', () => {
    service.invite(roomId, [def('p3')]);
    expect(() => service.invite(roomId, [def('p3')])).toThrow(roomInviteRejectedMessage('already_member'));
  });

  it('keeps the room creation persona checks', () => {
    const before = snapshotRows();
    expect(() => service.invite(roomId, [custom('p3', '   ')])).toThrow('Custom chat room persona is required');
    expect(snapshotRows()).toEqual(before);
  });
});

describe('ChatRoomInviteService.invite — stored rows', () => {
  it('freezes the invited persona at invite time and appends sort orders', () => {
    const members = service.invite(roomId, [def('p3'), custom('p4', 'ROOM_ONLY')]);
    sheets.set('p3', 'CHANGED_LATER');
    expect(rooms.listMembers(roomId).map((m) => [m.providerId, m.sortOrder]))
      .toEqual([['p1', 0], ['p2', 1], ['p3', 2], ['p4', 3]]);
    expect(rooms.getEffectivePersona(roomId, 'p3')).toContain('SHEET_p3');
    expect(rooms.getEffectivePersona(roomId, 'p3')).not.toContain('CHANGED_LATER');
    expect(members.find((m) => m.providerId === 'p4')?.characterSheet).toBe('ROOM_ONLY');
    expect(members.map((m) => m.providerId)).toEqual(['p1', 'p2', 'p3', 'p4']);
  });

  it('marks only invited members with an invite time', () => {
    const before = Date.now();
    const members = service.invite(roomId, [def('p3')]);
    expect(members.find((m) => m.providerId === 'p1')?.invitedAt).toBeNull();
    expect(members.find((m) => m.providerId === 'p3')?.invitedAt).toBeGreaterThanOrEqual(before);
  });

  it('stores the boundary as the largest message rowid right before the invite', () => {
    const lastBefore = appendUser(roomId, 'last before').id;
    service.invite(roomId, [def('p3')]);
    const row = db.prepare(`SELECT crm.joined_after_message_rowid AS b, m.rowid AS r FROM chat_room_members crm,
      messages m WHERE crm.channel_id = ? AND crm.provider_id = 'p3' AND m.id = ?`)
      .get(roomId, lastBefore) as { b: number; r: number };
    expect(row.b).toBe(row.r);
  });

  it('writes one observer notice per invitee with code and snapshot name', () => {
    service.invite(roomId, [def('p3'), def('p4')]);
    expect(observer(roomId).filter((m) => m.meta?.chatMemberInvited)
      .map((m) => [m.authorKind, m.role, m.content, m.meta?.chatMemberInvited]))
      .toEqual([
        ['system', 'system', 'member_invited', { providerId: 'p3', displayName: 'P3' }],
        ['system', 'system', 'member_invited', { providerId: 'p4', displayName: 'P4' }],
      ]);
  });

  it('lets the invited AI and the original members read the join notice (spec 2026-10-22 7-1)', () => {
    appendUser(roomId, 'before the invite');
    service.invite(roomId, [def('p3')]);
    const seen = (providerId: string) => messages.listByChannel(roomId, { limit: 200 }, { kind: 'provider', providerId })
      .reverse().map((m) => m.content);
    expect(seen('p1')).toEqual(['before the invite', 'member_invited']);
    // The invitee reads its own join notice but nothing from before its boundary.
    expect(seen('p3')).toEqual(['member_invited']);
  });

  it.each([
    ['the default name', null, 'user'],
    ['a nickname, compared trimmed and case-insensitively', 'Mina', ' mina '],
  ])('refuses an AI named like the user (%s) with name_in_use and stores nothing', (_label, nickname, aiName) => {
    if (nickname !== null) userName = nickname;
    names.set('p5', aiName);
    const before = snapshotRows();
    expect(() => service.invite(roomId, [def('p5')])).toThrow(roomInviteRejectedMessage('name_in_use'));
    expect(snapshotRows()).toEqual(before);
  });

  it('keeps no member row when storing the notice fails', () => {
    failNextInsert();
    expect(() => service.invite(roomId, [def('p3')])).toThrow('test: message insert refused');
    expect(rooms.listMembers(roomId).map((m) => m.providerId)).toEqual(['p1', 'p2']);
  });
});
