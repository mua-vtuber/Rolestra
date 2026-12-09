import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockExecFileAsync, mockVersionProbe } = vi.hoisted(() => ({
  mockExecFileAsync: vi.fn(),
  mockVersionProbe: vi.fn(),
}));

vi.mock('child_process', () => ({ execFile: mockExecFileAsync }));
vi.mock('util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('util')>()),
  promisify: () => mockExecFileAsync,
}));
// `--version` goes through the tree-killing time limit, not execFile's own timeout.
vi.mock('../../../providers/cli/exec-with-tree-timeout', () => ({ execWithTreeTimeout: mockVersionProbe }));

import { handleProviderDetectCli } from '../cli-detect-handler';
import { CLI_VERSION_TIMEOUT_MS } from '../../../../shared/timeouts';

function versionResult(stdout: string, overrides: Record<string, unknown> = {}) {
  return { spawnError: null, exitCode: 0, signal: null, stdout, stderr: '', timedOut: false, ...overrides };
}

describe('cli-detect-handler', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('detects Claude without probing Gemini CLI', async () => {
    mockExecFileAsync
      .mockResolvedValueOnce({ stdout: '/usr/bin/claude\n', stderr: '' })
      .mockRejectedValueOnce(new Error('not found')); // codex
    mockVersionProbe.mockResolvedValueOnce(versionResult('1.0.5\n'));

    const result = await handleProviderDetectCli();
    expect(result.detected).toEqual([expect.objectContaining({
      command: 'claude', displayName: 'Claude Code', version: '1.0.5', path: '/usr/bin/claude',
    })]);
    expect(JSON.stringify(mockExecFileAsync.mock.calls)).not.toContain('gemini');
    // On Windows the args may be folded into one cmd.exe command line, so look for the flag in the joined args.
    const [, probeArgs, probeOptions] = mockVersionProbe.mock.calls[0] as [string, string[], { timeoutMs: number }];
    expect(probeArgs.join(' ')).toContain('--version');
    expect(probeOptions.timeoutMs).toBe(CLI_VERSION_TIMEOUT_MS);
  });

  it('returns empty when supported CLIs are absent', async () => {
    mockExecFileAsync.mockRejectedValue(new Error('not found'));
    expect((await handleProviderDetectCli()).detected).toEqual([]);
    expect(mockVersionProbe).not.toHaveBeenCalled();
  });

  it.each([
    ['timed out (the tree was killed)', versionResult('', { timedOut: true, exitCode: null })],
    ['exited non-zero', versionResult('boom\n', { exitCode: 1 })],
    ['could not start', versionResult('', { spawnError: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }), exitCode: null })],
  ])('lists a detected CLI without a version when the version probe %s', async (_label, probe) => {
    mockExecFileAsync
      .mockResolvedValueOnce({ stdout: '/usr/bin/claude\n', stderr: '' })
      .mockRejectedValueOnce(new Error('not found'));
    mockVersionProbe.mockResolvedValueOnce(probe);
    const result = await handleProviderDetectCli();
    expect(result.detected).toEqual([expect.objectContaining({
      command: 'claude', path: '/usr/bin/claude', version: undefined,
    })]);
  });

  it('detects Claude and Codex together without Gemini', async () => {
    mockExecFileAsync
      .mockResolvedValueOnce({ stdout: '/usr/bin/claude\n', stderr: '' })
      .mockResolvedValueOnce({ stdout: '/usr/bin/codex\n', stderr: '' });
    mockVersionProbe
      .mockResolvedValueOnce(versionResult('1.0.5\n'))
      .mockResolvedValueOnce(versionResult('0.3.0\n'));
    const result = await handleProviderDetectCli();
    expect(result.detected.map((d) => d.command)).toEqual(['claude', 'codex']);
    expect(JSON.stringify(mockExecFileAsync.mock.calls)).not.toContain('gemini');
  });

  it('detects the Antigravity CLI (agy) with its version', async () => {
    mockExecFileAsync
      .mockRejectedValueOnce(new Error('not found')) // claude
      .mockRejectedValueOnce(new Error('not found')) // codex
      .mockResolvedValueOnce({ stdout: '/usr/local/bin/agy\n', stderr: '' });
    mockVersionProbe.mockResolvedValueOnce(versionResult('1.5.27\n'));
    const result = await handleProviderDetectCli();
    expect(result.detected).toEqual([expect.objectContaining({
      command: 'agy', displayName: 'Antigravity CLI', version: '1.5.27',
    })]);
  });

  it('does not attempt to detect the unregistrable aider CLI', async () => {
    mockExecFileAsync.mockRejectedValue(new Error('not found'));
    await handleProviderDetectCli();
    expect(JSON.stringify(mockExecFileAsync.mock.calls)).not.toContain('aider');
  });
});
