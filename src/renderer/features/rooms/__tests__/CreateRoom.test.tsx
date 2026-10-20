// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateRoom } from '../CreateRoom';
import { i18next } from '../../../i18n';
import { ROOM_CUSTOM_PERSONA_MAX_CHARS } from '../../../../shared/chat-room-types';

vi.mock('../../../hooks/use-members', () => ({ useMembers: () => ({ members: [
  { providerId: 'ai-a', displayName: 'Alice', characterSheet: 'Role: Detective\nPersonality: Calm' },
  { providerId: 'ai-b', displayName: 'Bob', characterSheet: 'Role: Writer\nPersonality: Curious' },
  // A character sheet may hold up to 20000 chars, twice the room-only limit.
  { providerId: 'ai-long', displayName: 'Long', characterSheet: 'y'.repeat(20000) },
] }) }));
vi.mock('../../../hooks/channel-invalidation-bus', () => ({ notifyChannelsChanged: vi.fn(async () => {}) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('CreateRoom', () => {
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
      name: 'Mystery', participants: [
        { providerId: 'ai-a', personaSource: 'default' },
        { providerId: 'ai-b', personaSource: 'custom', customPersona: 'A cheerful witness' },
      ],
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
});
