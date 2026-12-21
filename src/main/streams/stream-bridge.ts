/** Validated Main → Renderer event bridge for live chat services. */
import type { EventEmitter } from 'node:events';
import type { Message as ChannelMessage, MessageViewer } from '../../shared/message-types';
import {
  CHAT_ACTIVITY_PHASES,
  LIVE_STREAM_EVENTS,
  type StreamChatActivityPayload,
  type StreamChatRoundPayload,
  type StreamEvent,
  type StreamEventType,
  type StreamChannelMessagePayload,
  type StreamMemberStatusChangedPayload,
  type StreamNotificationPayload,
  type StreamNotificationClickedPayload,
  type StreamNotificationPrefsChangedPayload,
  type StreamRoomAutoRunPayload,
  type StreamRoomGameOwnerChangedPayload,
  type StreamRoomOptionsChangedPayload,
  type StreamRoomSeatChangedPayload,
  type StreamRoomViewerChangedPayload,
} from '../../shared/stream-events';
import { AUTO_RUN_EVENT } from '../channels/auto-round-runner';
import { GAME_OWNER_CHANGED_EVENT, type RoundTriggerRegistry } from '../channels/round-trigger';
import type { ScreenViewerResolver } from '../channels/screen-viewer';
import { tryGetLogger } from '../log/logger-accessor';
import {
  isRoomAutoRunPayload,
  isRoomGameOwnerChangedPayload,
  isRoomOptionsChangedPayload,
  isRoomSeatChangedPayload,
  isRoomViewerChangedPayload,
} from './stream-shape-checks';
import { filterChannelMessageForScreen, shouldEmitActivity } from './stream-visibility-filter';

export type StreamOutboundListener = (event: StreamEvent) => void;
export const STREAM_FAILURE_THRESHOLD = 5;
export const STREAM_COOLDOWN_MS = 30_000;
const UNKNOWN_TYPE_BUCKET = '__unknown__';
const KNOWN_EVENT_TYPES: ReadonlySet<string> = new Set(LIVE_STREAM_EVENTS);

export interface StreamBridgeServices {
  screenViewers: Pick<ScreenViewerResolver, 'resolveScreenViewer'>;
  messages?: EventEmitter;
  notifications?: EventEmitter;
  members?: EventEmitter;
  roomSeats?: EventEmitter;
  roomOptions?: EventEmitter;
  chatRooms?: EventEmitter;
  roundTrigger?: Pick<RoundTriggerRegistry, 'on' | 'off'>;
  autoRoundRunner?: EventEmitter;
  /**
   * The chat responder: its writing-indicator events become
   * `stream:chat-activity` (spec 2026-10-01 F5) and its round events
   * `stream:chat-round` (QA M1). Event names are passed in so this module
   * does not import the responder.
   */
  chatResponder?: { source: EventEmitter; activityEvent: string; roundEvent: string };
}

interface FailureState {
  count: number;
  until: number;
}

export class StreamBridge {
  private readonly outbound: StreamOutboundListener[] = [];
  private readonly failures = new Map<string, FailureState>();
  private screenViewers: Pick<ScreenViewerResolver, 'resolveScreenViewer'> | null = null;

  onOutbound(fn: StreamOutboundListener): () => void {
    this.outbound.push(fn);
    return () => {
      const index = this.outbound.indexOf(fn);
      if (index >= 0) this.outbound.splice(index, 1);
    };
  }

  emit(event: StreamEvent | unknown): boolean {
    if (!this.isShapeValid(event)) {
      const bucket = this.extractTypeBucket(event);
      this.recordFailure(bucket);
      console.warn('[rolestra.stream-bridge] dropped invalid event', { bucket });
      return false;
    }

    if (this.isCoolingDown(event.type)) return false;
    this.failures.delete(event.type);
    for (const fn of this.outbound) {
      try {
        fn(event);
      } catch (err) {
        console.warn('[rolestra.stream-bridge] outbound listener threw:', {
          type: event.type,
          name: err instanceof Error ? err.name : undefined,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return true;
  }

  connect(services: StreamBridgeServices): void {
    this.screenViewers = services.screenViewers;
    services.messages?.on('message', (message: unknown) => {
      this.emitVisibleChannelMessage(message);
    });
    services.notifications?.on('clicked', (payload: unknown) => {
      this.emit({
        type: 'stream:notification-clicked',
        payload: payload as StreamNotificationClickedPayload,
      });
    });
    services.members?.on('status-changed', (payload: unknown) => {
      this.emit({
        type: 'stream:member-status-changed',
        payload: payload as StreamMemberStatusChangedPayload,
      });
    });
    services.roomSeats?.on('seat-changed', (payload: unknown) => {
      this.emit({
        type: 'stream:room-seat-changed',
        payload: payload as StreamRoomSeatChangedPayload,
      });
    });
    services.roomOptions?.on('options-changed', (payload: unknown) => {
      if (this.isObject(payload)) {
        const record = payload as { channelId?: unknown; options?: unknown };
        this.emit({
          type: 'stream:room-options-changed',
          payload: {
            channelId: record.channelId,
            options: record.options,
          } as StreamRoomOptionsChangedPayload,
        });
      } else {
        this.emit({ type: 'stream:room-options-changed', payload });
      }
    });
    services.roomOptions?.on('viewer-changed', (payload: unknown) => {
      this.emit({
        type: 'stream:room-viewer-changed',
        payload: payload as StreamRoomViewerChangedPayload,
      });
    });
    services.chatRooms?.on('viewer-changed', (payload: unknown) => {
      this.emit({
        type: 'stream:room-viewer-changed',
        payload: payload as StreamRoomViewerChangedPayload,
      });
    });
    services.roundTrigger?.on(GAME_OWNER_CHANGED_EVENT, (payload: unknown) => {
      this.emit({
        type: 'stream:room-game-owner-changed',
        payload: payload as StreamRoomGameOwnerChangedPayload,
      });
    });
    services.autoRoundRunner?.on(AUTO_RUN_EVENT, (payload: unknown) => {
      this.emit({
        type: 'stream:room-auto-run',
        payload: payload as StreamRoomAutoRunPayload,
      });
    });
    const responder = services.chatResponder;
    responder?.source.on(responder.activityEvent, (payload: unknown) => {
      if (!this.isShapeValid({ type: 'stream:chat-activity', payload })) {
        this.emit({ type: 'stream:chat-activity', payload });
        return;
      }
      const valid = payload as StreamChatActivityPayload;
      const viewer = this.resolveScreenViewerSafely(valid.channelId, 'chat-activity');
      if (!viewer || !shouldEmitActivity(viewer, valid)) return;
      this.emit({ type: 'stream:chat-activity', payload: valid });
    });
    responder?.source.on(responder.roundEvent, (payload: unknown) => {
      this.emit({ type: 'stream:chat-round', payload: payload as StreamChatRoundPayload });
    });
  }

  emitChannelMessage(payload: StreamChannelMessagePayload): void {
    this.emitVisibleChannelMessage(payload.message);
  }

  private emitVisibleChannelMessage(message: unknown): void {
    if (!this.isObject(message)) {
      this.emit({ type: 'stream:channel-message', payload: { message } });
      return;
    }
    const candidate = message as ChannelMessage;
    if (typeof candidate.channelId !== 'string' || candidate.channelId.length === 0) {
      this.emit({ type: 'stream:channel-message', payload: { message } });
      return;
    }
    const viewer = this.resolveScreenViewerSafely(candidate.channelId, 'channel-message');
    if (!viewer) return;
    const filtered = filterChannelMessageForScreen(viewer, candidate);
    if (!filtered) return;
    this.emit({ type: 'stream:channel-message', payload: { message: filtered } });
  }

  private resolveScreenViewerSafely(channelId: string, source: string): MessageViewer | null {
    if (!this.screenViewers) {
      tryGetLogger()?.warn({
        component: 'stream-bridge',
        action: 'drop-unwired-screen-viewer',
        result: 'failure',
        metadata: { channelId, source },
      });
      return null;
    }
    try {
      return this.screenViewers.resolveScreenViewer(channelId);
    } catch (error) {
      tryGetLogger()?.warn({
        component: 'stream-bridge',
        action: 'drop-unresolved-screen-viewer',
        result: 'failure',
        metadata: {
          channelId,
          source,
          error: error instanceof Error ? error.message : String(error),
        },
      });
      return null;
    }
  }

  emitMemberStatusChanged(payload: StreamMemberStatusChangedPayload): void {
    this.emit({ type: 'stream:member-status-changed', payload });
  }

  emitNotification(payload: StreamNotificationPayload): void {
    this.emit({ type: 'stream:notification', payload });
  }

  emitNotificationPrefsChanged(payload: StreamNotificationPrefsChangedPayload): void {
    this.emit({ type: 'stream:notification-prefs-changed', payload });
  }

  isCoolingDown(type: StreamEventType): boolean {
    const state = this.failures.get(type);
    if (!state || state.until === 0) return false;
    if (Date.now() < state.until) return true;
    this.failures.delete(type);
    return false;
  }

  resetCooldown(type?: StreamEventType): void {
    if (type === undefined) this.failures.clear();
    else this.failures.delete(type);
  }

  private isShapeValid(event: unknown): event is StreamEvent {
    if (event === null || typeof event !== 'object') return false;
    const candidate = event as { type?: unknown; payload?: unknown };
    if (typeof candidate.type !== 'string' || !KNOWN_EVENT_TYPES.has(candidate.type)) {
      return false;
    }
    if (candidate.payload === null || typeof candidate.payload !== 'object') {
      return false;
    }
    const payload = candidate.payload as Record<string, unknown>;
    switch (candidate.type) {
      case 'stream:channel-message':
        return this.isObject(payload.message);
      case 'stream:member-status-changed':
        return typeof payload.providerId === 'string'
          && this.isObject(payload.member)
          && typeof payload.status === 'string'
          && typeof payload.cause === 'string';
      case 'stream:notification':
        return typeof payload.id === 'string'
          && typeof payload.kind === 'string'
          && typeof payload.title === 'string'
          && typeof payload.body === 'string';
      case 'stream:notification-clicked':
        return typeof payload.id === 'string'
          && typeof payload.kind === 'string';
      case 'stream:notification-prefs-changed':
        return this.isObject(payload.prefs);
      case 'stream:chat-activity':
        return typeof payload.channelId === 'string'
          && typeof payload.providerId === 'string'
          && typeof payload.callId === 'string'
          && (CHAT_ACTIVITY_PHASES as readonly unknown[]).includes(payload.phase)
          && (payload.kind === 'turn' || payload.kind === 'user_whisper'
            || (payload.kind === 'whisper' && typeof payload.peerProviderId === 'string'));
      case 'stream:chat-round':
        return typeof payload.channelId === 'string' && typeof payload.active === 'boolean';
      case 'stream:room-seat-changed':
        return isRoomSeatChangedPayload(payload);
      case 'stream:room-viewer-changed':
        return isRoomViewerChangedPayload(payload);
      case 'stream:room-options-changed':
        return isRoomOptionsChangedPayload(payload);
      case 'stream:room-auto-run':
        return isRoomAutoRunPayload(payload);
      case 'stream:room-game-owner-changed':
        return isRoomGameOwnerChangedPayload(payload);
      default:
        return false;
    }
  }

  private isObject(value: unknown): boolean {
    return value !== null && typeof value === 'object';
  }

  private extractTypeBucket(event: unknown): string {
    if (event && typeof event === 'object') {
      const type = (event as { type?: unknown }).type;
      if (typeof type === 'string') return type;
    }
    return UNKNOWN_TYPE_BUCKET;
  }

  private recordFailure(bucket: string): void {
    const state = this.failures.get(bucket) ?? { count: 0, until: 0 };
    state.count += 1;
    if (state.count >= STREAM_FAILURE_THRESHOLD) {
      state.until = Date.now() + STREAM_COOLDOWN_MS;
      state.count = 0;
    }
    this.failures.set(bucket, state);
  }
}
