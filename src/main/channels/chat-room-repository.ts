import type Database from 'better-sqlite3';
import type { ChatRoomMember, ChatRoomRecord } from '../../shared/chat-room-types';
import type { ProgressionMode, RoomOptionColumns, WhisperVisibility } from '../../shared/room-options-types';
import { ChannelRepository } from './channel-repository';

interface RoomRow { channel_id: string; archived_at: number | null }
interface RoomOptionRow {
  channel_id: string;
  whisper_visibility: string;
  progression_mode: string;
  auto_round_limit: number | null;
}
interface MemberRow {
  channel_id: string; provider_id: string; sort_order: number;
  display_name: string; persona_source: 'default' | 'custom';
  role: string; personality: string; expertise: string;
  legacy_persona: string; character_sheet: string; effective_persona: string;
  invited_at: number | null;
}

/**
 * An invited member's join boundary (migration 042, spec 2026-10-20 7-3):
 * the global `MAX(messages.rowid)` read in the inviting transaction, and the
 * invite time for display. The member sees only rows with a larger rowid.
 */
export interface ChatRoomJoinBoundary { joinedAfterMessageRowid: number; invitedAt: number }

const MEMBER_COLUMNS = `channel_id, provider_id, sort_order,
      display_name, persona_source, role, personality, expertise,
      legacy_persona, character_sheet, effective_persona, invited_at`;

function toMember(row: MemberRow): ChatRoomMember {
  return {
    channelId: row.channel_id,
    providerId: row.provider_id,
    sortOrder: row.sort_order,
    displayName: row.display_name,
    personaSource: row.persona_source,
    role: row.role,
    personality: row.personality,
    expertise: row.expertise,
    legacyPersona: row.legacy_persona,
    characterSheet: row.character_sheet,
    effectivePersona: row.effective_persona,
    invitedAt: row.invited_at,
  };
}

export class ChatRoomRepository {
  constructor(
    private readonly db: Database.Database,
    private readonly channels: ChannelRepository,
  ) {}

  transaction<T>(fn: () => T): T { return this.db.transaction(fn)(); }

  get(channelId: string): ChatRoomRecord | null {
    const row = this.db.prepare(
      'SELECT channel_id, archived_at FROM chat_rooms WHERE channel_id = ?',
    ).get(channelId) as RoomRow | undefined;
    if (!row) return null;
    const channel = this.channels.get(channelId);
    if (!channel) throw new Error(`Chat room channel missing: ${channelId}`);
    return { ...channel, isChatRoom: true, archivedAt: row.archived_at };
  }

  list(): ChatRoomRecord[] {
    const rows = this.db.prepare(
      'SELECT channel_id FROM chat_rooms ORDER BY created_at DESC, rowid DESC',
    ).all() as Array<{ channel_id: string }>;
    return rows.map((row) => {
      const room = this.get(row.channel_id);
      if (!room) throw new Error(`Chat room missing during list: ${row.channel_id}`);
      return room;
    });
  }

  insert(
    channelId: string,
    createdAt: number,
    options: { whisperVisibility: WhisperVisibility; progressionMode: ProgressionMode; autoRoundLimit: number | null },
  ): void {
    this.db.prepare(
      `INSERT INTO chat_rooms
        (channel_id, created_at, whisper_visibility, progression_mode, auto_round_limit)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(channelId, createdAt, options.whisperVisibility, options.progressionMode, options.autoRoundLimit);
  }

  /** `boundary` null = an original member. The DB rejects a half-set boundary (042 triggers). */
  insertMember(member: Omit<ChatRoomMember, 'invitedAt'>, boundary: ChatRoomJoinBoundary | null): void {
    this.db.prepare(`INSERT INTO chat_room_members
      (channel_id, provider_id, sort_order, display_name, persona_source,
       role, personality, expertise, legacy_persona, character_sheet, effective_persona,
       joined_after_message_rowid, invited_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      member.channelId, member.providerId, member.sortOrder, member.displayName,
      member.personaSource, member.role, member.personality, member.expertise,
      member.legacyPersona, member.characterSheet, member.effectivePersona,
      boundary?.joinedAfterMessageRowid ?? null, boundary?.invitedAt ?? null,
    );
  }

  /** Global message rowid maximum, 0 for an empty table: the join boundary an invite stores. */
  maxMessageRowid(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(rowid), 0) AS n FROM messages')
      .get() as { n: number };
    return row.n;
  }

  listMembers(channelId: string): ChatRoomMember[] {
    const rows = this.db.prepare(`SELECT ${MEMBER_COLUMNS}
      FROM chat_room_members WHERE channel_id = ? ORDER BY sort_order ASC`)
      .all(channelId) as MemberRow[];
    return rows.map(toMember);
  }

  /**
   * Every room snapshot name in the app: archived rooms and removed AIs
   * included (spec 2026-10-22 user-nickname 4-5). The user's nickname may
   * not equal any of them.
   */
  listAllSnapshotNames(): string[] {
    const rows = this.db.prepare('SELECT DISTINCT display_name FROM chat_room_members')
      .all() as Array<{ display_name: string }>;
    return rows.map((row) => row.display_name);
  }

  /**
   * Members who take a regular turn in the round started by `sourceMessageId`
   * (spec 2026-10-20 7-5): original members, and invited members whose
   * boundary lies before the round source. A member invited after the source
   * was stored cannot see it, so it waits for the next round.
   */
  listRoundMembers(channelId: string, sourceMessageId: string): ChatRoomMember[] {
    return this.transaction(() => {
      const source = this.db.prepare('SELECT rowid FROM messages WHERE id = ? AND channel_id = ?')
        .get(sourceMessageId, channelId) as { rowid: number } | undefined;
      if (!source) throw new Error(`Round source not found in channel: ${sourceMessageId}`);
      const rows = this.db.prepare(`SELECT ${MEMBER_COLUMNS}
        FROM chat_room_members WHERE channel_id = ? AND (joined_after_message_rowid IS NULL
          OR joined_after_message_rowid < (SELECT rowid FROM messages WHERE id = ? AND channel_id = ?))
        ORDER BY sort_order ASC`)
        .all(channelId, sourceMessageId, channelId) as MemberRow[];
      return rows.map(toMember);
    });
  }

  setArchived(channelId: string, archivedAt: number): void {
    this.db.prepare('UPDATE chat_rooms SET archived_at = ? WHERE channel_id = ?')
      .run(archivedAt, channelId);
    this.db.prepare('UPDATE channels SET read_only = 1 WHERE id = ?').run(channelId);
    this.db.prepare('DELETE FROM cli_chat_sessions WHERE channel_id = ?').run(channelId);
  }

  getOptionColumns(channelId: string): RoomOptionColumns | null {
    const row = this.db.prepare(
      `SELECT channel_id, whisper_visibility, progression_mode, auto_round_limit
       FROM chat_rooms WHERE channel_id = ?`,
    ).get(channelId) as RoomOptionRow | undefined;
    if (!row) return null;
    return {
      whisperVisibility: row.whisper_visibility,
      progressionMode: row.progression_mode,
      autoRoundLimit: row.auto_round_limit,
    };
  }

  listOptionColumns(channelIds: readonly string[]): Map<string, RoomOptionColumns> {
    const result = new Map<string, RoomOptionColumns>();
    if (channelIds.length === 0) return result;
    const placeholders = channelIds.map(() => '?').join(', ');
    const rows = this.db.prepare(
      `SELECT channel_id, whisper_visibility, progression_mode, auto_round_limit
       FROM chat_rooms WHERE channel_id IN (${placeholders})`,
    ).all(...channelIds) as RoomOptionRow[];
    for (const row of rows) {
      result.set(row.channel_id, {
        whisperVisibility: row.whisper_visibility,
        progressionMode: row.progression_mode,
        autoRoundLimit: row.auto_round_limit,
      });
    }
    return result;
  }

  updateOptionColumns(
    channelId: string,
    cols: { whisperVisibility: WhisperVisibility; progressionMode: ProgressionMode; autoRoundLimit: number | null },
  ): void {
    this.db.prepare(
      `UPDATE chat_rooms
       SET whisper_visibility = ?, progression_mode = ?, auto_round_limit = ?
       WHERE channel_id = ?`,
    ).run(cols.whisperVisibility, cols.progressionMode, cols.autoRoundLimit, channelId);
  }

  listIds(): string[] {
    const rows = this.db.prepare('SELECT channel_id FROM chat_rooms').all() as Array<{ channel_id: string }>;
    return rows.map((row) => row.channel_id);
  }

  listArchivedStates(channelIds: readonly string[]): Map<string, boolean> {
    const result = new Map<string, boolean>();
    if (channelIds.length === 0) return result;
    const placeholders = channelIds.map(() => '?').join(', ');
    const rows = this.db.prepare(
      `SELECT channel_id, archived_at FROM chat_rooms WHERE channel_id IN (${placeholders})`,
    ).all(...channelIds) as RoomRow[];
    for (const row of rows) {
      result.set(row.channel_id, row.archived_at !== null);
    }
    return result;
  }

  delete(channelId: string): void {
    this.channels.delete(channelId);
  }
}
