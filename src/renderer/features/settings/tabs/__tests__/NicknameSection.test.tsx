// @vitest-environment jsdom

/**
 * NicknameSection — settings "일반" › "내 이름" (spec 2026-10-22 user-nickname
 * 8-2): reading, the shared rule while typing, saving, the refusals and
 * "기본값으로".
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { i18next } from '../../../../i18n';
import { ThemeProvider } from '../../../../theme/theme-provider';
import { useUserProfileStore } from '../../../../stores/user-profile-store';
import { NicknameSection } from '../general/NicknameSection';
import type { UserNicknameState } from '../../../../../shared/user-profile-types';

type Routes = Record<string, (data: unknown) => unknown>;

function stubArena(routes: Routes): ReturnType<typeof vi.fn> {
  const invoke = vi.fn((channel: string, data: unknown) => {
    const handler = routes[channel];
    if (!handler) return Promise.reject(new Error(`no mock for channel ${channel}`));
    try {
      return Promise.resolve(handler(data));
    } catch (reason) {
      return Promise.reject(reason);
    }
  });
  vi.stubGlobal('arena', { platform: 'linux', invoke, onStream: () => () => undefined });
  return invoke;
}

const state = (nickname: string | null): UserNicknameState => ({ nickname, modelName: nickname ?? 'User' });

function input(): HTMLInputElement {
  return screen.getByTestId('settings-nickname-input') as HTMLInputElement;
}

function saveButton(): HTMLButtonElement {
  return screen.getByTestId('settings-nickname-save') as HTMLButtonElement;
}

function renderSection(): void {
  render(<ThemeProvider><NicknameSection /></ThemeProvider>);
}

beforeEach(() => { void i18next.changeLanguage('ko'); });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUserProfileStore.setState({ state: null, error: null, loading: false });
});

describe('NicknameSection — reading', () => {
  it('fills the field from user:get-nickname and offers "기본값으로" for a stored name', async () => {
    const invoke = stubArena({ 'user:get-nickname': () => state('Mina') });
    renderSection();
    await waitFor(() => expect(input().value).toBe('Mina'));
    expect(invoke).toHaveBeenCalledWith('user:get-nickname', undefined);
    expect(input().disabled).toBe(false);
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByTestId('settings-nickname-reset')).toBeTruthy();
    expect(screen.getByTestId('settings-nickname').textContent)
      .toContain('비워 두면 AI 에게 User 로 보여요');
  });

  it('leaves the field empty with no reset while no nickname is chosen', async () => {
    stubArena({ 'user:get-nickname': () => state(null) });
    renderSection();
    await waitFor(() => expect(input().disabled).toBe(false));
    expect(input().value).toBe('');
    expect(screen.queryByTestId('settings-nickname-reset')).toBeNull();
    expect(screen.queryByTestId('settings-nickname-problem')).toBeNull();
  });

  it('shows a failed read with its cause and still lets a broken stored name be replaced (QA H1)', async () => {
    const invoke = stubArena({
      'user:get-nickname': () => { throw new Error('userNickname is not a valid nickname'); },
      'user:set-nickname': () => state('Mina'),
    });
    renderSection();
    const failure = await screen.findByTestId('settings-nickname-load-error');
    expect(failure.textContent).toBe('내 이름을 불러오지 못했어요: userNickname is not a valid nickname');
    expect(input().disabled).toBe(false);
    expect(input().value).toBe('');
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByTestId('settings-nickname-reset')).toBeTruthy();
    fireEvent.change(input(), { target: { value: 'Mina' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('user:set-nickname', { nickname: 'Mina' }));
    await screen.findByTestId('settings-nickname-saved');
    expect(screen.queryByTestId('settings-nickname-load-error')).toBeNull();
  });

  it('can clear a broken stored name back to the default after a failed read', async () => {
    const invoke = stubArena({
      'user:get-nickname': () => { throw new Error('userNickname is not a valid nickname'); },
      'user:set-nickname': () => state(null),
    });
    renderSection();
    await screen.findByTestId('settings-nickname-load-error');
    fireEvent.click(screen.getByTestId('settings-nickname-reset'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('user:set-nickname', { nickname: null }));
  });
});

describe('NicknameSection — typing', () => {
  it.each([
    ['a'.repeat(33), '32자까지 쓸 수 있어요'],
    ['Mi‮na', '줄바꿈 같은 특수 제어 문자는 쓸 수 없어요'],
  ])('blocks %j with the rule sentence', async (typed, text) => {
    stubArena({ 'user:get-nickname': () => state(null) });
    renderSection();
    await waitFor(() => expect(input().disabled).toBe(false));
    fireEvent.change(input(), { target: { value: typed } });
    expect(screen.getByTestId('settings-nickname-problem').textContent).toBe(text);
    expect(saveButton().disabled).toBe(true);
  });

  it('counts code points, so 32 Korean characters are allowed', async () => {
    stubArena({ 'user:get-nickname': () => state(null) });
    renderSection();
    await waitFor(() => expect(input().disabled).toBe(false));
    fireEvent.change(input(), { target: { value: '가'.repeat(32) } });
    expect(screen.queryByTestId('settings-nickname-problem')).toBeNull();
    expect(saveButton().disabled).toBe(false);
  });

  it('treats an empty field as no error but keeps saving off', async () => {
    stubArena({ 'user:get-nickname': () => state('Mina') });
    renderSection();
    await waitFor(() => expect(input().value).toBe('Mina'));
    fireEvent.change(input(), { target: { value: '   ' } });
    expect(screen.queryByTestId('settings-nickname-problem')).toBeNull();
    expect(saveButton().disabled).toBe(true);
  });
});

describe('NicknameSection — saving', () => {
  it('saves the trimmed name on Enter, updates the shared state and says it saved', async () => {
    const invoke = stubArena({
      'user:get-nickname': () => state(null),
      'user:set-nickname': (data) => state((data as { nickname: string }).nickname),
    });
    renderSection();
    await waitFor(() => expect(input().disabled).toBe(false));
    fireEvent.change(input(), { target: { value: '  Mina ' } });
    fireEvent.submit(input().form!);
    expect((await screen.findByTestId('settings-nickname-saved')).textContent).toBe('저장했어요');
    expect(invoke).toHaveBeenCalledWith('user:set-nickname', { nickname: 'Mina' });
    expect(useUserProfileStore.getState().state).toEqual(state('Mina'));
    expect(input().value).toBe('Mina');
    expect(screen.getByTestId('settings-nickname-reset')).toBeTruthy();
  });

  it('reads the user-name-in-use refusal as its own sentence and keeps the stored name', async () => {
    stubArena({
      'user:get-nickname': () => state(null),
      'user:set-nickname': () => {
        throw new Error("Error invoking remote method 'user:set-nickname': Error: {cause:user-name-in-use} name is used by an AI");
      },
    });
    renderSection();
    await waitFor(() => expect(input().disabled).toBe(false));
    fireEvent.change(input(), { target: { value: 'Alpha' } });
    fireEvent.click(saveButton());
    expect((await screen.findByTestId('settings-nickname-save-error')).textContent)
      .toBe('AI 가 이미 쓰는 이름이에요. 다른 이름을 골라 주세요.');
    expect(useUserProfileStore.getState().state).toEqual(state(null));
    expect(input().value).toBe('Alpha');
    expect(screen.queryByTestId('settings-nickname-saved')).toBeNull();
  });

  it('shows any other failure with main\'s message', async () => {
    stubArena({
      'user:get-nickname': () => state(null),
      'user:set-nickname': () => { throw new Error("Error invoking remote method 'user:set-nickname': Error: disk full"); },
    });
    renderSection();
    await waitFor(() => expect(input().disabled).toBe(false));
    fireEvent.change(input(), { target: { value: 'Mina' } });
    fireEvent.click(saveButton());
    expect((await screen.findByTestId('settings-nickname-save-error')).textContent).toBe('저장하지 못했어요: disk full');
  });

  it('clears the name with "기본값으로"', async () => {
    const invoke = stubArena({
      'user:get-nickname': () => state('Mina'),
      'user:set-nickname': () => state(null),
    });
    renderSection();
    fireEvent.click(await screen.findByTestId('settings-nickname-reset'));
    await screen.findByTestId('settings-nickname-saved');
    expect(invoke).toHaveBeenCalledWith('user:set-nickname', { nickname: null });
    expect(input().value).toBe('');
    expect(screen.queryByTestId('settings-nickname-reset')).toBeNull();
    expect(useUserProfileStore.getState().state).toEqual(state(null));
  });
});
