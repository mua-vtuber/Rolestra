// @vitest-environment jsdom

/**
 * LogMessageBlock — the log layout (spec 2026-10-01-messenger-redesign.md
 * R3-3/R3-4): `이름 [hh:mm]` in the seat color (`<nickname> (나)` in brand
 * for the user, spec 2026-10-22 user-nickname 8-1), one `└ 내용` line per message, no avatars, and a whisper block
 * drawn wholly in the whisper color with its route.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LogMessageBlock } from '../LogMessageBlock';
import type { MessageSpeaker } from '../Message';
import { i18next } from '../../../i18n';
import { ThemeProvider } from '../../../theme/theme-provider';
import { DEFAULT_MODE, DEFAULT_THEME, useThemeStore } from '../../../theme/theme-store';
import { useUserProfileStore } from '../../../stores/user-profile-store';
import type { MemberView, WorkStatus } from '../../../../shared/member-profile-types';
import type { Message as ChannelMessage } from '../../../../shared/message-types';

const AT = new Date(2026, 9, 1, 21, 12).getTime();

function message(id: string, overrides: Partial<ChannelMessage> = {}): ChannelMessage {
  return {
    id, channelId: 'c-1', meetingId: null, authorId: 'prov-sora', authorKind: 'member',
    role: 'assistant', content: `line ${id}`, meta: null, createdAt: AT, ...overrides,
  };
}

function speaker(seat: number): MessageSpeaker {
  const profile: MemberView = {
    providerId: 'prov-sora', characterSheet: '', avatarKind: 'default', avatarData: null,
    statusOverride: null, updatedAt: 1, displayName: 'Sora', workStatus: 'online' as WorkStatus,
  };
  return { name: 'Sora', seat, profile };
}

function renderRetro(ui: React.ReactElement): ReturnType<typeof render> {
  useThemeStore.setState({ themeKey: 'retro', mode: 'dark' });
  return render(<ThemeProvider>{ui}</ThemeProvider>);
}

beforeEach(() => { void i18next.changeLanguage('ko'); });
afterEach(() => {
  cleanup();
  useThemeStore.setState({ themeKey: DEFAULT_THEME, mode: DEFAULT_MODE });
  useUserProfileStore.setState({ state: null, error: null, loading: false });
});

describe('LogMessageBlock', () => {
  it('shows one name line and a └ line per message, without avatars', () => {
    renderRetro(<LogMessageBlock messages={[message('a'), message('b')]} speaker={speaker(2)} />);
    const name = screen.getByTestId('message-name');
    expect(name.textContent).toBe('Sora');
    expect(name.className).toContain('text-name-3');
    expect(screen.getByTestId('message-time').textContent).toBe('[21:12]');
    const rows = screen.getAllByTestId('message');
    expect(rows.map((row) => row.textContent)).toEqual(['└line a', '└line b']);
    expect(rows.map((row) => row.getAttribute('data-compact'))).toEqual(['false', 'true']);
    expect(screen.queryByTestId('message-avatar-trigger')).toBeNull();
    expect(screen.queryByTestId('avatar')).toBeNull();
  });

  const userLine = (): React.ReactElement => (
    <LogMessageBlock messages={[message('u', { authorId: 'user', authorKind: 'user', role: 'user' })]} speaker={null} />
  );

  it('names the user "<nickname> (나)" in the brand color', () => {
    useUserProfileStore.setState({ state: { nickname: 'Mina', modelName: 'Mina' }, error: null });
    renderRetro(userLine());
    const name = screen.getByTestId('message-name');
    expect(name.textContent).toBe('Mina (나)');
    expect(name.className).toContain('text-brand');
  });

  it('names the user "User (나)" while no nickname is chosen, and follows a saved name', () => {
    useUserProfileStore.setState({ state: { nickname: null, modelName: 'User' }, error: null });
    renderRetro(userLine());
    expect(screen.getByTestId('message-name').textContent).toBe('User (나)');
    act(() => { useUserProfileStore.setState({ state: { nickname: 'Rin', modelName: 'Rin' } }); });
    expect(screen.getByTestId('message-name').textContent).toBe('Rin (나)');
  });

  it('shows the read failure instead of any name when the nickname could not be read', () => {
    useUserProfileStore.setState({ state: null, error: 'settings unreadable' });
    renderRetro(userLine());
    const name = screen.getByTestId('message-name');
    expect(name.textContent).toBe('나 (이름 불러오기 실패)');
    expect(name.getAttribute('data-user-name-status')).toBe('failed');
    expect(name.textContent).not.toContain('User');
  });

  it('draws a whisper block wholly in the whisper color with its route and kind', () => {
    renderRetro(<LogMessageBlock speaker={speaker(0)} messages={[message('w', {
      visibility: 'whisper', whisper: {
        recipientId: 'prov-luna', recipientKind: 'member', senderName: 'Sora', recipientName: 'Luna',
        sourceMessageId: 'user-1', replyToMessageId: null, threadSeq: 1,
      },
    })]} />);
    const block = screen.getByTestId('message-block');
    expect(block.getAttribute('data-visibility')).toBe('whisper');
    expect(block.className).toContain('text-whisper-fg');
    expect(screen.queryByTestId('message-name')).toBeNull();
    expect(screen.getByTestId('message-whisper-route').textContent).toBe('Sora → Luna');
    expect(screen.getByTestId('message-whisper-kind').textContent).toBe('귓속말');
  });

  it('writes "나 → Bob · 귓속말 [시각]" for a user whisper and "[답장]" on whispers to the user', () => {
    // The whisper route is UI chrome: it keeps "나" even with a nickname (spec 2026-10-22 8-1).
    useUserProfileStore.setState({ state: { nickname: 'Mina', modelName: 'Mina' }, error: null });
    const target = { canReplyTo: vi.fn(() => true), reply: vi.fn() };
    renderRetro(<LogMessageBlock speaker={null} whisperReply={target} messages={[message('u-w', {
      authorId: 'user', authorKind: 'user', role: 'user', visibility: 'whisper', whisper: {
        recipientId: 'prov-sora', recipientKind: 'member', senderName: 'user', recipientName: 'Bob',
        sourceMessageId: 'u-w', replyToMessageId: null, threadSeq: 1,
      },
    })]} />);
    expect(screen.getByTestId('message-block').getAttribute('data-visibility')).toBe('whisper');
    expect(screen.getByTestId('message-block').className).toContain('text-whisper-fg');
    expect(screen.queryByTestId('message-name')).toBeNull();
    expect(screen.getByTestId('message-whisper-route').textContent).toBe('나 → Bob');
    expect(screen.getByTestId('message-whisper-kind').textContent).toBe('귓속말');
    expect(screen.getByTestId('message-time').textContent).toBe('[21:12]');
    expect(screen.queryByTestId('whisper-reply-button')).toBeNull();
    cleanup();

    renderRetro(<LogMessageBlock speaker={speaker(0)} whisperReply={target} messages={[message('s-r', {
      visibility: 'whisper', whisper: {
        recipientId: 'user', recipientKind: 'user', senderName: 'Sora', recipientName: 'user',
        sourceMessageId: 'u-w', replyToMessageId: 'u-w', threadSeq: 2,
      },
    })]} />);
    expect(screen.getByTestId('message-whisper-route').textContent).toBe('Sora → 나');
    expect(screen.getByTestId('message-whisper-kind').textContent).toBe('귓속말 답장');
    const button = screen.getByTestId('whisper-reply-button');
    expect(button.textContent).toBe('[답장]');
    expect(button.getAttribute('aria-label')).toBe('Sora에게 귓속말로 답장');
    fireEvent.click(button);
    expect(target.reply).toHaveBeenCalledWith('prov-sora');
  });

  it('shows no "[답장]" when the AI can no longer be answered', () => {
    renderRetro(<LogMessageBlock speaker={speaker(0)} messages={[message('s-f', {
      visibility: 'whisper', whisper: {
        recipientId: 'user', recipientKind: 'user', senderName: 'Sora', recipientName: 'user',
        sourceMessageId: 'u-1', replyToMessageId: null, threadSeq: 1,
      },
    })]} whisperReply={{ canReplyTo: () => false, reply: vi.fn() }} />);
    expect(screen.getByTestId('message-whisper-kind').textContent).toBe('귓속말');
    expect(screen.queryByTestId('whisper-reply-button')).toBeNull();
  });
});
