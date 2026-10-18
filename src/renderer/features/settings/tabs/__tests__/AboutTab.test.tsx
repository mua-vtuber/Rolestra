// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '../../../../i18n';
import { i18next } from '../../../../i18n';
import { APP_VERSION } from '../../../../../shared/constants';
import { AboutTab } from '../AboutTab';

describe('AboutTab', () => {
  beforeEach(async () => {
    await i18next.changeLanguage('ko');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the real app version and the platform from the preload bridge', () => {
    vi.stubGlobal('arena', { platform: 'win32' });
    render(<AboutTab />);
    expect(screen.getByTestId('settings-about-version').textContent).toBe(APP_VERSION);
    expect(screen.getByTestId('settings-about-platform').textContent).toBe('win32');
  });

  it('shows the director, makers and license rows', () => {
    vi.stubGlobal('arena', { platform: 'win32' });
    render(<AboutTab />);
    expect(screen.getByText('감독')).toBeTruthy();
    expect(screen.getByTestId('settings-about-director').textContent).toBe('Mua_VTuber');
    expect(screen.getByText('제작')).toBeTruthy();
    expect(screen.getByTestId('settings-about-makers').textContent).toBe('Claude Code, Codex');
    expect(screen.getByText('라이선스')).toBeTruthy();
    expect(screen.getByTestId('settings-about-license').textContent).toBe('MIT');
  });

  it('opens the bundled MIT license text from the view button and closes it', async () => {
    vi.stubGlobal('arena', { platform: 'win32' });
    const user = userEvent.setup();
    render(<AboutTab />);
    expect(screen.queryByTestId('settings-about-license-dialog')).toBeNull();

    await user.click(screen.getByTestId('settings-about-license-view'));
    const text = screen.getByTestId('settings-about-license-text').textContent ?? '';
    expect(text).toContain('MIT License');
    expect(text).toContain('Copyright (c) 2026 Mua_VTuber');
    expect(screen.getByText('MIT 라이선스')).toBeTruthy();

    await user.click(screen.getByTestId('settings-about-license-close'));
    expect(screen.queryByTestId('settings-about-license-dialog')).toBeNull();
  });

  it('throws a named error instead of showing a placeholder when the bridge is missing', () => {
    vi.stubGlobal('arena', undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<AboutTab />)).toThrow('window.arena.platform is not available');
  });
});
