/**
 * IPC handlers for participant/spectator room controls (`chat:advance-round`,
 * `room:update-options`, room view assembly, and later `room:set-user-seat`,
 * `room:post-narration`, `room:auto-run-*`).
 */
import type { ChatRoom, ChatRoomRecord } from '../../../shared/chat-room-types';
import type { IpcRequest, IpcResponse } from '../../../shared/ipc-types';
import { USER_SEAT_HOLDER, type RoomSeat } from '../../../shared/room-seat-types';
import type { AutoRoundRunner } from '../../channels/auto-round-runner';
import type { ChatAdvanceRoundService } from '../../channels/chat-advance-round-service';
import type { ChatRoomService } from '../../channels/chat-room-service';
import type { NarrationService } from '../../channels/narration-service';
import type { RoomContextQueries } from '../../channels/room-context-queries';
import { RoomControlRejectedError, RoomSeatError } from '../../channels/room-control-errors';
import type { RoomOptionsService } from '../../channels/room-options-service';
import type { RoomSeatService } from '../../channels/room-seat-service';
import type { RoundTriggerRegistry } from '../../channels/round-trigger';
import type { SeatChangeService } from '../../channels/seat-change-service';

export interface RoomViewDeps {
  seats: Pick<RoomSeatService, 'getEffectiveSeat'>;
  options: Pick<RoomOptionsService, 'getOptions'>;
  roundTrigger: Pick<RoundTriggerRegistry, 'gameOwnerOf'>;
}

export interface AutoRunHandlerDeps {
  runner: Pick<AutoRoundRunner, 'start' | 'pause' | 'state'>;
  rooms: Pick<ChatRoomService, 'get'>;
  context: Pick<RoomContextQueries, 'hasModelVisibleRow'>;
}

let advanceRoundAccessor: (() => ChatAdvanceRoundService) | null = null;
let roomOptionsAccessor: (() => RoomOptionsService) | null = null;
let roomViewDepsAccessor: (() => RoomViewDeps) | null = null;
let seatChangeAccessor: (() => SeatChangeService) | null = null;
let narrationAccessor: (() => NarrationService) | null = null;
let autoRunDepsAccessor: (() => AutoRunHandlerDeps) | null = null;

export function setChatAdvanceRoundServiceAccessor(fn: () => ChatAdvanceRoundService): void {
  advanceRoundAccessor = fn;
}

export function setRoomOptionsServiceAccessor(fn: () => RoomOptionsService): void {
  roomOptionsAccessor = fn;
}

export function setRoomViewDepsAccessor(fn: () => RoomViewDeps): void {
  roomViewDepsAccessor = fn;
}

export function setSeatChangeServiceAccessor(fn: () => SeatChangeService): void {
  seatChangeAccessor = fn;
}

export function setNarrationServiceAccessor(fn: () => NarrationService): void {
  narrationAccessor = fn;
}

export function setAutoRunDepsAccessor(fn: () => AutoRunHandlerDeps): void {
  autoRunDepsAccessor = fn;
}

function getAdvanceRoundService(): ChatAdvanceRoundService {
  if (!advanceRoundAccessor) {
    throw new Error('room-control handler: advance-round service not initialized');
  }
  return advanceRoundAccessor();
}

function getRoomOptionsService(): RoomOptionsService {
  if (!roomOptionsAccessor) {
    throw new Error('room-control handler: room options service not initialized');
  }
  return roomOptionsAccessor();
}

function getRoomViewDeps(): RoomViewDeps {
  if (!roomViewDepsAccessor) {
    throw new Error('room-control handler: room view deps not initialized');
  }
  return roomViewDepsAccessor();
}

function getSeatChangeService(): SeatChangeService {
  if (!seatChangeAccessor) {
    throw new Error('room-control handler: seat change service not initialized');
  }
  return seatChangeAccessor();
}

function getNarrationService(): NarrationService {
  if (!narrationAccessor) {
    throw new Error('room-control handler: narration service not initialized');
  }
  return narrationAccessor();
}

function getAutoRunDeps(): AutoRunHandlerDeps {
  if (!autoRunDepsAccessor) {
    throw new Error('room-control handler: auto-run deps not initialized');
  }
  return autoRunDepsAccessor();
}

/**
 * Enriches a stored `ChatRoomRecord` with runtime seat, options and game owner
 * fields for IPC responses (`room:list`, `room:create`, `room:archive`, `room:ensure-default`).
 * If a room is missing its seat row (`room_seat_missing`), only that room is
 * flagged with `seatError: 'room_seat_missing'` and `userSeat: null` without
 * mutating the database (spec 2026-12-10 §6-1).
 */
export function buildRoomView(record: ChatRoomRecord): ChatRoom {
  const deps = getRoomViewDeps();
  const options = deps.options.getOptions(record.id);
  let userSeat: RoomSeat | null;
  let seatError: 'room_seat_missing' | null = null;
  try {
    userSeat = deps.seats.getEffectiveSeat(record.id, USER_SEAT_HOLDER);
  } catch (error) {
    if (error instanceof RoomSeatError && error.code === 'room_seat_missing') {
      userSeat = null;
      seatError = 'room_seat_missing';
    } else {
      throw error;
    }
  }
  const gameOwner = deps.roundTrigger.gameOwnerOf(record.id);
  return { ...record, userSeat, options, gameOwner, seatError };
}

/** chat:advance-round */
export function handleChatAdvanceRound(
  data: IpcRequest<'chat:advance-round'>,
): IpcResponse<'chat:advance-round'> {
  return getAdvanceRoundService().advance(data.channelId);
}

/** room:update-options */
export function handleRoomUpdateOptions(
  data: IpcRequest<'room:update-options'>,
): IpcResponse<'room:update-options'> {
  const { options } = getRoomOptionsService().updateOptions(data.channelId, {
    whisperVisibility: data.whisperVisibility,
    progressionMode: data.progressionMode,
    autoRoundLimit: data.autoRoundLimit,
  });
  return { options };
}

/** room:set-user-seat */
export function handleRoomSetUserSeat(
  data: IpcRequest<'room:set-user-seat'>,
): IpcResponse<'room:set-user-seat'> {
  return getSeatChangeService().setSeat(data.channelId, USER_SEAT_HOLDER, data.seat);
}

/** room:post-narration */
export function handleRoomPostNarration(
  data: IpcRequest<'room:post-narration'>,
): IpcResponse<'room:post-narration'> {
  return getNarrationService().post(data.channelId, data.text);
}

/** room:auto-run-start */
export function handleRoomAutoRunStart(
  data: IpcRequest<'room:auto-run-start'>,
): IpcResponse<'room:auto-run-start'> {
  return { state: getAutoRunDeps().runner.start(data.channelId) };
}

/** room:auto-run-pause */
export function handleRoomAutoRunPause(
  data: IpcRequest<'room:auto-run-pause'>,
): IpcResponse<'room:auto-run-pause'> {
  return { state: getAutoRunDeps().runner.pause(data.channelId) };
}

/** room:get-auto-run */
export function handleRoomGetAutoRun(
  data: IpcRequest<'room:get-auto-run'>,
): IpcResponse<'room:get-auto-run'> {
  const deps = getAutoRunDeps();
  if (!deps.rooms.get(data.channelId)) {
    throw new RoomControlRejectedError('room_not_found', data.channelId);
  }
  return {
    state: deps.runner.state(data.channelId),
    hasModelContext: deps.context.hasModelVisibleRow(data.channelId),
  };
}
