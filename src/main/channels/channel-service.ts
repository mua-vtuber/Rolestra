/**
 * ChannelService — channel reads.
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
 * 2026-10-22 (spec 2026-10-22 dm-removal): DMs are gone (migration 045
 * deletes their rows), so DM creation (`createDm`), the DM list, the member
 * list that only DMs read and the DM-only delete were removed. Chat rooms
 * are created and deleted by `ChatRoomService`.
 *
 * Responsibility that remains:
 *   - `get(id)` — the channel row lookup used by the IPC boundary, the
 *     responder and the whisper/pass/vote-proposal flows.
 */

import type { Channel } from '../../shared/channel-types';
import { ChannelRepository } from './channel-repository';

export {
  ChannelError,
  ChannelNotFoundError,
  SystemChannelProtectedError,
} from './channel-errors';

// ── Service ────────────────────────────────────────────────────────────

export class ChannelService {
  constructor(private readonly repo: ChannelRepository) {}

  /** Per-channel lookup. Returns `null` when `id` is unknown. */
  get(id: string): Channel | null {
    return this.repo.get(id);
  }
}
