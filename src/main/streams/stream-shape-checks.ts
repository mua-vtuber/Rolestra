/**
 * Runtime payload shape validators for the five room-state stream events
 * (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §3-4, §6-2).
 */
import {
  AUTO_RUN_STATE_KINDS,
  AUTO_RUN_STREAM_STOP_REASONS,
} from '../../shared/auto-run-types';
import { roomOptionsFromColumns } from '../../shared/room-options-types';
import { ROOM_SEATS } from '../../shared/room-seat-types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function isRoomSeatChangedPayload(payload: Record<string, unknown>): boolean {
  return isNonEmptyString(payload.channelId)
    && (ROOM_SEATS as readonly unknown[]).includes(payload.seat);
}

export function isRoomViewerChangedPayload(payload: Record<string, unknown>): boolean {
  return isNonEmptyString(payload.channelId);
}

export function isRoomOptionsChangedPayload(payload: Record<string, unknown>): boolean {
  if (!isNonEmptyString(payload.channelId) || !isRecord(payload.options)) return false;
  const { whisperVisibility, progressionMode, autoRoundLimit } = payload.options;
  if (typeof whisperVisibility !== 'string' || typeof progressionMode !== 'string') return false;
  if (autoRoundLimit !== undefined && typeof autoRoundLimit !== 'number') return false;
  const parsed = roomOptionsFromColumns({
    whisperVisibility,
    progressionMode,
    autoRoundLimit: autoRoundLimit ?? null,
  });
  if (!parsed) return false;
  if (parsed.progressionMode === 'manual') return autoRoundLimit === undefined;
  return parsed.autoRoundLimit === autoRoundLimit;
}

export function isRoomAutoRunPayload(payload: Record<string, unknown>): boolean {
  if (!isNonEmptyString(payload.channelId) || !isRecord(payload.state)) return false;
  const state = payload.state;
  if (!(AUTO_RUN_STATE_KINDS as readonly unknown[]).includes(state.kind)) return false;
  if (state.kind !== 'idle') {
    if (!isNonEmptyString(state.runId)) return false;
    if (!Number.isInteger(state.roundsDone) || !Number.isInteger(state.limit)) return false;
    const done = state.roundsDone as number;
    const limit = state.limit as number;
    if (limit < 1 || done < 0 || done > limit) return false;
  }
  if (payload.stopReason !== undefined) {
    if (!(AUTO_RUN_STREAM_STOP_REASONS as readonly unknown[]).includes(payload.stopReason)) return false;
    if (state.kind !== 'idle') return false;
  }
  return true;
}

export function isRoomGameOwnerChangedPayload(payload: Record<string, unknown>): boolean {
  if (!isNonEmptyString(payload.channelId)) return false;
  if (payload.gameOwner === null) return true;
  if (!isRecord(payload.gameOwner)) return false;
  return payload.gameOwner.game === 'mafia' && isNonEmptyString(payload.gameOwner.gameId);
}
