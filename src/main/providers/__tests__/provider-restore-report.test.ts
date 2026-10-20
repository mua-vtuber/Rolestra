/**
 * Restore report of `restoreProvidersFromDb` (spec 2026-10-20 4-3): restored,
 * deliberately skipped and failed rows are told apart, and every failure is
 * written through the logger passed in, never to the console.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StructuredLogger } from '../../log/structured-logger';
import { LOG_ERROR_CAUSE_MAX_CHARS } from '../../channels/chat-limits';

const mocks = vi.hoisted(() => ({
  createProvider: vi.fn(),
  register: vi.fn(),
  loadAllProviders: vi.fn((): unknown[] => []),
}));
vi.mock('../factory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../factory')>()),
  createProvider: mocks.createProvider,
}));
vi.mock('../provider-repository', () => ({ loadAllProviders: mocks.loadAllProviders }));
vi.mock('../registry', () => ({ providerRegistry: { register: mocks.register } }));

import { restoreProvidersFromDb } from '../provider-restore';

function apiRow(id: string) {
  return {
    id, displayName: `AI ${id}`, persona: '',
    configJson: JSON.stringify({ type: 'api', endpoint: 'https://api.example.com', apiKeyRef: 'ref', model: 'model-a' }),
    roles: '[]', skillOverrides: null, isDepartmentHead: '{}',
  };
}

function cliRow(id: string, command: string) {
  return { ...apiRow(id), configJson: JSON.stringify({ type: 'cli', command, args: [] }) };
}

describe('provider restore report', () => {
  let logger: StructuredLogger;
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logger = new StructuredLogger({ console: false, level: 'debug' });
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    mocks.createProvider.mockImplementation((options: { id: string }) => ({
      id: options.id, warmup: vi.fn(async () => undefined),
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mocks.createProvider.mockReset();
    mocks.register.mockReset();
  });

  it('sorts restored, skipped and failed rows into the report and logs the failure cause', () => {
    mocks.loadAllProviders.mockReturnValueOnce([
      apiRow('ok'), cliRow('legacy', 'unknown-helper'), { ...apiRow('broken'), roles: '{not json' },
    ]);
    const report = restoreProvidersFromDb(logger);
    expect(report).toEqual({
      restored: ['ok'],
      skipped: [{ providerId: 'legacy', reason: 'unsupported_cli' }],
      failed: [{ providerId: 'broken', cause: expect.stringContaining('providers.roles for broken') }],
    });
    const failures = logger.getEntries({ level: 'error' }).filter((e) => e.action === 'restore-failed');
    expect(failures.map((e) => (e.metadata as { providerId: string }).providerId)).toEqual(['broken']);
    expect(failures[0]?.component).toBe('provider-restore');
    expect((failures[0]?.metadata as { cause: string }).cause).toContain('providers.roles for broken');
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('reports a row whose stored config JSON is broken as failed, not skipped', () => {
    mocks.loadAllProviders.mockReturnValueOnce([{ ...apiRow('bad-config'), configJson: '{"type":' }, apiRow('ok')]);
    const report = restoreProvidersFromDb(logger);
    expect(report).toEqual({ restored: ['ok'], skipped: [], failed: [{ providerId: 'bad-config', cause: expect.any(String) }] });
    const failures = logger.getEntries({ level: 'error' }).filter((e) => e.action === 'restore-failed');
    expect(failures.map((e) => (e.metadata as { providerId: string }).providerId)).toEqual(['bad-config']);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('reports a provider that the factory refuses to build as failed', () => {
    mocks.loadAllProviders.mockReturnValueOnce([apiRow('refused')]);
    mocks.createProvider.mockImplementationOnce(() => { throw new Error('unknown provider type'); });
    expect(restoreProvidersFromDb(logger)).toEqual({ restored: [], skipped: [], failed: [{ providerId: 'refused', cause: 'unknown provider type' }] });
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it('caps the logged cause at the shared log cause length', () => {
    mocks.loadAllProviders.mockReturnValueOnce([apiRow('wordy')]);
    mocks.createProvider.mockImplementationOnce(() => { throw new Error('x'.repeat(LOG_ERROR_CAUSE_MAX_CHARS * 2)); });
    const report = restoreProvidersFromDb(logger);
    const failure = logger.getEntries({ level: 'error' }).find((e) => e.action === 'restore-failed');
    expect((failure?.metadata as { cause: string }).cause).toHaveLength(LOG_ERROR_CAUSE_MAX_CHARS);
    expect(report.failed[0]?.cause).toHaveLength(LOG_ERROR_CAUSE_MAX_CHARS);
  });

  it('returns an empty report when nothing is stored', () => {
    mocks.loadAllProviders.mockReturnValueOnce([]);
    expect(restoreProvidersFromDb(logger)).toEqual({ restored: [], skipped: [], failed: [] });
  });
});
