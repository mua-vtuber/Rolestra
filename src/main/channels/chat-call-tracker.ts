/**
 * Per-channel bookkeeping of live provider calls (spec 2026-10-18 8-4).
 *
 * One room can run a round turn and several user-whisper reply calls at the
 * same time, so a channel keeps a set of abort controllers and a map of calls
 * by `callId` instead of one of each. Closing, pausing or shutting down cuts
 * every call of the channel (or of all channels) at once, and the writing
 * indicator ends with one `idle` per call that was still listed.
 */
import type { ChatTurnCall } from './chat-room-turns';

/** One provider call as the writing indicator reports it. */
export interface TrackedChatCall {
  callId: string;
  turn: ChatTurnCall;
}

interface TrackedController {
  controller: AbortController;
  stoppable: boolean;
  started: boolean;
}

export class ChatCallTracker {
  /** Calls whose `queued` or `writing` went out and whose `idle` is still due. */
  private readonly activeByChannel = new Map<string, Map<string, TrackedChatCall>>();
  private readonly controllersByChannel = new Map<string, Map<AbortController, TrackedController>>();

  markActive(channelId: string, call: TrackedChatCall): void {
    let calls = this.activeByChannel.get(channelId);
    if (!calls) {
      calls = new Map();
      this.activeByChannel.set(channelId, calls);
    }
    calls.set(call.callId, call);
  }

  /** Removes the call; returns it when it was still listed (its idle is then due). */
  release(channelId: string, callId: string): TrackedChatCall | undefined {
    const calls = this.activeByChannel.get(channelId);
    const call = calls?.get(callId);
    if (!calls || !call) return undefined;
    calls.delete(callId);
    if (calls.size === 0) this.activeByChannel.delete(channelId);
    return call;
  }

  /** Removes and returns every listed call of the channel (room close / pause). */
  releaseChannel(channelId: string): TrackedChatCall[] {
    const calls = this.activeByChannel.get(channelId);
    this.activeByChannel.delete(channelId);
    return calls ? [...calls.values()] : [];
  }

  addController(channelId: string, controller: AbortController, options?: { stoppable?: boolean }): void {
    let controllers = this.controllersByChannel.get(channelId);
    if (!controllers) {
      controllers = new Map();
      this.controllersByChannel.set(channelId, controllers);
    }
    controllers.set(controller, {
      controller,
      stoppable: options?.stoppable ?? false,
      started: false,
    });
  }

  markStarted(channelId: string, controller: AbortController): void {
    const entry = this.controllersByChannel.get(channelId)?.get(controller);
    if (entry) entry.started = true;
  }

  removeController(channelId: string, controller: AbortController): void {
    const controllers = this.controllersByChannel.get(channelId);
    if (!controllers) return;
    controllers.delete(controller);
    if (controllers.size === 0) this.controllersByChannel.delete(channelId);
  }

  /**
   * Aborts only stoppable calls that have NOT started execution yet (e.g.
   * queued on the shared CLI queue, plan D-12). In-flight calls keep running.
   */
  abortUnstarted(channelId: string, reason: unknown): void {
    for (const entry of this.controllersByChannel.get(channelId)?.values() ?? []) {
      if (entry.stoppable && !entry.started) {
        entry.controller.abort(reason);
      }
    }
  }

  /**
   * Aborts every running call of one channel. The controllers stay listed
   * until their own call removes them on its way out.
   */
  abortChannel(channelId: string): void {
    for (const controller of this.controllersByChannel.get(channelId)?.keys() ?? []) controller.abort();
  }

  abortAll(): void {
    for (const controllers of this.controllersByChannel.values()) {
      for (const controller of controllers.keys()) controller.abort();
    }
  }
}
