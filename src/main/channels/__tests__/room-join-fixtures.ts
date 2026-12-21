/**
 * Shared room for the invite join boundary tests (spec 2026-10-20 7-3, 7-4).
 * Test-only.
 *
 * `room` holds `p1` (an original member, no boundary), 60 public user rows
 * `PRE_JOIN_<n>` and one whisper from `p1` to `late`. Then `late` joins with
 * the boundary = the global message rowid maximum at that moment and
 * `invitedAt` 9, and 3 public user rows `POST_<n>` follow.
 *
 * The pre-join rows carry a LATER `created_at` than the post-join rows (the
 * computer clock went backward, spec 7-3). Newest-first listings order by
 * `created_at`, so their first 50 rows are pre-join rows only: a boundary
 * filter applied after LIMIT would return nothing there.
 */
import Database from 'better-sqlite3';
import type { ChatRoomMember } from '../../../shared/chat-room-types';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import { ChannelRepository } from '../channel-repository';
import { ChatRoomRepository, type ChatRoomJoinBoundary } from '../chat-room-repository';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';

export const JOIN_ROOM_ID = 'room';
export const PRE_JOIN_COUNT = 60;
export const POST_JOIN_COUNT = 3;
const PRE_JOIN_CLOCK = 2_000_000;
const POST_JOIN_CLOCK = 1_000_000;

export interface JoinBoundaryRoom {
  db: Database.Database;
  repo: MessageRepository;
  rooms: ChatRoomRepository;
  messages: MessageService;
  /** Id of a public pre-join row (a checkpoint cursor `late` must never resume from). */
  preJoinRowId: string;
}

export function roomMember(channelId: string, providerId: string, sortOrder: number):
  Omit<ChatRoomMember, 'invitedAt'> {
  return {
    channelId, providerId, sortOrder, displayName: providerId.toUpperCase(),
    personaSource: 'default', role: '', personality: '', expertise: '', legacyPersona: '',
    characterSheet: '', effectivePersona: `${providerId} persona`,
  };
}

export function seedJoinBoundaryRoom(): JoinBoundaryRoom {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations);
  for (const id of ['p1', 'late']) insertProvider(db, id);
  insertChannel(db, JOIN_ROOM_ID, null, 'user');
  const rooms = new ChatRoomRepository(db, new ChannelRepository(db));
  rooms.insert(JOIN_ROOM_ID, 1, { whisperVisibility: 'visible', progressionMode: 'manual', autoRoundLimit: null });
  rooms.insertMember(roomMember(JOIN_ROOM_ID, 'p1', 0), null);
  const repo = new MessageRepository(db);
  const messages = new MessageService(repo);
  const user = (content: string, createdAt: number) => {
    const row = messages.append({ channelId: JOIN_ROOM_ID, meetingId: null,
      authorId: 'user', authorKind: 'user', role: 'user', content });
    db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(createdAt, row.id);
    return row;
  };
  let preJoin = user('PRE_JOIN_0', PRE_JOIN_CLOCK);
  const preJoinRowId = preJoin.id;
  for (let n = 1; n < PRE_JOIN_COUNT; n += 1) preJoin = user(`PRE_JOIN_${n}`, PRE_JOIN_CLOCK + n);
  const whisper = messages.appendWhisper({ channelId: JOIN_ROOM_ID, authorId: 'p1', recipientId: 'late',
    recipientKind: 'member', senderName: 'P1', recipientName: 'LATE', content: 'PRE_JOIN_WHISPER',
    sourceMessageId: preJoin.id });
  db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(PRE_JOIN_CLOCK + PRE_JOIN_COUNT, whisper.id);
  const boundary: ChatRoomJoinBoundary = { joinedAfterMessageRowid: rooms.maxMessageRowid(), invitedAt: 9 };
  rooms.insertMember(roomMember(JOIN_ROOM_ID, 'late', 1), boundary);
  for (let n = 0; n < POST_JOIN_COUNT; n += 1) user(`POST_${n}`, POST_JOIN_CLOCK + n);
  return { db, repo, rooms, messages, preJoinRowId };
}
