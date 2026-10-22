/**
 * Reads and saves the user's nickname (spec 2026-10-22 user-nickname 4-1,
 * 4-5, §5). The nickname lives in the settings file (`userNickname`); this
 * service is its only writer, because a save must pass the name collision
 * check first. `config:update-settings` cannot write the key.
 *
 * Main handles IPC requests one at a time, synchronously, so a nickname save
 * (settings copy and file updated together) and an AI name check never
 * interleave: a request that arrives right after another sees its result.
 *
 * A save touches nothing else. Each CLI session learns about a new name at
 * its next turn (`chat-session-coordinator.ts`, spec 6-2).
 */
import type { IpcCausedError } from '../../shared/ipc-error';
import { validateUserNickname, type UserNicknameState } from '../../shared/user-profile-types';
import type { ConfigServiceImpl } from '../config/config-service';
import { InvalidUserNicknameSettingError, modelUserNameOf, readStoredUserNickname } from './model-user-name';
import { assertUserNameFree } from './user-name-collision';

/** Main's own re-check of a nickname refused it (the IPC schema normally catches this first). */
export class InvalidUserNicknameError extends Error implements IpcCausedError {
  readonly ipcCause = 'invalid-user-nickname' as const;

  constructor(problem: string) {
    super(`Nickname refused: ${problem}`);
    this.name = 'InvalidUserNicknameError';
  }
}

export interface UserNicknameServiceDeps {
  config: Pick<ConfigServiceImpl, 'getSettings' | 'updateSettings'>;
  /** Every registered AI (`providerRegistry`). */
  providers: { listAll(): ReadonlyArray<{ displayName: string }> };
  /** Every room snapshot name, archived rooms and removed AIs included. */
  rooms: { listAllSnapshotNames(): string[] };
}

export class UserNicknameService {
  constructor(private readonly deps: UserNicknameServiceDeps) {}

  /** Throws `InvalidUserNicknameSettingError` when the stored value breaks the rule. */
  get(): UserNicknameState {
    return this.stateOf(readStoredUserNickname(this.deps.config));
  }

  /**
   * Trims and checks the value, refuses a model name an AI uses anywhere
   * (clearing included: it falls back to `User`), then saves. Saving the
   * stored value again writes nothing.
   */
  set(requested: string | null): UserNicknameState {
    let nickname: string | null = null;
    if (requested !== null) {
      const checked = validateUserNickname(requested);
      if (!checked.ok) throw new InvalidUserNicknameError(checked.problem);
      nickname = checked.value;
    }
    // A broken stored value does not block saving a valid one: that is how the user fixes it.
    let current: string | null | undefined;
    try {
      current = readStoredUserNickname(this.deps.config);
    } catch (error) {
      if (!(error instanceof InvalidUserNicknameSettingError)) throw error;
      current = undefined;
    }
    if (current === nickname) return this.stateOf(nickname);
    assertUserNameFree(modelUserNameOf(nickname), this.aiNames());
    this.deps.config.updateSettings({ userNickname: nickname });
    return this.stateOf(nickname);
  }

  private aiNames(): string[] {
    return [
      ...this.deps.providers.listAll().map((provider) => provider.displayName),
      ...this.deps.rooms.listAllSnapshotNames(),
    ];
  }

  private stateOf(nickname: string | null): UserNicknameState {
    return { nickname, modelName: modelUserNameOf(nickname) };
  }
}
