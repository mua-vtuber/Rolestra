/**
 * One room member's persona snapshot (spec 2026-10-20 7-8). Room creation
 * (`chat-room-service.ts`) and invites (`chat-room-invite-service.ts`) both
 * build members here, so the snapshot rule lives in one place. The snapshot
 * is frozen: later profile or provider edits do not rewrite it.
 */
import type { ChatRoomMember, CreateChatRoomParticipant } from '../../shared/chat-room-types';
import type { MemberProfile } from '../../shared/member-profile-types';
import { buildChatPersona } from '../members/persona-builder';

interface RoomMemberSnapshotInput {
  channelId: string;
  sortOrder: number;
  participant: CreateChatRoomParticipant;
  provider: { displayName: string };
  profile: MemberProfile;
}

export function buildRoomMemberSnapshot(input: RoomMemberSnapshotInput): Omit<ChatRoomMember, 'invitedAt'> {
  const { participant, provider, profile } = input;
  if (participant.personaSource !== 'default' && participant.personaSource !== 'custom') {
    throw new Error('Invalid chat room persona source');
  }
  const custom = participant.customPersona?.trim();
  if (participant.personaSource === 'custom' && !custom) {
    throw new Error('Custom chat room persona is required');
  }
  const characterSheet = participant.personaSource === 'custom' ? (custom ?? '') : profile.characterSheet;
  return {
    channelId: input.channelId,
    providerId: participant.providerId,
    sortOrder: input.sortOrder,
    displayName: provider.displayName,
    personaSource: participant.personaSource,
    // Pre-F3 snapshot columns (migration 030) — kept for the DB row
    // shape and migration 034's own backfill, but no longer sourced
    // from the live profile: `characterSheet` is the sole snapshot
    // application code reads or writes going forward (spec §F3-3).
    // `legacyPersona` is always '' for a NEW member — QA defect 1
    // removed provider:add's `persona` input, so there is no live
    // legacy value left to snapshot; a pre-F3 provider's real legacy
    // text, if any, already lives in `providers.persona` (kept, never
    // read by this path) and was merged into `characterSheet` by
    // migration 034 for any member profile that existed then.
    role: '', personality: '', expertise: '', legacyPersona: '',
    characterSheet,
    effectivePersona: buildChatPersona({
      displayName: provider.displayName,
      characterSheet,
    }),
  };
}
