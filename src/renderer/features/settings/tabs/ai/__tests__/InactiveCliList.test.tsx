// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { i18next } from '../../../../../i18n';
import ko from '../../../../../i18n/locales/ko.json';
import { useDefaultRoomStore } from '../../../../../stores/default-room-store';
import { InactiveCliList } from '../InactiveCliList';
import type { InactiveCliProviderInfo } from '../../../../../../shared/provider-types';

const RESTORE_FAILED: InactiveCliProviderInfo = {
  id: 'api-broken', displayName: 'Broken API', command: null, reason: 'restore-failed',
  restoreFailureCause: 'unknown provider type', removable: true,
};
const CORRUPT: InactiveCliProviderInfo = {
  id: 'corrupt', displayName: 'Corrupt CLI', command: null, reason: 'corrupt-config',
  restoreFailureCause: 'Unexpected end of JSON input', removable: true,
};
const UNSUPPORTED: InactiveCliProviderInfo = {
  id: 'old-gemini', displayName: 'Gemini CLI', command: 'gemini', reason: 'unsupported-command',
  restoreFailureCause: null, removable: false,
};

function setupArena(options: { rows: InactiveCliProviderInfo[]; removeError?: Error }) {
  let rows = options.rows;
  const invoke = vi.fn(async (channel: string, data?: unknown) => {
    switch (channel) {
      case 'provider:list-inactive-cli': return { inactive: rows };
      case 'provider:remove': {
        if (options.removeError) throw options.removeError;
        const { id } = data as { id: string };
        rows = rows.filter((row) => row.id !== id);
        return { success: true, apiKeyCleanup: null };
      }
      default: throw new Error(`unexpected IPC: ${channel}`);
    }
  });
  vi.stubGlobal('arena', { platform: 'linux', invoke, onStream: () => () => undefined });
  return invoke;
}

function rowOf(id: string): HTMLElement {
  const found = screen.getAllByTestId('settings-ai-inactive-row').find((row) => row.getAttribute('data-provider-id') === id);
  if (!found) throw new Error(`no inactive row for ${id}`);
  return found;
}

beforeEach(async () => {
  useDefaultRoomStore.setState({ status: 'idle', failureMessage: null });
  await i18next.changeLanguage('ko');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('InactiveCliList', () => {
  it('lists a restore-failed AI with its cause and a delete button; unsupported rows stay undeletable', async () => {
    setupArena({ rows: [RESTORE_FAILED, UNSUPPORTED] });
    render(<InactiveCliList />);
    await screen.findAllByTestId('settings-ai-inactive-row');
    const failed = rowOf(RESTORE_FAILED.id);
    expect(failed.textContent).toContain(ko.settings.ai.inactive.reason.restoreFailed);
    expect(within(failed).getByTestId('settings-ai-inactive-cause').textContent).toContain('unknown provider type');
    expect(within(failed).getByTestId('settings-ai-inactive-delete')).toBeTruthy();
    const unsupported = rowOf(UNSUPPORTED.id);
    expect(within(unsupported).queryByTestId('settings-ai-inactive-delete')).toBeNull();
    expect(within(unsupported).queryByTestId('settings-ai-inactive-cause')).toBeNull();
  });

  it('deletes a restore-failed AI through provider:remove and re-reads the list', async () => {
    useDefaultRoomStore.setState({ status: 'restore_incomplete', failureMessage: null });
    const invoke = setupArena({ rows: [RESTORE_FAILED, UNSUPPORTED] });
    render(<InactiveCliList />);
    await screen.findAllByTestId('settings-ai-inactive-row');
    act(() => { within(rowOf(RESTORE_FAILED.id)).getByTestId('settings-ai-inactive-delete').click(); });
    expect(screen.getByTestId('settings-ai-inactive-delete-confirm-box').textContent)
      .toContain(i18next.t('settings.ai.inactive.delete.confirm', { name: RESTORE_FAILED.displayName }));
    await act(async () => { screen.getByTestId('settings-ai-inactive-delete-confirm').click(); });
    expect(invoke).toHaveBeenCalledWith('provider:remove', { id: RESTORE_FAILED.id });
    await waitFor(() => expect(screen.getAllByTestId('settings-ai-inactive-row')).toHaveLength(1));
    expect(invoke.mock.calls.filter(([channel]) => channel === 'provider:list-inactive-cli')).toHaveLength(2);
    expect(screen.getByTestId('settings-ai-inactive-deleted').textContent)
      .toBe(i18next.t('settings.ai.inactive.delete.doneRestart', { name: RESTORE_FAILED.displayName }));
  });

  it('warns that a corrupt row key is cleaned up at the next start', async () => {
    setupArena({ rows: [CORRUPT] });
    render(<InactiveCliList />);
    await screen.findByTestId('settings-ai-inactive-row');
    act(() => { screen.getByTestId('settings-ai-inactive-delete').click(); });
    expect(screen.getByTestId('settings-ai-inactive-delete-confirm-box').textContent)
      .toContain(i18next.t('settings.ai.inactive.delete.confirmUnreadable', { name: CORRUPT.displayName }));
  });

  it('shows the cause when deleting fails and keeps the row', async () => {
    setupArena({ rows: [RESTORE_FAILED], removeError: new Error('database is locked') });
    render(<InactiveCliList />);
    await screen.findByTestId('settings-ai-inactive-row');
    act(() => { screen.getByTestId('settings-ai-inactive-delete').click(); });
    await act(async () => { screen.getByTestId('settings-ai-inactive-delete-confirm').click(); });
    expect((await screen.findByTestId('settings-ai-inactive-delete-error')).textContent).toContain('database is locked');
    expect(screen.getAllByTestId('settings-ai-inactive-row')).toHaveLength(1);
  });
});
