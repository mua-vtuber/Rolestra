// @vitest-environment jsdom

/**
 * user-profile-store (spec 2026-10-22 user-nickname 8-3): the nickname main
 * reports, a failed read kept as an error (never a made-up name), and a save
 * answer that wins over an older read.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useUserProfileStore } from '../user-profile-store';
import type { UserNicknameState } from '../../../shared/user-profile-types';

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function stubInvoke(impl: (channel: string, data: unknown) => Promise<unknown>): ReturnType<typeof vi.fn> {
  const invoke = vi.fn(impl);
  vi.stubGlobal('arena', { platform: 'linux', invoke });
  return invoke;
}

afterEach(() => {
  vi.unstubAllGlobals();
  useUserProfileStore.setState({ state: null, error: null, loading: false });
});

describe('useUserProfileStore', () => {
  it('stores what user:get-nickname answers', async () => {
    const invoke = stubInvoke(async () => ({ nickname: 'Mina', modelName: 'Mina' }));
    await useUserProfileStore.getState().load();
    expect(invoke).toHaveBeenCalledWith('user:get-nickname', undefined);
    expect(useUserProfileStore.getState()).toMatchObject({
      state: { nickname: 'Mina', modelName: 'Mina' }, error: null, loading: false,
    });
  });

  it('keeps a failed read as an error with its cause and no name', async () => {
    useUserProfileStore.setState({ state: { nickname: 'Old', modelName: 'Old' } });
    stubInvoke(async () => { throw new Error('userNickname is invalid'); });
    await useUserProfileStore.getState().load();
    expect(useUserProfileStore.getState()).toMatchObject({
      state: null, error: 'userNickname is invalid', loading: false,
    });
  });

  it('replaces the state with the save answer and clears an earlier read failure', async () => {
    useUserProfileStore.setState({ state: null, error: 'earlier failure' });
    const invoke = stubInvoke(async () => ({ nickname: 'Rin', modelName: 'Rin' }));
    await expect(useUserProfileStore.getState().save('Rin')).resolves.toEqual({ nickname: 'Rin', modelName: 'Rin' });
    expect(invoke).toHaveBeenCalledWith('user:set-nickname', { nickname: 'Rin' });
    expect(useUserProfileStore.getState()).toMatchObject({ state: { nickname: 'Rin', modelName: 'Rin' }, error: null });
  });

  it('rejects a refused save and leaves the stored state alone', async () => {
    useUserProfileStore.setState({ state: { nickname: null, modelName: 'User' } });
    stubInvoke(async () => { throw new Error('{cause:user-name-in-use} taken'); });
    await expect(useUserProfileStore.getState().save('Alpha')).rejects.toThrow('user-name-in-use');
    expect(useUserProfileStore.getState().state).toEqual({ nickname: null, modelName: 'User' });
  });

  it('ignores a read that started before a later save answered', async () => {
    const read = deferred<UserNicknameState>();
    stubInvoke((channel) => channel === 'user:get-nickname'
      ? read.promise : Promise.resolve({ nickname: 'Rin', modelName: 'Rin' }));
    const loading = useUserProfileStore.getState().load();
    await useUserProfileStore.getState().save('Rin');
    read.resolve({ nickname: 'Mina', modelName: 'Mina' });
    await loading;
    expect(useUserProfileStore.getState()).toMatchObject({ state: { nickname: 'Rin', modelName: 'Rin' }, loading: false });
  });
});
