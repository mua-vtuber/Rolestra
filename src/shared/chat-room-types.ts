import type { Channel } from './channel-types';
import type { ProgressionMode, RoomOptions } from './room-options-types';
import type { RoomGameOwner, RoomSeat } from './room-seat-types';

/** Stored chat room row without runtime seat/option/game projections. */
export interface ChatRoomRecord extends Channel {
  isChatRoom: true;
  archivedAt: number | null;
}

/** Renderer-facing chat room view returned by `room:list`, `room:create`, `room:archive` and `room:ensure-default`. */
export interface ChatRoom extends ChatRoomRecord {
  userSeat: RoomSeat | null;
  options: RoomOptions;
  gameOwner: RoomGameOwner | null;
  seatError: 'room_seat_missing' | null;
}

/**
 * Most participants one chat room may hold, at creation and after invites
 * (spec 2026-10-20 7-2). Shared because the IPC schema and the main services
 * both check it; `src/main/channels/chat-limits.ts` lists it for main.
 */
export const CHAT_ROOM_MAX_PARTICIPANTS = 64;

/**
 * Longest room-only persona text, counted after trimming. The IPC schema of
 * `room:create` / `room:invite` enforces it and the participant picker
 * blocks the dialog with a visible reason before sending.
 */
export const ROOM_CUSTOM_PERSONA_MAX_CHARS = 10000;

export type ChatRoomPersonaSource = 'default' | 'custom';

/**
 * Answer of `room:ensure-default` (spec 2026-10-20 4-2, 4-5). Only `created`
 * changed anything; the other three say why no room was made. A database or
 * creation failure is an IPC error, never one of these.
 */
/** Service-side result of `DefaultRoomService.provisionIfDue` before IPC view enrichment. */
export type EnsureDefaultRoomRecord =
  | { status: 'created'; room: ChatRoomRecord }
  | { status: 'already_provisioned' }
  | { status: 'no_providers' }
  | { status: 'restore_incomplete' };

export type EnsureDefaultRoomResponse =
  | { status: 'created'; room: ChatRoom }
  | { status: 'already_provisioned' }
  | { status: 'no_providers' }
  | { status: 'restore_incomplete' };

export interface CreateChatRoomParticipant {
  providerId: string;
  personaSource: ChatRoomPersonaSource;
  customPersona?: string;
}

/** IPC request for `room:create`; zod supplies defaults (`player`, `manual`). */
export interface CreateChatRoomRequest {
  name: string;
  participants: CreateChatRoomParticipant[];
  userSeat?: RoomSeat;
  progressionMode?: ProgressionMode;
  autoRoundLimit?: number;
}

/** Service input for `ChatRoomService.create` after defaults are resolved. */
export interface CreateChatRoomInput {
  name: string;
  participants: CreateChatRoomParticipant[];
  userSeat: RoomSeat;
  progressionMode: ProgressionMode;
  autoRoundLimit: number | null;
}

/**
 * Frozen at room creation; profile and provider edits do not rewrite these
 * fields.
 *
 * `role` / `personality` / `expertise` / `legacyPersona` are the pre-F3
 * snapshot columns (migration 030) — kept for the DB row shape and for
 * migration 034's backfill, but no longer read by application code that
 * builds or displays a room's persona (`characterSheet` replaced them as
 * the single free-text snapshot — spec §F3-3, migration 034).
 */
export interface ChatRoomMember {
  channelId: string;
  providerId: string;
  sortOrder: number;
  displayName: string;
  personaSource: ChatRoomPersonaSource;
  role: string;
  personality: string;
  expertise: string;
  legacyPersona: string;
  /** Free-text character sheet snapshot (migration 034). Frozen at room creation. */
  characterSheet: string;
  effectivePersona: string;
  /**
   * When an invited member joined (ms, display only; migration 042). Null for
   * a member who was there when the room was created. The boundary the
   * visibility policy compares (`joined_after_message_rowid`) stays in main.
   */
  invitedAt: number | null;
}
