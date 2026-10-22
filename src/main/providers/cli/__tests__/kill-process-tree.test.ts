/**
 * killProcessTree — stops a CLI child together with everything it started.
 *
 * Unit part: execFile / process.kill / platform are swapped out.
 * Real part (Windows only): an npm-style `.cmd` shim whose node script starts
 * a long-lived grandchild, the exact shape that `child.kill()` used to leave
 * running (cmd.exe -> node.exe -> codex.exe).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: vi.fn() };
});

import { execFile } from 'node:child_process';
import { cliSpawnDetached, hasExited, killProcessTree, taskkillPath } from '../kill-process-tree';
import { KILL_GRACE_PERIOD_MS } from '../../../../shared/timeouts';

const IS_WINDOWS = process.platform === 'win32';
const ORIGINAL_PLATFORM = process.platform;
const ORIGINAL_SYSTEM_ROOT = process.env.SystemRoot;

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform });
}

function fakeChild(pid = 1234): ChildProcess & EventEmitter {
  const proc = new EventEmitter();
  return Object.assign(proc, {
    pid, exitCode: null, signalCode: null, kill: vi.fn(() => true),
  }) as unknown as ChildProcess & EventEmitter;
}

type ExecCallback = (error: (Error & { code?: number | string }) | null, stdout: string, stderr: string) => void;

/** Makes the next taskkill call end with `error` (null = success). */
function taskkillEndsWith(error: (Error & { code?: number | string }) | null, stderr = ''): void {
  vi.mocked(execFile).mockImplementation(((...args: unknown[]) => {
    const cb = args[args.length - 1] as ExecCallback;
    setTimeout(() => cb(error, '', stderr), 0);
    return new EventEmitter() as unknown as ChildProcess;
  }) as unknown as typeof execFile);
}

describe('killProcessTree (unit)', () => {
  beforeEach(() => {
    vi.mocked(execFile).mockReset();
  });

  afterEach(() => {
    setPlatform(ORIGINAL_PLATFORM);
    if (ORIGINAL_SYSTEM_ROOT === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = ORIGINAL_SYSTEM_ROOT;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('on Windows', () => {
    beforeEach(() => {
      setPlatform('win32');
      process.env.SystemRoot = 'C:\\Windows';
    });

    it('runs taskkill by absolute path with /T /F and no shell, never child.kill()', async () => {
      taskkillEndsWith(null);
      const child = fakeChild(1234);

      await killProcessTree(child);

      expect(execFile).toHaveBeenCalledTimes(1);
      expect(execFile).toHaveBeenCalledWith(
        'C:\\Windows\\System32\\taskkill.exe',
        ['/PID', '1234', '/T', '/F'],
        expect.objectContaining({ shell: false, windowsHide: true }),
        expect.any(Function),
      );
      expect(child.kill).not.toHaveBeenCalled();
    });

    it('never touches a child that already exited (its PID may belong to someone else now)', async () => {
      const exitedByCode = Object.assign(fakeChild(), { exitCode: 0 });
      const exitedBySignal = Object.assign(fakeChild(), { signalCode: 'SIGTERM' });

      await killProcessTree(exitedByCode);
      await killProcessTree(exitedBySignal);

      expect(execFile).not.toHaveBeenCalled();
    });

    it('runs once for repeated calls and shares the result', async () => {
      taskkillEndsWith(null);
      const child = fakeChild();

      const first = killProcessTree(child);
      const second = killProcessTree(child);

      expect(second).toBe(first);
      await Promise.all([first, second]);
      expect(execFile).toHaveBeenCalledTimes(1);
    });

    it('treats "process not found" (exit 128) as already gone', async () => {
      taskkillEndsWith(Object.assign(new Error('Command failed'), { code: 128 }));
      await expect(killProcessTree(fakeChild())).resolves.toBeUndefined();
    });

    it('rejects with the cause for any other taskkill failure', async () => {
      taskkillEndsWith(Object.assign(new Error('Command failed'), { code: 1 }), 'ERROR: Access is denied.');
      const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const failure = killProcessTree(fakeChild(77));

      await expect(failure).rejects.toThrow(/taskkill failed for PID 77 \(code=1\): ERROR: Access is denied\./);
      await expect(failure).rejects.toHaveProperty('cause.code', 1);
      expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('pid=77'));
    });

    it('throws naming SystemRoot when it is missing, without a PATH lookup', async () => {
      delete process.env.SystemRoot;
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      expect(() => taskkillPath()).toThrow(/SystemRoot/);
      await expect(killProcessTree(fakeChild())).rejects.toThrow(/SystemRoot/);
      expect(execFile).not.toHaveBeenCalled();
    });

    it('does not spawn CLI children detached (a console window would open)', () => {
      expect(cliSpawnDetached()).toBe(false);
    });
  });

  describe('off Windows', () => {
    beforeEach(() => { setPlatform('linux'); });

    it('spawns CLI children as process-group leaders', () => {
      expect(cliSpawnDetached()).toBe(true);
    });

    it('sends SIGTERM to the group, then SIGKILL after the grace period', async () => {
      vi.useFakeTimers();
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
      const child = fakeChild(4321);

      const done = killProcessTree(child);
      expect(kill).toHaveBeenCalledWith(-4321, 'SIGTERM');
      expect(kill).not.toHaveBeenCalledWith(-4321, 'SIGKILL');

      await vi.advanceTimersByTimeAsync(KILL_GRACE_PERIOD_MS);
      expect(kill).toHaveBeenCalledWith(-4321, 'SIGKILL');
      await expect(done).resolves.toBeUndefined();
      expect(child.kill).not.toHaveBeenCalled();
      expect(execFile).not.toHaveBeenCalled();
    });

    it('resolves when the group leader exits and treats a vanished group as done', async () => {
      vi.useFakeTimers();
      const kill = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
        if (signal === 'SIGKILL') throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
        return true;
      });
      const child = fakeChild(4321);

      const done = killProcessTree(child);
      child.emit('exit', null, 'SIGTERM');
      await expect(done).resolves.toBeUndefined();

      await vi.advanceTimersByTimeAsync(KILL_GRACE_PERIOD_MS);
      expect(kill).toHaveBeenCalledWith(-4321, 'SIGKILL');
    });

    it('rejects when the group cannot be signalled', async () => {
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
      });
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(killProcessTree(fakeChild(9))).rejects.toThrow('kill EPERM');
    });
  });

  it('hasExited reads the exit code and the signal', () => {
    expect(hasExited(fakeChild())).toBe(false);
    expect(hasExited(Object.assign(fakeChild(), { exitCode: 1 }))).toBe(true);
    expect(hasExited(Object.assign(fakeChild(), { signalCode: 'SIGKILL' }))).toBe(true);
  });
});

// ===========================================================================
// Real process tree behind an npm-style .cmd shim (Windows only)
// ===========================================================================

describe.skipIf(!IS_WINDOWS)('killProcessTree on a real .cmd shim tree', () => {
  let rootDir: string;
  let shimPath: string;
  /** Direct children: cleaned up as a tree, and only while they have not exited. */
  const children: ChildProcess[] = [];
  /** Grandchild PIDs, checked right after each test. */
  const grandchildren: number[] = [];

  beforeEach(async () => {
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    vi.mocked(execFile).mockImplementation(actual.execFile);
    rootDir = mkdtempSync(path.join(tmpdir(), 'rolestra-kill-tree-'));
    shimPath = path.join(rootDir, 'fake-cli.cmd');
    // Same shape npm generates for a bin: a .cmd that forwards to node.
    writeFileSync(shimPath, '@echo off\r\nnode "%~dp0parent.js" %*\r\n', 'utf-8');
    // parent.js starts a long-lived grandchild (like codex.js -> codex.exe),
    // prints its PID, and stays alive itself.
    writeFileSync(path.join(rootDir, 'parent.js'), [
      "const { spawn } = require('node:child_process');",
      "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      'process.stdout.write(`GRANDCHILD=${grandchild.pid}\\n`);',
      'setInterval(() => {}, 1000);',
    ].join('\n'), 'utf-8');
  });

  afterEach(async () => {
    for (const child of children.splice(0)) {
      if (!hasExited(child)) await killProcessTree(child);
    }
    for (const pid of grandchildren.splice(0)) {
      if (isAlive(pid)) process.kill(pid, 'SIGKILL');
    }
    // Windows releases a dead process's handle on its working folder a moment
    // after the process ends; under a busy full test run the first delete can
    // land in that gap (EPERM/EBUSY). rmSync's own retry options exist for this.
    rmSync(rootDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  function isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
      throw error;
    }
  }

  async function waitUntilGone(pid: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!isAlive(pid)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return !isAlive(pid);
  }

  function grandchildPid(text: string): number | null {
    const match = /GRANDCHILD=(\d+)/.exec(text);
    return match?.[1] ? Number(match[1]) : null;
  }

  async function runtimeConfig() {
    const { asAbsolutePath } = await import('../../../../shared/absolute-path');
    return {
      command: shimPath, args: [], inputFormat: 'pipe' as const, outputFormat: 'raw-stdout' as const,
      sessionStrategy: 'per-turn' as const, hangTimeout: { first: 20_000, subsequent: 20_000 },
      cwd: asAbsolutePath(rootDir, 'test.cwd'),
    };
  }

  it('removes cmd.exe, node and the grandchild, where child.kill() left the grandchild', async () => {
    const { CliProcessManager } = await import('../cli-process');
    const child = new CliProcessManager().spawnPerTurn(await runtimeConfig(), []);
    children.push(child);

    const pid = await new Promise<number>((resolve, reject) => {
      let out = '';
      child.stdout?.setEncoding('utf-8');
      child.stdout?.on('data', (chunk: string) => {
        out += chunk;
        const found = grandchildPid(out);
        if (found !== null) resolve(found);
      });
      child.on('error', reject);
      setTimeout(() => reject(new Error(`no grandchild PID within 15s; stdout=${out}`)), 15_000);
    });
    grandchildren.push(pid);
    expect(isAlive(pid)).toBe(true);

    await killProcessTree(child);

    expect(await waitUntilGone(pid, 5_000)).toBe(true);
  }, 30_000);

  it('aborting a per-turn CliProvider.streamCompletion removes the grandchild', async () => {
    const { CliProvider } = await import('../cli-provider');
    const { consensusOnlyCliWorkspace } = await import('../cli-workspace');
    const config = await runtimeConfig();
    const provider = new CliProvider({
      id: 'kill-tree-test', displayName: 'Kill tree test', type: 'cli', model: 'test-model',
      capabilities: ['streaming'],
      config: {
        type: 'cli', command: config.command, args: [], inputFormat: config.inputFormat,
        outputFormat: config.outputFormat, sessionStrategy: config.sessionStrategy,
        hangTimeout: config.hangTimeout, model: 'test-model',
      },
      cliConfig: config,
    });
    const controller = new AbortController();
    const stream = provider.streamCompletion([{ role: 'user', content: 'hi' }], '',
      { cliWorkspace: consensusOnlyCliWorkspace(rootDir) }, controller.signal);

    let out = '';
    let pid: number | null = null;
    for await (const token of stream) {
      out += token;
      pid = grandchildPid(out);
      if (pid !== null) {
        grandchildren.push(pid);
        controller.abort();
      }
    }
    if (pid === null) throw new Error(`no grandchild PID; stdout=${out}`);

    expect(await waitUntilGone(pid, 5_000)).toBe(true);
  }, 30_000);
});
