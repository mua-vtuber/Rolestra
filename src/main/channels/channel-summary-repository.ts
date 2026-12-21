/**
 * ChannelSummaryRepository — the chat list's rows and the read marker
 * (spec 2026-10-01-messenger-redesign.md R4, migration 036).
 *
 * `listSummaries` runs exactly two SQL statements, however many channels
 * exist:
 *   1. {@link ChannelSummaryRepository.SUMMARY_SQL} — every channel the user
 *      sees (projectless chat rooms; a legacy general-channel row is not one), its
 *      newest message and its unread count. Both per-channel parts are
 *      correlated subqueries that SQLite answers from an index:
 *        - newest message: `idx_messages_channel_time (channel_id,
 *          created_at)`, read backwards one entry (rowid breaks ties);
 *        - unread count: `idx_messages_channel_unread (channel_id,
 *          author_kind, role)`, a range scan over `rowid > marker`, so the
 *          cost grows with the unread rows, not the channel's history.
 *   2. {@link PARTICIPANTS_SQL} — room seat snapshots.
 *
 * Unread = AI messages (`author_kind = 'member' AND role = 'assistant'`,
 * public rows and whispers) after the marker. Stored notice rows
 * (`role = 'system'`, including member-authored silence notices), the
 * user's own messages and pass rows never count.
 */
import type Database from 'better-sqlite3';

import {
  CHANNEL_PREVIEW_MAX_CHARS,
  CHANNEL_SUMMARY_NOTICE_META_KEYS,
  type ChannelSummary,
  type ChannelSummaryKind,
  type ChannelSummaryLastMessage,
  type ChannelSummaryNoticeMeta,
  type ChannelSummaryParticipant,
} from '../../shared/channel-summary-types';
import type { MessageAuthorKind, MessageMeta, MessageRole } from '../../shared/message-types';
import { projectRowForViewer, screenVisibilitySql } from './message-visibility';
import {
  screenViewerForKind,
  type ScreenViewerKind,
  type ScreenViewerResolver,
} from './screen-viewer';
import { storedWhisperRecipientKind } from './whisper-row';
import { storedWhisperThreadSeq } from './whisper-thread';

interface SummaryRow {
  channel_id: string;
  name: string;
  kind: string;
  created_at: number;
  room_id: string | null;
  archived_at: number | null;
  unread: number;
  last_id: string | null;
  author_id: string | null;
  author_kind: MessageAuthorKind | null;
  role: MessageRole | null;
  preview: string | null;
  meta_json: string | null;
  last_created_at: number | null;
  visibility: 'public' | 'whisper' | null;
  whisper_sender_name: string | null;
  whisper_recipient_name: string | null;
  whisper_recipient_kind: string | null;
  whisper_reply_to_message_id: string | null;
  whisper_thread_seq: number | null;
}

interface ParticipantRow {
  channel_id: string;
  provider_id: string;
  display_name: string;
}

const ROOM_CHANNEL_IDS_SQL = `
  SELECT c.id
    FROM channels c
    INNER JOIN chat_rooms r ON r.channel_id = c.id
   WHERE c.project_id IS NULL`;

const PARTICIPANTS_SQL = `
  SELECT rm.channel_id, rm.provider_id, rm.display_name
    FROM chat_room_members rm
  ORDER BY rm.channel_id, rm.sort_order`;


function summaryKind(row: SummaryRow): ChannelSummaryKind {
  if (row.room_id !== null) return 'room';
  throw new Error(`Channel ${row.channel_id} of kind ${row.kind} is not a chat list channel`);
}

function pickNoticeMeta(meta: MessageMeta | null): ChannelSummaryNoticeMeta | null {
  if (meta === null) return null;
  const picked: Record<string, unknown> = {};
  for (const key of CHANNEL_SUMMARY_NOTICE_META_KEYS) {
    if (meta[key] !== undefined && meta[key] !== null) picked[key] = meta[key];
  }
  return Object.keys(picked).length > 0 ? (picked as ChannelSummaryNoticeMeta) : null;
}

function lastMessage(row: SummaryRow, viewerKind: ScreenViewerKind): ChannelSummaryLastMessage | null {
  if (row.last_id === null || row.author_id === null || row.author_kind === null ||
    row.role === null || row.last_created_at === null || row.visibility === null) return null;
  const whisper = row.visibility === 'whisper';
  if (whisper) {
    return {
      id: row.last_id,
      authorId: row.author_id,
      authorKind: row.author_kind,
      role: row.role,
      createdAt: row.last_created_at,
      visibility: row.visibility,
      content: null,
      notice: null,
      whisper: {
        senderName: row.whisper_sender_name ?? '',
        recipientName: row.whisper_recipient_name ?? '',
        recipientKind: storedWhisperRecipientKind(row.last_id, row.whisper_recipient_kind),
        threadSeq: storedWhisperThreadSeq(row.last_id, row.whisper_thread_seq),
        isReply: row.whisper_reply_to_message_id !== null,
      },
    };
  }
  // The service always writes meta through JSON.stringify; a parse failure
  // is corrupt data worth surfacing, as in message-repository.ts.
  const rawMeta = row.meta_json === null ? null : (JSON.parse(row.meta_json) as MessageMeta);
  const projected = projectRowForViewer(screenViewerForKind(viewerKind), {
    content: row.preview ?? '',
    meta: rawMeta,
  });
  return {
    id: row.last_id,
    authorId: row.author_id,
    authorKind: row.author_kind,
    role: row.role,
    createdAt: row.last_created_at,
    visibility: row.visibility,
    content: projected.content,
    notice: pickNoticeMeta(projected.meta),
    whisper: null,
  };
}

export class ChannelSummaryRepository {
  /**
   * Builds the per-viewer summary SQL statement for `channelCount` rooms
   * (exposed for the query-plan test). Both unread count and newest-message
   * subqueries apply `screenVisibilitySql` before `COUNT`/`LIMIT 1`.
   */
  static summarySql(viewerKind: ScreenViewerKind, channelCount: number): string {
    if (!Number.isInteger(channelCount) || channelCount < 1) {
      throw new Error(`summarySql requires channelCount >= 1, got ${String(channelCount)}`);
    }
    const placeholders = Array.from({ length: channelCount }, () => '?').join(', ');
    const unreadVis = screenVisibilitySql('u', viewerKind);
    const lastVis = screenVisibilitySql('x', viewerKind);
    return `
    WITH visible AS (
      SELECT c.id, c.name, c.kind, c.created_at, r.channel_id AS room_id, r.archived_at
        FROM channels c
        LEFT JOIN chat_rooms r ON r.channel_id = c.id
       WHERE c.project_id IS NULL
         AND r.channel_id IS NOT NULL
         AND c.id IN (${placeholders})
    )
    SELECT v.id AS channel_id, v.name, v.kind, v.created_at, v.room_id, v.archived_at,
           (SELECT COUNT(*) FROM messages u
             WHERE u.channel_id = v.id AND u.author_kind = 'member' AND u.role = 'assistant'
               AND u.rowid > COALESCE(rs.last_read_rowid, 0)
               AND ${unreadVis.predicate}) AS unread,
           m.id AS last_id, m.author_id, m.author_kind, m.role,
           CASE WHEN m.visibility = 'whisper' THEN NULL
                ELSE substr(m.content, 1, ${CHANNEL_PREVIEW_MAX_CHARS}) END AS preview,
           CASE WHEN m.visibility = 'whisper' THEN NULL ELSE m.meta_json END AS meta_json,
           m.created_at AS last_created_at, m.visibility,
           m.whisper_sender_name, m.whisper_recipient_name, m.whisper_recipient_kind,
           m.whisper_reply_to_message_id, m.whisper_thread_seq
      FROM visible v
      LEFT JOIN channel_read_state rs ON rs.channel_id = v.id
      LEFT JOIN messages m ON m.rowid = (
        SELECT x.rowid FROM messages x
         WHERE x.channel_id = v.id
           AND ${lastVis.predicate}
         ORDER BY x.created_at DESC, x.rowid DESC
         LIMIT 1)`;
  }

  constructor(
    private readonly db: Database.Database,
    private readonly screenViewers: Pick<ScreenViewerResolver, 'resolveScreenViewers'>,
  ) {}

  listSummaries(): ChannelSummary[] {
    const channelIds = (this.db.prepare(ROOM_CHANNEL_IDS_SQL).all() as Array<{ id: string }>)
      .map((row) => row.id);
    if (channelIds.length === 0) return [];

    const resolved = this.screenViewers.resolveScreenViewers(channelIds);
    const observerIds: string[] = [];
    const userPlayerIds: string[] = [];
    for (const id of channelIds) {
      const viewer = resolved.get(id);
      if (viewer?.kind === 'user-player') userPlayerIds.push(id);
      else if (viewer?.kind === 'observer') observerIds.push(id);
      else throw new Error(`ChannelSummaryRepository: unexpected viewer for ${id}`);
    }

    const taggedRows: Array<{ row: SummaryRow; viewerKind: ScreenViewerKind }> = [];
    if (observerIds.length > 0) {
      const rows = this.db
        .prepare(ChannelSummaryRepository.summarySql('observer', observerIds.length))
        .all(...observerIds) as SummaryRow[];
      for (const row of rows) taggedRows.push({ row, viewerKind: 'observer' });
    }
    if (userPlayerIds.length > 0) {
      const rows = this.db
        .prepare(ChannelSummaryRepository.summarySql('user-player', userPlayerIds.length))
        .all(...userPlayerIds) as SummaryRow[];
      for (const row of rows) taggedRows.push({ row, viewerKind: 'user-player' });
    }

    const seats = new Map<string, ChannelSummaryParticipant[]>();
    for (const row of this.db.prepare(PARTICIPANTS_SQL).all() as ParticipantRow[]) {
      const list = seats.get(row.channel_id) ?? [];
      list.push({ providerId: row.provider_id, displayName: row.display_name });
      seats.set(row.channel_id, list);
    }
    return taggedRows.map(({ row, viewerKind }) => {
      const kind = summaryKind(row);
      const last = lastMessage(row, viewerKind);
      return {
        channelId: row.channel_id,
        kind,
        name: row.name,
        archivedAt: row.archived_at,
        participants: seats.get(row.channel_id) ?? [],
        lastMessage: last,
        lastActivityAt: last?.createdAt ?? row.created_at,
        unreadCount: row.unread,
      };
    });
  }

  /**
   * Moves the channel's marker up to `messageId` (never back). The message
   * must be in that channel.
   */
  markRead(channelId: string, messageId: string): void {
    const result = this.db.prepare(`
      INSERT INTO channel_read_state (channel_id, last_read_rowid)
      SELECT m.channel_id, m.rowid FROM messages m WHERE m.id = ? AND m.channel_id = ?
      ON CONFLICT(channel_id) DO UPDATE
        SET last_read_rowid = MAX(last_read_rowid, excluded.last_read_rowid)`)
      .run(messageId, channelId);
    if (result.changes === 0) {
      throw new Error(`Message ${messageId} not found in channel ${channelId}`);
    }
  }
}
