/**
 * The user's nickname as main reports it (spec 2026-10-22 user-nickname 8-3).
 *
 * Not persisted: the source of truth is main's settings file. `App.tsx`
 * loads it once at startup and the settings "내 이름" field loads it again
 * when it opens; the only place that changes the name is that field, whose
 * `save()` answer replaces the state, so the member panel, the retro log and
 * the vote row follow without an app restart.
 *
 * A failed read sets `error` with its cause and keeps `state` empty — the
 * screen shows the failure, never a made-up name. The default `User` only
 * ever comes from main (`modelName` while no nickname is stored).
 */
import { create } from 'zustand';

import { invoke } from '../ipc/invoke';
import type { UserNicknameState } from '../../shared/user-profile-types';

export interface UserProfileStoreState {
  /** The last state main answered; null until the first successful read. */
  state: UserNicknameState | null;
  /** Cause of the last failed read; cleared by a successful read or save. */
  error: string | null;
  /** True while a read is in flight. */
  loading: boolean;
  /** Reads `user:get-nickname`. A failure is stored in `error`, not thrown. */
  load: () => Promise<void>;
  /** Saves (or clears with `null`) via `user:set-nickname`; rejects with main's error. */
  save: (nickname: string | null) => Promise<UserNicknameState>;
}

function causeOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/** Bumped by each read and each successful save so an older answer never overwrites a newer one. */
let requestSeq = 0;

export const useUserProfileStore = create<UserProfileStoreState>()((set) => ({
  state: null,
  error: null,
  loading: false,
  load: async () => {
    const seq = ++requestSeq;
    set({ loading: true });
    try {
      const state = await invoke('user:get-nickname', undefined);
      if (seq === requestSeq) set({ state, error: null, loading: false });
    } catch (reason) {
      if (seq === requestSeq) set({ state: null, error: causeOf(reason), loading: false });
    }
  },
  save: async (nickname) => {
    const state = await invoke('user:set-nickname', { nickname });
    // A read that started before this answer is older than it: ignore that read.
    requestSeq += 1;
    set({ state, error: null, loading: false });
    return state;
  },
}));
