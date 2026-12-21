/**
 * SQLite access for `chat_room_seats` (migration 046, spec §2-1).
 */
import type Database from 'better-sqlite3';
import type { RoomSeat, SeatHolder } from '../../shared/room-seat-types';

interface SeatRow {
  channel_id: string;
  seat: string;
}

export class RoomSeatRepository {
  constructor(private readonly db: Database.Database) {}

  get(channelId: string, holder: SeatHolder): string | null {
    const row = this.db.prepare(
      'SELECT seat FROM chat_room_seats WHERE channel_id = ? AND seat_kind = ? AND seat_key = ?',
    ).get(channelId, holder.kind, holder.key) as { seat: string } | undefined;
    return row?.seat ?? null;
  }

  insert(channelId: string, holder: SeatHolder, seat: RoomSeat, updatedAt: number): void {
    this.db.prepare(
      'INSERT INTO chat_room_seats (channel_id, seat_kind, seat_key, seat, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).run(channelId, holder.kind, holder.key, seat, updatedAt);
  }

  update(channelId: string, holder: SeatHolder, seat: RoomSeat, updatedAt: number): number {
    const result = this.db.prepare(
      'UPDATE chat_room_seats SET seat = ?, updated_at = ? WHERE channel_id = ? AND seat_kind = ? AND seat_key = ?',
    ).run(seat, updatedAt, channelId, holder.kind, holder.key);
    return result.changes;
  }

  listByHolder(channelIds: readonly string[], holder: SeatHolder): Map<string, string> {
    const result = new Map<string, string>();
    if (channelIds.length === 0) return result;
    const placeholders = channelIds.map(() => '?').join(', ');
    const rows = this.db.prepare(
      `SELECT channel_id, seat FROM chat_room_seats
       WHERE seat_kind = ? AND seat_key = ? AND channel_id IN (${placeholders})`,
    ).all(holder.kind, holder.key, ...channelIds) as SeatRow[];
    for (const row of rows) result.set(row.channel_id, row.seat);
    return result;
  }
}
