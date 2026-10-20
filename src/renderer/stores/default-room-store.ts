/**
 * Default-room provisioning status (spec 2026-10-20 4-5). Ephemeral UI state:
 * the App shows a band for `restore_incomplete` / `failed` and the empty
 * thread explains `no_providers`. Not persisted — every chat-view open asks
 * main again.
 */
import { create } from 'zustand';

export type DefaultRoomUiStatus =
  | 'idle'
  | 'pending'
  | 'created'
  | 'already_provisioned'
  | 'no_providers'
  | 'restore_incomplete'
  | 'failed';

export interface DefaultRoomState {
  status: DefaultRoomUiStatus;
  /** Cause of the `failed` status (set only together with it); null for every other status. */
  failureMessage: string | null;
  /** Sets a non-failure status and clears any previous failure cause. */
  setStatus: (status: Exclude<DefaultRoomUiStatus, 'failed'>) => void;
  /** Records a failed request together with its cause. */
  setFailed: (message: string) => void;
}

export const useDefaultRoomStore = create<DefaultRoomState>()((set) => ({
  status: 'idle',
  failureMessage: null,
  setStatus: (status) => set({ status, failureMessage: null }),
  setFailed: (message) => set({ status: 'failed', failureMessage: message }),
}));
