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
  setStatus: (status: DefaultRoomUiStatus) => void;
}

export const useDefaultRoomStore = create<DefaultRoomState>()((set) => ({
  status: 'idle',
  setStatus: (status) => set({ status }),
}));
