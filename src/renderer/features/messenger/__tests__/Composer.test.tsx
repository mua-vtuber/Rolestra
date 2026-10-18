// @vitest-environment jsdom

/**
 * Composer (spec 2026-10-01-messenger-redesign.md R3-7) — bubbles / log
 * layout, message:append wire, readOnly branch, Enter/Shift+Enter, the send
 * button, and input kept on a failed send.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Composer } from '../Composer';
import { i18next } from '../../../i18n';
import { useWhisperDraftStore } from '../../../stores/whisper-draft-store';
import { ThemeProvider } from '../../../theme/theme-provider';
import {
  DEFAULT_MODE,
  DEFAULT_THEME,
  useThemeStore,
} from '../../../theme/theme-store';
import type { ThemeKey } from '../../../theme/theme-tokens';
import type { WhisperCandidate, WhisperCandidatesState } from '../whisper-input';
import type { Message } from '../../../../shared/message-types';

function makeAppendResult(content: string): { message: Message } {
  return {
    message: {
      id: 'm-new',
      channelId: 'c-plan',
      meetingId: null,
      authorId: 'user',
      authorKind: 'user',
      role: 'user',
      content,
      meta: null,
      createdAt: 1_700_000_000_000,
    },
  };
}

interface BridgeHandlers {
  initialMessages?: Message[];
  onAppend?: (payload: { channelId: string; content: string }) => void;
  appendShouldFail?: boolean;
  onSendWhisper?: (payload: { channelId: string; recipientProviderId: string; content: string }) => void;
  sendWhisperError?: Error;
}

function stubBridge(
  handlers: BridgeHandlers = {},
): ReturnType<typeof vi.fn> {
  const initial = handlers.initialMessages ?? [];
  const invoke = vi.fn(async (channel: string, data: unknown) => {
    if (channel === 'message:list-by-channel') {
      return { messages: initial };
    }
    if (channel === 'message:append') {
      const payload = data as { channelId: string; content: string };
      handlers.onAppend?.(payload);
      if (handlers.appendShouldFail) {
        throw new Error('boom');
      }
      return makeAppendResult(payload.content);
    }
    if (channel === 'chat:send-whisper') {
      const payload = data as { channelId: string; recipientProviderId: string; content: string };
      handlers.onSendWhisper?.(payload);
      if (handlers.sendWhisperError) throw handlers.sendWhisperError;
      return { message: { ...makeAppendResult(payload.content).message, id: 'w-new', channelId: payload.channelId,
        visibility: 'whisper' } };
    }
    throw new Error(`no mock for channel ${channel}`);
  });
  vi.stubGlobal('arena', { platform: 'linux', invoke });
  return invoke;
}

function renderWithTheme(
  themeKey: ThemeKey,
  ui: React.ReactElement,
): ReturnType<typeof render> {
  useThemeStore.setState({ themeKey, mode: 'light' });
  return render(<ThemeProvider>{ui}</ThemeProvider>);
}

beforeEach(() => {
  vi.unstubAllGlobals();
  useWhisperDraftStore.setState({ recipientByChannel: {}, textByChannel: {}, focusRequest: 0 });
  useThemeStore.setState({ themeKey: DEFAULT_THEME, mode: DEFAULT_MODE });
  void i18next.changeLanguage('ko');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useThemeStore.setState({ themeKey: DEFAULT_THEME, mode: DEFAULT_MODE });
});

describe('Composer — bubbles / log layout', () => {
  it('tactical: bubbles input with an icon send button and no prompt', async () => {
    stubBridge();
    renderWithTheme('tactical', <Composer channelId="c-plan" />);

    await waitFor(() =>
      expect(screen.getByTestId('composer').getAttribute('data-theme-variant')).toBe('tactical'),
    );
    expect(screen.getByTestId('composer').getAttribute('data-layout')).toBe('bubbles');
    expect(screen.queryByTestId('composer-prompt')).toBeNull();
    const send = screen.getByTestId('composer-send');
    expect(send.getAttribute('aria-label')).toBe('보내기');
    expect(send.textContent).toBe('');
    expect((screen.getByTestId('composer-textarea') as HTMLTextAreaElement).placeholder).toBe('메시지 보내기');
  });

  it('retro: log prompt and a [보내기] text button', async () => {
    stubBridge();
    renderWithTheme('retro', <Composer channelId="c-plan" />);

    await waitFor(() =>
      expect(screen.getByTestId('composer').getAttribute('data-theme-variant')).toBe('retro'),
    );
    expect(screen.getByTestId('composer').getAttribute('data-layout')).toBe('log');
    expect(screen.getByTestId('composer-prompt').textContent).toBe('나>');
    expect(screen.getByTestId('composer-send').textContent).toBe('[보내기]');
    expect((screen.getByTestId('composer-textarea') as HTMLTextAreaElement).placeholder)
      .toBe('메시지를 입력하고 Enter');
  });

  it('shows the actions slot next to the input in both layouts', async () => {
    stubBridge();
    renderWithTheme('retro', <Composer channelId="c-plan" actions={<button data-testid="slot-action" />} />);
    const row = await screen.findByTestId('composer-input-row');
    expect(row.contains(screen.getByTestId('slot-action'))).toBe(true);
  });
});

describe('Composer — readOnly branch', () => {
  it('readOnly=true → readonly badge rendered + textarea and send disabled', async () => {
    stubBridge();
    renderWithTheme(
      'tactical',
      <Composer channelId="c-plan" readOnly />,
    );

    await waitFor(() =>
      expect(screen.getByTestId('composer').getAttribute('data-readonly')).toBe('true'),
    );
    expect(screen.getByTestId('composer-readonly-badge')).toBeTruthy();
    const textarea = screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(true);
    expect((screen.getByTestId('composer-send') as HTMLButtonElement).disabled).toBe(true);
  });

  it('readOnly=false → no mention/command hints, textarea enabled', async () => {
    stubBridge();
    renderWithTheme('tactical', <Composer channelId="c-plan" />);

    await waitFor(() =>
      expect(screen.getByTestId('composer').getAttribute('data-readonly')).toBe('false'),
    );
    expect(screen.queryByTestId('composer-readonly-badge')).toBeNull();
    expect(screen.queryByTestId('composer-hints')).toBeNull();
    expect(screen.getByTestId('composer').textContent).not.toContain('멘션');
    const textarea = screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
  });
});

describe('Composer — keyboard handling + send wire', () => {
  it('Enter → invoke message:append with trimmed content + clear input + onSendSuccess', async () => {
    const onAppend = vi.fn();
    const invoke = stubBridge({ onAppend });
    const onSendSuccess = vi.fn();

    renderWithTheme(
      'tactical',
      <Composer channelId="c-plan" onSendSuccess={onSendSuccess} />,
    );

    const textarea = screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '  안녕하세요  ' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => expect(onSendSuccess).toHaveBeenCalledTimes(1));
    expect(onAppend).toHaveBeenCalledWith({
      channelId: 'c-plan',
      content: '안녕하세요',
    });
    expect(textarea.value).toBe('');
    expect(
      invoke.mock.calls.some((c) => c[0] === 'message:append'),
    ).toBe(true);
  });

  it('the send button sends the typed message and is disabled while empty', async () => {
    const onAppend = vi.fn();
    stubBridge({ onAppend });
    renderWithTheme('tactical', <Composer channelId="c-plan" />);

    const send = screen.getByTestId('composer-send') as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('composer-textarea'), { target: { value: 'by button' } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(onAppend).toHaveBeenCalledWith({ channelId: 'c-plan', content: 'by button' }));
  });

  it('Shift+Enter → does NOT invoke message:append (default newline)', async () => {
    const onAppend = vi.fn();
    stubBridge({ onAppend });
    renderWithTheme('tactical', <Composer channelId="c-plan" />);

    const textarea = screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'hi' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });

    // Allow any potential microtasks to settle.
    await waitFor(() => expect(textarea.value).toBe('hi'));
    expect(onAppend).not.toHaveBeenCalled();
  });

  it('empty / whitespace-only → Enter no-op (no invoke)', async () => {
    const onAppend = vi.fn();
    stubBridge({ onAppend });
    renderWithTheme('tactical', <Composer channelId="c-plan" />);

    const textarea = screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '   ' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => expect(textarea.value).toBe('   '));
    expect(onAppend).not.toHaveBeenCalled();
  });
});

describe('Composer — send failure UX', () => {
  it('IPC rejection → value preserved + inline error surfaces', async () => {
    stubBridge({ appendShouldFail: true });
    const onSendSuccess = vi.fn();

    renderWithTheme(
      'tactical',
      <Composer channelId="c-plan" onSendSuccess={onSendSuccess} />,
    );

    const textarea = screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '재시도 메시지' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('composer-error')).toBeTruthy());
    expect(textarea.value).toBe('재시도 메시지');
    expect(onSendSuccess).not.toHaveBeenCalled();
    expect(screen.getByTestId('composer-error').textContent).toContain('실패');
  });
});

describe('Composer — source-level hex color literal guard', () => {
  it('Composer.tsx contains zero hex color literals', () => {
    const source = readFileSync(
      resolve(__dirname, '..', 'Composer.tsx'),
      'utf-8',
    );
    expect(source.match(/#[0-9a-fA-F]{3,6}\b/g)).toBeNull();
  });
});

describe('Composer — whispers (spec 2026-10-18 §10-1)', () => {
  const ROOM = 'room-a';
  const CANDIDATE_LIST = [
    { providerId: 'a', displayName: 'Alice' },
    { providerId: 'b', displayName: 'Bob' },
    { providerId: 'c', displayName: '소라' },
  ];
  const ready = (candidates: readonly WhisperCandidate[]): WhisperCandidatesState => ({ status: 'ready', candidates });
  const CANDIDATES = ready(CANDIDATE_LIST);

  function sendChannels(invoke: ReturnType<typeof vi.fn>): string[] {
    return invoke.mock.calls.map((call) => call[0] as string)
      .filter((channel) => channel === 'message:append' || channel === 'chat:send-whisper');
  }

  function renderRoom(channelId = ROOM, candidates = CANDIDATES): ReturnType<typeof render> {
    return renderWithTheme('tactical', <Composer channelId={channelId} whisperCandidates={candidates} />);
  }

  function textarea(): HTMLTextAreaElement {
    return screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
  }

  it('opens the participant list on a leading @ and picks with Enter without sending', async () => {
    const invoke = stubBridge();
    renderRoom();

    fireEvent.change(textarea(), { target: { value: '@' } });
    const list = screen.getByTestId('composer-whisper-list');
    expect(list.getAttribute('aria-label')).toBe('귓속말 받을 참가자');
    expect(screen.getAllByTestId('composer-whisper-option').map((o) => o.textContent)).toEqual(['Alice', 'Bob', '소라']);

    fireEvent.change(textarea(), { target: { value: '@b' } });
    expect(screen.getAllByTestId('composer-whisper-option').map((o) => o.textContent)).toEqual(['Bob']);
    fireEvent.keyDown(textarea(), { key: 'Enter' });

    expect(screen.getByTestId('composer-whisper-chip').textContent).toContain('Bob');
    expect(textarea().value).toBe('');
    expect(screen.queryByTestId('composer-whisper-list')).toBeNull();
    await waitFor(() => expect(useWhisperDraftStore.getState().recipientByChannel[ROOM]).toBe('b'));
    expect(sendChannels(invoke)).toEqual([]);
  });

  it('moves the highlight with the arrow keys and picks with Tab or a click', () => {
    stubBridge();
    renderRoom();

    fireEvent.change(textarea(), { target: { value: '@' } });
    fireEvent.keyDown(textarea(), { key: 'ArrowDown' });
    fireEvent.keyDown(textarea(), { key: 'ArrowDown' });
    fireEvent.keyDown(textarea(), { key: 'ArrowUp' });
    const options = screen.getAllByTestId('composer-whisper-option');
    expect(options.map((o) => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    fireEvent.keyDown(textarea(), { key: 'Tab' });
    expect(useWhisperDraftStore.getState().recipientByChannel[ROOM]).toBe('b');

    act(() => { useWhisperDraftStore.getState().clearRecipient(ROOM); });
    fireEvent.change(textarea(), { target: { value: '@' } });
    fireEvent.click(screen.getAllByTestId('composer-whisper-option')[2]);
    expect(useWhisperDraftStore.getState().recipientByChannel[ROOM]).toBe('c');
  });

  it('closes only the list with Escape and reopens it when the text changes', () => {
    const invoke = stubBridge();
    renderRoom();

    fireEvent.change(textarea(), { target: { value: '@' } });
    fireEvent.keyDown(textarea(), { key: 'Escape' });
    expect(screen.queryByTestId('composer-whisper-list')).toBeNull();
    expect(textarea().value).toBe('@');
    fireEvent.change(textarea(), { target: { value: '@A' } });
    expect(screen.getByTestId('composer-whisper-list')).toBeTruthy();
    expect(sendChannels(invoke)).toEqual([]);
  });

  it('shows the whisper state, chip and placeholder once a recipient is set', () => {
    stubBridge();
    renderRoom();
    expect(textarea().getAttribute('data-whisper')).toBe('false');

    fireEvent.change(textarea(), { target: { value: '@Bob 안녕' } });

    expect(textarea().getAttribute('data-whisper')).toBe('true');
    expect(textarea().value).toBe('안녕');
    expect(screen.getByTestId('composer-whisper-mode').textContent).toBe('귓속말: Bob');
    expect(textarea().placeholder).toBe('Bob에게 귓속말 보내기');
    expect(textarea().className).toContain('border-whisper-border');
    expect(textarea().className).toContain('bg-whisper-bg');
  });

  it('sends a chip message through chat:send-whisper and clears the input', async () => {
    const onSendWhisper = vi.fn();
    const invoke = stubBridge({ onSendWhisper });
    const onSendSuccess = vi.fn();
    act(() => { useWhisperDraftStore.getState().setRecipient(ROOM, 'b'); });
    renderWithTheme('tactical',
      <Composer channelId={ROOM} whisperCandidates={CANDIDATES} onSendSuccess={onSendSuccess} />);

    fireEvent.change(textarea(), { target: { value: '  hi  ' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });

    await waitFor(() => expect(onSendSuccess).toHaveBeenCalledTimes(1));
    expect(onSendWhisper).toHaveBeenCalledWith({ channelId: ROOM, recipientProviderId: 'b', content: 'hi' });
    expect(sendChannels(invoke)).toEqual(['chat:send-whisper']);
    expect(textarea().value).toBe('');
    expect(screen.queryByTestId('composer-whisper-chip')).toBeNull();
    expect(useWhisperDraftStore.getState().recipientByChannel[ROOM]).toBeUndefined();
  });

  it('blocks a leading @ with no matching participant and never calls IPC', async () => {
    const invoke = stubBridge();
    renderRoom();

    fireEvent.change(textarea(), { target: { value: '@nobody hi' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    fireEvent.click(screen.getByTestId('composer-send'));

    expect(screen.getByTestId('composer-error').textContent)
      .toBe('맞는 참가자가 없어 보낼 수 없습니다. 목록에서 고르거나 맨 앞의 @ 를 지워 주세요.');
    expect(textarea().value).toBe('@nobody hi');
    await Promise.resolve();
    expect(sendChannels(invoke)).toEqual([]);
  });

  it('blocks a message whose first non-space character is @ without a chip', async () => {
    const invoke = stubBridge();
    renderRoom();

    fireEvent.change(textarea(), { target: { value: '  @nobody hi' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });

    expect(screen.getByTestId('composer-error').textContent).toContain('맞는 참가자가 없어');
    await Promise.resolve();
    expect(sendChannels(invoke)).toEqual([]);

    // "@Claude" stays unresolved while "Claude Code" is possible, so it is still blocked.
    const ambiguous = [{ providerId: 'x', displayName: 'Claude' }, { providerId: 'y', displayName: 'Claude Code' }];
    cleanup();
    renderRoom(ROOM, ready(ambiguous));
    fireEvent.change(textarea(), { target: { value: '@Claude 안녕' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    expect(screen.getByTestId('composer-error')).toBeTruthy();
    await Promise.resolve();
    expect(sendChannels(invoke)).toEqual([]);
  });

  it('does not resolve a typed recipient while IME composition is active', () => {
    stubBridge();
    renderRoom();

    fireEvent.compositionStart(textarea());
    fireEvent.change(textarea(), { target: { value: '@소라 ' } });
    expect(screen.queryByTestId('composer-whisper-chip')).toBeNull();
    expect(textarea().value).toBe('@소라 ');

    fireEvent.compositionEnd(textarea(), { target: { value: '@소라 ' } });
    expect(screen.getByTestId('composer-whisper-chip').textContent).toContain('소라');
    expect(textarea().value).toBe('');
  });

  it('removes the chip with Backspace at the start and keeps the body', () => {
    stubBridge();
    act(() => { useWhisperDraftStore.getState().setRecipient(ROOM, 'b'); });
    renderRoom();

    fireEvent.change(textarea(), { target: { value: 'body' } });
    textarea().setSelectionRange(2, 2);
    fireEvent.keyDown(textarea(), { key: 'Backspace' });
    expect(screen.getByTestId('composer-whisper-chip')).toBeTruthy();

    textarea().setSelectionRange(0, 0);
    fireEvent.keyDown(textarea(), { key: 'Backspace' });
    expect(screen.queryByTestId('composer-whisper-chip')).toBeNull();
    expect(textarea().value).toBe('body');
    expect(textarea().getAttribute('data-whisper')).toBe('false');
  });

  it('removes the chip with its remove button', () => {
    stubBridge();
    act(() => { useWhisperDraftStore.getState().setRecipient(ROOM, 'b'); });
    renderRoom();

    const remove = screen.getByTestId('composer-whisper-chip-remove');
    expect(remove.getAttribute('aria-label')).toBe('귓속말 받는 사람 지우기');
    fireEvent.click(remove);
    expect(screen.queryByTestId('composer-whisper-chip')).toBeNull();
  });

  it('keeps the input and shows the translated refusal when the whisper is refused', async () => {
    stubBridge({ sendWhisperError: new Error('Error invoking remote method: user_whisper_rejected:room_archived') });
    act(() => { useWhisperDraftStore.getState().setRecipient(ROOM, 'b'); });
    renderRoom();

    fireEvent.change(textarea(), { target: { value: 'hi' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('composer-error').textContent)
      .toBe('보관된 대화에는 귓속말을 보낼 수 없습니다.'));
    expect(textarea().value).toBe('hi');
    expect(screen.getByTestId('composer-whisper-chip')).toBeTruthy();
  });

  it('shows the cause when the whisper fails for another reason', async () => {
    stubBridge({ sendWhisperError: new Error('ipc down') });
    act(() => { useWhisperDraftStore.getState().setRecipient(ROOM, 'b'); });
    renderRoom();

    fireEvent.change(textarea(), { target: { value: 'hi' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('composer-error').textContent)
      .toBe('귓속말을 보내지 못했습니다. (ipc down)'));
    expect(textarea().value).toBe('hi');
  });

  it('keeps a send in flight and its late error in the room it was made in', async () => {
    const base = stubBridge() as unknown as (channel: string, data: unknown) => Promise<unknown>;
    let rejectWhisper: (reason: Error) => void = () => { throw new Error('Whisper send not started'); };
    const invoke = vi.fn((channel: string, data: unknown): Promise<unknown> => channel === 'chat:send-whisper'
      ? new Promise((_resolve, reject) => { rejectWhisper = reject; })
      : base(channel, data));
    vi.stubGlobal('arena', { platform: 'linux', invoke });
    act(() => { useWhisperDraftStore.getState().setRecipient(ROOM, 'b'); });
    const view = renderRoom();
    fireEvent.change(textarea(), { target: { value: 'secret' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    await waitFor(() => expect(textarea().disabled).toBe(true));

    view.rerender(<ThemeProvider><Composer channelId="room-b" whisperCandidates={CANDIDATES} /></ThemeProvider>);
    // Room B is not locked by room A's send.
    expect(textarea().disabled).toBe(false);
    fireEvent.change(textarea(), { target: { value: 'hello' } });
    expect((screen.getByTestId('composer-send') as HTMLButtonElement).disabled).toBe(false);

    await act(async () => { rejectWhisper(new Error('ipc down')); await Promise.resolve(); });
    expect(screen.queryByTestId('composer-error')).toBeNull();
    expect(textarea().value).toBe('hello');

    view.rerender(<ThemeProvider><Composer channelId={ROOM} whisperCandidates={CANDIDATES} /></ThemeProvider>);
    expect(screen.getByTestId('composer-error').textContent).toBe('귓속말을 보내지 못했습니다. (ipc down)');
    expect(textarea().value).toBe('secret');
    expect(textarea().disabled).toBe(false);
  });

  it('treats @ as plain text when whisper input is off (general channel)', async () => {
    const onAppend = vi.fn();
    stubBridge({ onAppend });
    renderWithTheme('tactical', <Composer channelId="general" />);

    fireEvent.change(textarea(), { target: { value: '@Bob hi' } });
    expect(screen.queryByTestId('composer-whisper-list')).toBeNull();
    expect(screen.queryByTestId('composer-whisper-chip')).toBeNull();
    fireEvent.keyDown(textarea(), { key: 'Enter' });

    await waitFor(() => expect(onAppend).toHaveBeenCalledWith({ channelId: 'general', content: '@Bob hi' }));
  });

  it('uses the chip of the active room only', () => {
    stubBridge();
    act(() => { useWhisperDraftStore.getState().setRecipient(ROOM, 'b'); });
    const view = renderWithTheme('tactical', <Composer channelId="room-b" whisperCandidates={CANDIDATES} />);
    expect(screen.queryByTestId('composer-whisper-chip')).toBeNull();

    view.rerender(<ThemeProvider><Composer channelId={ROOM} whisperCandidates={CANDIDATES} /></ThemeProvider>);
    expect(screen.getByTestId('composer-whisper-chip').textContent).toContain('Bob');
  });

  it('keeps each room draft: a whisper body never shows in another room and comes back with its chip', () => {
    stubBridge();
    act(() => { useWhisperDraftStore.getState().setRecipient(ROOM, 'b'); });
    const view = renderRoom();
    fireEvent.change(textarea(), { target: { value: 'secret' } });

    view.rerender(<ThemeProvider><Composer channelId="room-b" whisperCandidates={CANDIDATES} /></ThemeProvider>);
    expect(textarea().value).toBe('');
    expect(textarea().getAttribute('data-whisper')).toBe('false');

    view.rerender(<ThemeProvider><Composer channelId={ROOM} whisperCandidates={CANDIDATES} /></ThemeProvider>);
    expect(textarea().value).toBe('secret');
    expect(screen.getByTestId('composer-whisper-chip').textContent).toContain('Bob');
  });

  it('keeps a public draft when switching rooms and back', () => {
    stubBridge();
    const view = renderWithTheme('tactical', <Composer channelId="general" />);
    fireEvent.change(textarea(), { target: { value: 'public draft' } });

    view.rerender(<ThemeProvider><Composer channelId={ROOM} whisperCandidates={CANDIDATES} /></ThemeProvider>);
    expect(textarea().value).toBe('');
    fireEvent.change(textarea(), { target: { value: 'room text' } });

    view.rerender(<ThemeProvider><Composer channelId="general" /></ThemeProvider>);
    expect(textarea().value).toBe('public draft');
    view.rerender(<ThemeProvider><Composer channelId={ROOM} whisperCandidates={CANDIDATES} /></ThemeProvider>);
    expect(textarea().value).toBe('room text');
  });

  it('keeps the stored chip while candidates load and blocks any send until they are ready', async () => {
    const invoke = stubBridge();
    act(() => { useWhisperDraftStore.getState().setRecipient(ROOM, 'b'); });
    const view = renderRoom(ROOM, { status: 'loading' });

    expect(screen.queryByTestId('composer-whisper-chip')).toBeNull();
    fireEvent.change(textarea(), { target: { value: 'secret' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    expect(screen.getByTestId('composer-error').textContent)
      .toBe('참가자 목록을 아직 불러오는 중이라 보낼 수 없습니다. 잠시 뒤 다시 보내 주세요.');
    await Promise.resolve();
    expect(sendChannels(invoke)).toEqual([]);
    expect(useWhisperDraftStore.getState().recipientByChannel[ROOM]).toBe('b');

    view.rerender(<ThemeProvider><Composer channelId={ROOM} whisperCandidates={CANDIDATES} /></ThemeProvider>);
    expect(screen.getByTestId('composer-whisper-chip').textContent).toContain('Bob');
    expect(textarea().value).toBe('secret');
  });

  it('blocks a leading @ while candidates load', async () => {
    const invoke = stubBridge();
    renderRoom(ROOM, { status: 'loading' });
    fireEvent.change(textarea(), { target: { value: '@Bob hi' } });
    expect(screen.queryByTestId('composer-whisper-chip')).toBeNull();
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    expect(screen.getByTestId('composer-error').textContent).toContain('불러오는 중');
    await Promise.resolve();
    expect(sendChannels(invoke)).toEqual([]);
  });

  it('shows the member load failure cause, keeps the chip and blocks the send', async () => {
    const invoke = stubBridge();
    act(() => { useWhisperDraftStore.getState().setRecipient(ROOM, 'b'); });
    renderRoom(ROOM, { status: 'failed', cause: 'members down' });

    fireEvent.change(textarea(), { target: { value: '@Bob hi' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    expect(screen.getByTestId('composer-error').textContent)
      .toBe('참가자 목록을 불러오지 못해 귓속말을 보낼 수 없습니다. (members down)');
    await Promise.resolve();
    expect(sendChannels(invoke)).toEqual([]);
    expect(useWhisperDraftStore.getState().recipientByChannel[ROOM]).toBe('b');
  });

  it('blocks invisible-prefixed and fullwidth @ messages', async () => {
    const invoke = stubBridge();
    renderRoom();
    for (const text of ['​@nobody hi', '﻿ @nobody hi', '⁠‍@x', '＠nobody hi',
      '\u200E@nobody hi', '\u200F @nobody hi', '\u00AD@nobody hi', '\uFE6Bnobody hi', '\u200E\uFE6Bnobody hi']) {
      fireEvent.change(textarea(), { target: { value: text } });
      fireEvent.keyDown(textarea(), { key: 'Escape' });
      fireEvent.keyDown(textarea(), { key: 'Enter' });
      expect(screen.getByTestId('composer-error').textContent).toContain('맞는 참가자가 없어');
    }
    await Promise.resolve();
    expect(sendChannels(invoke)).toEqual([]);
  });

  it('blocks @ messages prefixed with Hangul fillers or the braille blank', async () => {
    const invoke = stubBridge();
    renderRoom();
    for (const text of ['\u3164@nobody secret', '\u115F@nobody secret', '\u1160 @nobody secret',
      '\uFFA0@nobody secret', '\u2800@nobody secret', '\u3164\u200B\uFF20nobody secret']) {
      fireEvent.change(textarea(), { target: { value: text } });
      fireEvent.keyDown(textarea(), { key: 'Escape' });
      fireEvent.keyDown(textarea(), { key: 'Enter' });
      expect(screen.getByTestId('composer-error').textContent).toContain('맞는 참가자가 없어');
      expect(textarea().value).toBe(text);
    }
    await Promise.resolve();
    expect(sendChannels(invoke)).toEqual([]);
  });

  it('turns a Hangul-filler-prefixed @name into a chip and sends it only as a whisper', async () => {
    const onSendWhisper = vi.fn();
    const invoke = stubBridge({ onSendWhisper });
    renderRoom();

    fireEvent.change(textarea(), { target: { value: '\u3164@Bob secret' } });
    expect(screen.getByTestId('composer-whisper-chip').textContent).toContain('Bob');
    expect(textarea().value).toBe('secret');
    fireEvent.keyDown(textarea(), { key: 'Enter' });

    await waitFor(() => expect(sendChannels(invoke)).toEqual(['chat:send-whisper']));
    expect(onSendWhisper).toHaveBeenCalledWith({ channelId: ROOM, recipientProviderId: 'b', content: 'secret' });
  });

  it('sends a message with Hangul fillers before a mid-text @ as public', async () => {
    const invoke = stubBridge();
    renderRoom();
    fireEvent.change(textarea(), { target: { value: 'hi \u3164@Bob \u2800 there' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    await waitFor(() => expect(sendChannels(invoke)).toEqual(['message:append']));
    expect(screen.queryByTestId('composer-error')).toBeNull();
  });

  it('drops a chip whose recipient left the candidates and keeps that text blocked', async () => {
    const invoke = stubBridge();
    act(() => { useWhisperDraftStore.getState().setRecipient(ROOM, 'b'); });
    const view = renderRoom();
    fireEvent.change(textarea(), { target: { value: 'secret' } });

    const withoutBob = ready(CANDIDATE_LIST.filter((c) => c.providerId !== 'b'));
    view.rerender(<ThemeProvider><Composer channelId={ROOM} whisperCandidates={withoutBob} /></ThemeProvider>);

    expect(screen.queryByTestId('composer-whisper-chip')).toBeNull();
    await waitFor(() => expect(useWhisperDraftStore.getState().recipientByChannel[ROOM]).toBeUndefined());
    expect(textarea().value).toBe('@Bob secret');
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    expect(screen.getByTestId('composer-error')).toBeTruthy();
    await Promise.resolve();
    expect(sendChannels(invoke)).toEqual([]);
  });

  it('focuses the composer when reply button requests focus', () => {
    stubBridge();
    renderRoom();
    expect(document.activeElement).not.toBe(textarea());

    act(() => { useWhisperDraftStore.getState().replyTo(ROOM, 'a'); });

    expect(document.activeElement).toBe(textarea());
    expect(screen.getByTestId('composer-whisper-chip').textContent).toContain('Alice');
  });
});
