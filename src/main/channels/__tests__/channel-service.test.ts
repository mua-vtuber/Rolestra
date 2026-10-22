/**
 * Unit tests for ChannelService.
 *
 * D1 (2026-09-28): ChannelService used to also cover project-scoped
 * channel CRUD (create/rename/delete/addMember/listByProject) and
 * department-channel provisioning (createSystemChannels/
 * createDepartmentChannels/updateRole/updateHandoffMode/reorderMembers/
 * getPermissions/updatePermissions). All of those methods were removed
 * from channel-service.ts — chat-first pivot left no IPC channel that
 * calls any of them (router.ts / ipc-types.ts confirm zero handlers), so
 * their 34 tests (9 describe blocks) were removed together with the dead
 * code. `channel-service-permissions.test.ts` (177 lines, covered only
 * `createDepartmentChannels`/`getPermissions`/`updatePermissions`/the
 * `'permission-changed'` event) was deleted outright — every test in it
 * exercised removed code.
 *
 * 2026-10-22 (spec 2026-10-22 dm-removal): DM creation and the DM-only
 * member list left ChannelService with DMs, so their tests went too.
 *
 * Coverage that remains:
 *   - get: the stored row for a known id, `null` for an unknown one.
 *
 * D1 follow-up (2026-09-29): the constructor's `ProjectMemberLookup`
 * parameter was residue from the same removal (only the deleted
 * department-provisioning methods read it) and was dropped from
 * ChannelService; `new ChannelService(channelRepo)` here no longer needs
 * a ProjectRepository at all.
 *
 * Each test provisions its own temp ArenaRoot + fresh on-disk SQLite so
 * failures leave no cross-test state behind.
 */

import Database from 'better-sqlite3';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ArenaRootService,
  type ArenaRootConfigAccessor,
} from '../../arena/arena-root-service';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations/index';
import { ChannelRepository } from '../channel-repository';
import { ChannelService } from '../channel-service';

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function createConfigStub(arenaRoot: string): ArenaRootConfigAccessor {
  const state = { arenaRoot };
  return {
    getSettings: () => state,
    updateSettings: (patch: { arenaRoot?: string }) => {
      if (patch.arenaRoot !== undefined) state.arenaRoot = patch.arenaRoot;
    },
  };
}

describe('ChannelService', () => {
  let arenaRoot: string;
  let arenaRootService: ArenaRootService;
  let db: Database.Database;
  let channelRepo: ChannelRepository;
  let channelService: ChannelService;

  beforeEach(async () => {
    arenaRoot = makeTmpDir('rolestra-task10-');
    arenaRootService = new ArenaRootService(createConfigStub(arenaRoot));
    await arenaRootService.ensure();

    const dbPath = arenaRootService.dbPath();
    db = new Database(dbPath);
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);

    channelRepo = new ChannelRepository(db);
    channelService = new ChannelService(channelRepo);
  });

  afterEach(() => {
    db.close();
    cleanupDir(arenaRoot);
  });

  describe('get', () => {
    it('returns the stored row for a known id and null for an unknown one', () => {
      db.prepare(
        `INSERT INTO channels
           (id, project_id, name, kind, read_only, created_at, role, purpose, handoff_mode)
         VALUES ('room-1', NULL, 'Room', 'user', 0, 1, NULL, NULL, 'check')`,
      ).run();
      expect(channelService.get('room-1')).toMatchObject({
        id: 'room-1', projectId: null, name: 'Room', kind: 'user', readOnly: false,
      });
      expect(channelService.get('missing')).toBeNull();
    });
  });
});
