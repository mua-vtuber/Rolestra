import type Database from 'better-sqlite3';

/**
 * Rows of `app_install_markers` (migration 039): one-time facts about this
 * install, such as "the default chat room was already provisioned". A marker
 * is never removed, so its presence keeps a one-time step from running again.
 */
export class InstallMarkerRepository {
  constructor(private readonly db: Database.Database) {}

  /** Runs `fn` in one SQLite transaction (all or nothing). */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  hasMarker(marker: string): boolean {
    const row = this.db
      .prepare('SELECT 1 AS present FROM app_install_markers WHERE marker = ?')
      .get(marker) as { present: number } | undefined;
    return row !== undefined;
  }

  /** Records a marker once; a second call keeps the first `recorded_at`. */
  recordMarker(marker: string, recordedAt: number): void {
    this.db
      .prepare('INSERT OR IGNORE INTO app_install_markers (marker, recorded_at) VALUES (?, ?)')
      .run(marker, recordedAt);
  }
}
