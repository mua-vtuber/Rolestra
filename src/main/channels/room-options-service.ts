/**
 * Room options service — reads, validates and updates `whisper_visibility`,
 * `progression_mode`, and `auto_round_limit` (spec §1-3, §1-6, §2-2).
 */
import { EventEmitter } from 'node:events';
import {
  applyRoomOptionsPatch,
  roomOptionsFromColumns,
  roomOptionsToColumns,
  type RoomOptions,
  type RoomOptionsPatch,
} from '../../shared/room-options-types';
import type { ChatRoomRepository } from './chat-room-repository';
import type { RoomActivityProbe } from './room-activity-probe';
import { RoomControlRejectedError, RoomOptionsError } from './room-control-errors';
import type { RoomInputGuards } from './room-input-guards';

export const OPTIONS_CHANGED_EVENT = 'options-changed' as const;
export const VIEWER_CHANGED_EVENT = 'viewer-changed' as const;

export interface RoomOptionsChangedEvent {
  channelId: string;
  options: RoomOptions;
  progressionChanged: boolean;
}

export interface RoomOptionsServiceDeps {
  repo: Pick<ChatRoomRepository, 'get' | 'transaction' | 'getOptionColumns' | 'listOptionColumns' | 'updateOptionColumns'>;
  probe: RoomActivityProbe;
  guards: Pick<RoomInputGuards, 'assertNoGameOwner'>;
}

export class RoomOptionsService extends EventEmitter {
  constructor(private readonly deps: RoomOptionsServiceDeps) {
    super();
  }

  getOptions(channelId: string): RoomOptions {
    const cols = this.deps.repo.getOptionColumns(channelId);
    if (cols === null) throw new RoomControlRejectedError('room_not_found', channelId);
    const parsed = roomOptionsFromColumns(cols);
    if (parsed === null) throw new RoomOptionsError(channelId);
    return parsed;
  }

  listOptions(channelIds: readonly string[]): Map<string, RoomOptions> {
    const rows = this.deps.repo.listOptionColumns(channelIds);
    const result = new Map<string, RoomOptions>();
    for (const [channelId, cols] of rows) {
      const parsed = roomOptionsFromColumns(cols);
      if (parsed === null) throw new RoomOptionsError(channelId);
      result.set(channelId, parsed);
    }
    return result;
  }

  updateOptions(channelId: string, patch: RoomOptionsPatch): { options: RoomOptions; viewerChanged: boolean } {
    const room = this.deps.repo.get(channelId);
    if (!room) throw new RoomControlRejectedError('room_not_found', channelId);
    if (room.archivedAt !== null || room.readOnly) {
      throw new RoomControlRejectedError('room_archived', channelId);
    }
    this.deps.guards.assertNoGameOwner(channelId);

    const current = this.getOptions(channelId);
    const next = applyRoomOptionsPatch(current, patch);
    if (next === null) throw new RoomOptionsError(channelId);

    const touchesProgression = patch.progressionMode !== undefined || patch.autoRoundLimit !== undefined;
    const roundBusy = this.deps.probe.isRoundActive(channelId) || this.deps.probe.hasUserWhisperReplyRunning(channelId);
    if (touchesProgression) {
      const autoState = this.deps.probe.autoRunState(channelId);
      if (roundBusy || autoState === 'running' || autoState === 'pausing') {
        throw new RoomControlRejectedError('room_options_round_running', channelId);
      }
    } else if (roundBusy) {
      throw new RoomControlRejectedError('room_options_round_running', channelId);
    }

    const columns = roomOptionsToColumns(next);
    this.deps.repo.transaction(() => {
      this.deps.repo.updateOptionColumns(channelId, columns);
    });

    const viewerChanged = next.whisperVisibility !== current.whisperVisibility;
    const progressionChanged = next.progressionMode !== current.progressionMode ||
      (next.progressionMode === 'auto' && current.progressionMode === 'auto' &&
        next.autoRoundLimit !== current.autoRoundLimit);
    this.emit(OPTIONS_CHANGED_EVENT, {
      channelId, options: next, progressionChanged,
    } satisfies RoomOptionsChangedEvent);
    if (viewerChanged) {
      this.emit(VIEWER_CHANGED_EVENT, { channelId });
    }
    return { options: next, viewerChanged };
  }
}
