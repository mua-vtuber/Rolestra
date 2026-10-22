import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CliProcessManager } from '../cli-process';
import { killProcessTree } from '../kill-process-tree';
import { CliSessionState } from '../cli-session-state';
import type { CliRuntimeConfig } from '../cli-provider';
import { asAbsolutePath } from '../../../../shared/absolute-path';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('../kill-process-tree', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../kill-process-tree')>();
  return { ...actual, killProcessTree: vi.fn(async () => undefined) };
});

function child(): ChildProcess {
  const proc = new EventEmitter();
  return Object.assign(proc, { exitCode: null, signalCode: null, kill: vi.fn(() => true) }) as unknown as ChildProcess;
}

const config: CliRuntimeConfig = {
  command: process.execPath, args: [], inputFormat: 'stdin-json', outputFormat: 'stream-json',
  sessionStrategy: 'persistent', hangTimeout: { first: 1000, subsequent: 1000 },
  cwd: asAbsolutePath(process.cwd(), 'test.cwd'),
};

afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

describe('persistent CLI process lifecycle', () => {
  it('stops a live persistent process as a whole tree, never with child.kill()', async () => {
    const proc = child();
    const manager = new CliProcessManager();
    manager.process = proc;
    await manager.kill();
    expect(killProcessTree).toHaveBeenCalledWith(proc);
    expect(proc.kill).not.toHaveBeenCalled();
    expect(manager.process).toBeNull();
  });

  it('does not touch a process that already exited (its PID may be reused)', async () => {
    const proc = child();
    Object.assign(proc, { exitCode: 0 });
    const manager = new CliProcessManager();
    manager.process = proc;
    await manager.kill();
    expect(killProcessTree).not.toHaveBeenCalled();
  });

  it('keeps the replacement process when the previous process exits late', async () => {
    vi.useFakeTimers();
    const { spawn } = await import('node:child_process');
    const previous = child();
    const replacement = child();
    vi.mocked(spawn).mockReturnValueOnce(previous).mockReturnValueOnce(replacement);
    const manager = new CliProcessManager();
    const first = manager.spawnPersistent(config, new CliSessionState());
    await vi.advanceTimersByTimeAsync(500);
    await first;
    await manager.kill();
    const second = manager.spawnPersistent(config, new CliSessionState());
    previous.emit('exit', 0, null);
    await vi.advanceTimersByTimeAsync(500);
    await second;
    expect(manager.process).toBe(replacement);
    await manager.kill();
    expect(killProcessTree).toHaveBeenLastCalledWith(replacement);
    expect(replacement.kill).not.toHaveBeenCalled();
  });

  it('rejects instead of waiting forever when startup exits before readiness', async () => {
    vi.useFakeTimers();
    const { spawn } = await import('node:child_process');
    const proc = child();
    vi.mocked(spawn).mockReturnValueOnce(proc);
    const manager = new CliProcessManager();
    const startup = manager.spawnPersistent(config, new CliSessionState());
    const settled = vi.fn();
    void startup.then(() => settled('resolved'), () => settled('rejected'));
    proc.emit('exit', 2, null);
    await vi.advanceTimersByTimeAsync(500);
    expect(settled).toHaveBeenCalledWith('rejected');
    expect(manager.process).toBeNull();
  });

  it('keeps the native missing-session diagnostic on early resume exit', async () => {
    vi.useFakeTimers();
    const { spawn } = await import('node:child_process');
    const proc = child();
    const stderr = new EventEmitter();
    Object.assign(stderr, { setEncoding: vi.fn() });
    Object.defineProperty(proc, 'stderr', { value: stderr });
    vi.mocked(spawn).mockReturnValueOnce(proc);
    const startup = new CliProcessManager().spawnPersistent(config, new CliSessionState());
    stderr.emit('data', 'No conversation found with session ID: saved-id\n');
    proc.emit('exit', 1, null);
    await expect(startup).rejects.toThrow('No conversation found with session ID');
  });
});
