/**
 * ChannelService — DM channel creation + channel reads.
 *
 * D1 (2026-09-28): this service used to also own project-scoped channel
 * CRUD (create/rename/delete/addMember/removeMember/listByProject),
 * department-channel provisioning (createSystemChannels/
 * createDepartmentChannels), and per-channel permission read/write
 * (getPermissions/updatePermissions/the 'permission-changed' event,
 * which existed only for a MeetingSession class that no longer exists
 * in this codebase). None of those methods had an IPC channel wired to
 * them — `channel-handler.ts` called only the DM, member-list and
 * (since removed, see below) general-channel methods on this service.
 * They were
 * removed along with their now-unreferenced imports (channel blueprints,
 * SKILL_CATALOG, MEETING_DEFAULT_MAX_ROUNDS, catalogDefaultFor,
 * ALL_ROLE_IDS-backed role schema).
 *
 * D1 follow-up (2026-09-29): the constructor's second parameter
 * (`projectMembers: ProjectMemberLookup`) was residue from the same
 * removal — its only readers were the deleted createSystemChannels/
 * createDepartmentChannels methods, and grepping this file found zero
 * reads of `this.projectMembers`. Removed along with the
 * `ProjectMemberLookup` interface (unreferenced outside this file) and
 * the now-dead `ProjectMember` type import. The constructor is now
 * `(repo, deps?)`; `bootstrap/chat-services.ts` no longer builds a
 * `ProjectRepository` just to satisfy this parameter.
 *
 * 2026-10-20 (spec 2026-10-20 6-1): the global general channel is gone
 * (migration 042 deletes its rows), so its lookup, its "새 대화 시작"
 * export-and-clear (with the in-progress guard, the pause/resume lifecycle
 * and the message/arena constructor deps it needed) and the member-list
 * branch that listed every registered AI for that channel were removed.
 * The constructor is now `(repo)`.
 *
 * Responsibilities that remain:
 *   - `createDm(providerId)` — create a DM channel (project_id=NULL,
 *     kind='dm') + one `channel_members` row for the provider. The
 *     partial unique index `idx_dm_unique_per_provider` enforces the
 *     "one DM per provider" invariant.
 *   - `listDms()` / `listMembers(channelId)` / `get(id)` — reads used by
 *     the chat handlers and the whisper/opinion flows.
 *   - `delete(id)` — the DM delete path's row removal.
 *
 * Naming:
 *   DM channels use `name = `dm:${providerId}`` so the UNIQUE (project_id,
 *   name) constraint serves as a second line of defence alongside the
 *   partial unique index on members.
 *
 * Error mapping:
 *   All domain errors extend {@link ChannelError}. SQLite UNIQUE / FK
 *   violations are caught at the call sites that can identify the cause
 *   unambiguously and translated into specific error classes.
 */

import { randomUUID } from 'node:crypto';
import type { Channel } from '../../shared/channel-types';
import { catalogDefaultForNullRole } from '../../shared/permission-set-types';
import { ChannelRepository } from './channel-repository';
import {
  ChannelNotFoundError,
  DuplicateDmError,
  SystemChannelProtectedError,
} from './channel-errors';
import {
  isChannelNameUniqueViolation,
  isDmUniqueViolation,
} from './channel-sqlite-errors';

export {
  ChannelError,
  ChannelNotFoundError,
  DuplicateDmError,
  SystemChannelProtectedError,
} from './channel-errors';

// ── Service ────────────────────────────────────────────────────────────

export class ChannelService {
  constructor(private readonly repo: ChannelRepository) {}

  /**
   * Create a DM channel for the given provider. `project_id` is NULL
   * and the DB index `idx_dm_unique_per_provider` is the source of
   * truth for "one DM per provider".
   *
   * @throws {DuplicateDmError} when a DM for this provider already exists.
   */
  createDm(providerId: string): Channel {
    const channel: Channel = {
      id: randomUUID(),
      projectId: null,
      name: `dm:${providerId}`,
      kind: 'dm',
      readOnly: false,
      createdAt: Date.now(),
      // R12-C — Task 2 임시 default. DM 은 role NULL (부서 X).
      role: null,
      purpose: null,
      handoffMode: 'check',
      // R12-C2 — DM 은 회의 X (개별 지시 방) 라 NULL.
      maxRounds: null,
      // R12-W T5 — DM 도 회의 X 라 권한 단락이 surface 되지 않지만 schema
      // 일관성 위해 D2 안전 측 값 (읽기만) 으로 채움.
      permissions: catalogDefaultForNullRole(),
    };

    try {
      this.repo.transaction(() => {
        this.repo.insert(channel);
        // DM members have project_id = NULL too so the composite FK is
        // skipped (SQL-92: any NULL in referencing set suppresses check).
        this.repo.addMember(channel.id, null, providerId);
      });
    } catch (err) {
      if (isDmUniqueViolation(err)) {
        throw new DuplicateDmError(providerId);
      }
      if (isChannelNameUniqueViolation(err)) {
        // UNIQUE(project_id, name) with project_id=NULL is not enforced
        // by SQLite (NULLs compare unequal), so this branch shouldn't
        // fire for DMs — but keep it defensive for forward compatibility.
        throw new DuplicateDmError(providerId);
      }
      throw err;
    }

    return channel;
  }

  /** Returns channel-members for `channelId` ordered by provider id. */
  listMembers(channelId: string) {
    return this.repo.listMembers(channelId);
  }

  /** List every DM channel. */
  listDms(): Channel[] {
    return this.repo.listDms();
  }

  /** Per-channel lookup. Returns `null` when `id` is unknown. */
  get(id: string): Channel | null {
    return this.repo.get(id);
  }

  /**
   * Delete a channel row. System channels are locked — this exists for
   * {@link DmChannelService.delete}, which already asserts
   * `channel.kind === 'dm'` before calling here, so the system-channel
   * guard below is defence-in-depth rather than a reachable branch on
   * that call path.
   *
   * @throws {ChannelNotFoundError}        unknown id.
   * @throws {SystemChannelProtectedError} channel.kind startsWith system_.
   */
  delete(id: string): void {
    const existing = this.repo.get(id);
    if (!existing) throw new ChannelNotFoundError(id);
    if (existing.kind.startsWith('system_')) {
      throw new SystemChannelProtectedError(id, existing.kind, 'delete');
    }
    this.repo.delete(id);
  }
}
