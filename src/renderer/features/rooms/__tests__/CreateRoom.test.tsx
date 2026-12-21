// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateRoom } from '../CreateRoom';
import { i18next } from '../../../i18n';
import { ROOM_CUSTOM_PERSONA_MAX_CHARS } from '../../../../shared/chat-room-types';

const MEMBERS = [
  { providerId: 'ai-a', displayName: 'Alice', characterSheet: 'Role: Detective\nPersonality: Calm' },
  { providerId: 'ai-b', displayName: 'Bob', characterSheet: 'Role: Writer\nPersonality: Curious' },
  // A character sheet may hold up to 20000 chars, twice the room-only limit.
  { providerId: 'ai-long', displayName: 'Long', characterSheet: 'y'.repeat(20000) },
];
const membersHook = vi.hoisted(() => ({
  result: null as null | { members: unknown; error: Error | null; refresh: () => Promise<void> },
}));
vi.mock('../../../hooks/use-members', () => ({
  useMembers: () => membersHook.result ?? { members: MEMBERS, error: null, refresh: async () => {} },
}));
vi.mock('../../../hooks/channel-invalidation-bus', () => ({ notifyChannelsChanged: vi.fn(async () => {}) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); membersHook.result = null; });

describe('CreateRoom', () => {
  it('shows a failed AI list read with its cause and a retry instead of loading forever', async () => {
    await i18next.changeLanguage('ko');
    const refresh = vi.fn(async () => {});
    membersHook.result = { members: null, error: new Error('member list broke'), refresh };
    render(<CreateRoom open onOpenChange={() => {}} onCreated={() => {}} />);
    const failure = screen.getByTestId('room-create-load-failed');
    expect(failure.getAttribute('role')).toBe('alert');
    expect(failure.textContent).toContain(i18next.t('rooms.membersLoadFailed', { message: 'member list broke' }));
    expect(screen.queryByText(i18next.t('rooms.loading'))).toBeNull();
    fireEvent.click(screen.getByTestId('room-create-load-retry'));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps the last list but says a later refresh failed', async () => {
    await i18next.changeLanguage('ko');
    membersHook.result = { members: MEMBERS, error: new Error('refresh broke'), refresh: async () => {} };
    render(<CreateRoom open onOpenChange={() => {}} onCreated={() => {}} />);
    expect(screen.getByTestId('room-create-load-failed').textContent).toContain('refresh broke');
    expect(screen.getByTestId('room-participant-ai-a')).toBeTruthy();
  });

  it('creates a project-free room with default and custom personas together', async () => {
    await i18next.changeLanguage('ko');
    const invoke = vi.fn(async () => ({ room: { id: 'room-1' } }));
    vi.stubGlobal('arena', { invoke });
    const created = vi.fn();
    render(<CreateRoom open onOpenChange={() => {}} onCreated={created} />);
    expect(screen.getByTestId('room-create-submit').hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByTestId('room-create-name'), { target: { value: 'Mystery' } });
    fireEvent.click(screen.getByTestId('room-participant-ai-a'));
    fireEvent.click(screen.getByTestId('room-participant-ai-b'));
    fireEvent.change(screen.getByTestId('room-persona-source-ai-b'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByTestId('room-persona-text-ai-b'), { target: { value: 'A cheerful witness' } });
    fireEvent.click(screen.getByTestId('room-create-submit'));
    await waitFor(() => expect(created).toHaveBeenCalledWith('room-1'));
    expect(invoke).toHaveBeenCalledWith('room:create', {
      name: 'Mystery',
      participants: [
        { providerId: 'ai-a', personaSource: 'default' },
        { providerId: 'ai-b', personaSource: 'custom', customPersona: 'A cheerful witness' },
      ],
      userSeat: 'player',
      progressionMode: 'manual',
    });
  });

  it('blocks creation with a visible reason when a prefilled room-only persona is over the limit', async () => {
    await i18next.changeLanguage('ko');
    const invoke = vi.fn(async () => ({ room: { id: 'room-1' } }));
    vi.stubGlobal('arena', { invoke });
    render(<CreateRoom open onOpenChange={() => {}} onCreated={() => {}} />);
    fireEvent.change(screen.getByTestId('room-create-name'), { target: { value: 'Long' } });
    fireEvent.click(screen.getByTestId('room-participant-ai-long'));
    expect(screen.getByTestId('room-create-submit').hasAttribute('disabled')).toBe(false);
    fireEvent.change(screen.getByTestId('room-persona-source-ai-long'), { target: { value: 'custom' } });
    expect(screen.getByTestId('room-persona-too-long-ai-long').textContent)
      .toBe(i18next.t('rooms.personaTooLong', { max: ROOM_CUSTOM_PERSONA_MAX_CHARS, length: 20000 }));
    expect(screen.getByTestId('room-persona-text-ai-long').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByTestId('room-create-submit').hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTestId('room-create-submit'));
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('room-persona-text-ai-long'), { target: { value: 'Short persona' } });
    expect(screen.queryByTestId('room-persona-too-long-ai-long')).toBeNull();
    expect(screen.getByTestId('room-create-submit').hasAttribute('disabled')).toBe(false);
  });

  it('keeps the draft after registration failure and blocks empty custom persona', async () => {
    const invoke = vi.fn(async () => { throw new Error('database unavailable'); });
    vi.stubGlobal('arena', { invoke });
    render(<CreateRoom open onOpenChange={() => {}} onCreated={() => {}} />);
    fireEvent.change(screen.getByTestId('room-create-name'), { target: { value: 'Draft' } });
    fireEvent.click(screen.getByTestId('room-participant-ai-a'));
    fireEvent.change(screen.getByTestId('room-persona-source-ai-a'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByTestId('room-persona-text-ai-a'), { target: { value: ' ' } });
    expect(screen.getByTestId('room-create-submit').hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByTestId('room-persona-text-ai-a'), { target: { value: 'Detective' } });
    fireEvent.click(screen.getByTestId('room-create-submit'));
    expect(await screen.findByTestId('room-create-error')).toBeTruthy();
    expect((screen.getByTestId('room-create-name') as HTMLInputElement).value).toBe('Draft');
  });

  it('has seat and progression fields, no whisper or topic field, and sends autoRoundLimit only for auto', async () => {
    await i18next.changeLanguage('ko');
    const invoke = vi.fn(async () => ({ room: { id: 'room-auto' } }));
    vi.stubGlobal('arena', { invoke });
    const created = vi.fn();
    render(<CreateRoom open onOpenChange={() => {}} onCreated={created} />);
    expect(screen.queryByTestId('room-create-whisper')).toBeNull();
    expect(screen.queryByTestId('room-create-topic')).toBeNull();
    expect(screen.queryByTestId('room-create-auto-limit')).toBeNull();

    fireEvent.change(screen.getByTestId('room-create-name'), { target: { value: 'Watch Room' } });
    fireEvent.click(screen.getByTestId('room-participant-ai-a'));
    fireEvent.click(screen.getByTestId('room-create-seat-spectator'));
    fireEvent.click(screen.getByTestId('room-create-progression-auto'));
    const limitInput = screen.getByTestId('room-create-auto-limit') as HTMLInputElement;
    expect(limitInput.value).toBe('5');
    fireEvent.change(limitInput, { target: { value: '12' } });
    fireEvent.click(screen.getByTestId('room-create-submit'));

    await waitFor(() => expect(created).toHaveBeenCalledWith('room-auto'));
    expect(invoke).toHaveBeenCalledWith('room:create', {
      name: 'Watch Room',
      participants: [{ providerId: 'ai-a', personaSource: 'default' }],
      userSeat: 'spectator',
      progressionMode: 'auto',
      autoRoundLimit: 12,
    });
  });
});
