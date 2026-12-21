/**
 * Context existence queries shared by `chat:advance-round` (`round_no_context`),
 * `AutoRoundRunner` (`start`), and `room:get-auto-run` (`hasModelContext`)
 * (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-2, §6-1).
 */
import type Database from 'better-sqlite3';
import { modelVisibleRowSql } from './message-visibility';

export class RoomContextQueries {
  constructor(private readonly db: Database.Database) {}

  /** True when the room has at least one public row visible to models. */
  hasModelVisibleRow(channelId: string): boolean {
    const row = this.db.prepare(
      `SELECT EXISTS(
         SELECT 1 FROM messages m
          WHERE m.channel_id = ?
            AND ${modelVisibleRowSql('m')}
       ) AS found`,
    ).get(channelId) as { found: number };
    return row.found === 1;
  }
}
