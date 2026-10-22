/**
 * Row shapes of the `channels` / `channel_members` tables and their mapping
 * to the shared `Channel` / `ChannelMember` types (split out of
 * `channel-repository.ts`). `parseRole` / `parseHandoffMode` throw on unknown
 * values (silent fallback 금지); `read_only` INTEGER becomes a boolean here.
 */

import type { Channel, ChannelKind, ChannelMember } from '../../shared/channel-types';
import { isHandoffMode, type ChannelRole, type HandoffMode } from '../../shared/channel-role-types';
import { isRoleId } from '../../shared/role-types';
import { permissionSetFromRow } from '../../shared/permission-set-types';

/** Snake-case row shape as returned by better-sqlite3. */
export interface ChannelRow {
  id: string;
  project_id: string | null;
  name: string;
  kind: ChannelKind;
  read_only: number; // 0|1
  created_at: number;
  role: string | null;
  purpose: string | null;
  handoff_mode: string;
  /** R12-C2 (migration 019) — 회의 자유 토론 라운드 cap. NULL = 무제한. */
  max_rounds: number | null;
  /** R12-W (migration 023) — 권한 5 axis. INTEGER 0|1. */
  file_read: number;
  file_write: number;
  command_exec: number;
  web_search: number;
  db_read: number;
}

export interface ChannelMemberRow {
  channel_id: string;
  project_id: string | null;
  provider_id: string;
  drag_order: number | null;
}

/** SELECT projection — keep in sync between get/listByProject. */
export const CHANNEL_COLUMNS =
  'id, project_id, name, kind, read_only, created_at, role, purpose, handoff_mode, max_rounds, ' +
  'file_read, file_write, command_exec, web_search, db_read';

/** SELECT projection — 권한 5 axis 만 (getPermissions / sanity). */
export const PERMISSION_COLUMNS =
  'file_read, file_write, command_exec, web_search, db_read';

export const MEMBER_COLUMNS = 'channel_id, project_id, provider_id, drag_order';

function parseRole(raw: string | null, channelId: string): ChannelRole {
  if (raw === null) return null;
  if (isRoleId(raw)) return raw;
  throw new Error(
    `ChannelRepository: unknown role '${raw}' for channel '${channelId}'. ` +
      `Add to RoleId union or migrate row.`,
  );
}

function parseHandoffMode(raw: string, channelId: string): HandoffMode {
  if (isHandoffMode(raw)) return raw;
  throw new Error(
    `ChannelRepository: unknown handoff_mode '${raw}' for channel '${channelId}'. ` +
      `Allowed: 'check' | 'auto'.`,
  );
}

export function rowToChannel(row: ChannelRow): Channel {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    kind: row.kind,
    readOnly: row.read_only === 1,
    createdAt: row.created_at,
    role: parseRole(row.role, row.id),
    purpose: row.purpose,
    handoffMode: parseHandoffMode(row.handoff_mode, row.id),
    maxRounds: row.max_rounds,
    permissions: permissionSetFromRow({
      file_read: row.file_read,
      file_write: row.file_write,
      command_exec: row.command_exec,
      web_search: row.web_search,
      db_read: row.db_read,
    }),
  };
}

export function rowToMember(row: ChannelMemberRow): ChannelMember {
  return {
    channelId: row.channel_id,
    projectId: row.project_id,
    providerId: row.provider_id,
    dragOrder: row.drag_order,
  };
}
