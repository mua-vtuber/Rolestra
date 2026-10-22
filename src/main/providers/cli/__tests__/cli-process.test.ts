import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { CliProcessManager } from '../cli-process';
import { buildCmdCommandLine } from '../windows-command';
import { killProcessTree } from '../kill-process-tree';
import type { CliRuntimeConfig } from '../cli-runtime-config';
import {
  asAbsolutePath,
  unsafeMarkAbsolute,
  type AbsolutePath,
} from '../../../../shared/absolute-path';

// ---------------------------------------------------------------------------
// Mock child_process.spawn and the tree kill (its own tests live in
// kill-process-tree.test.ts)
// ---------------------------------------------------------------------------

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: vi.fn(),
  };
});
vi.mock('../kill-process-tree', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../kill-process-tree')>();
  return { ...actual, killProcessTree: vi.fn(async () => undefined) };
});

/** A spawned child that has not exited yet. */
function fakeChild(): ChildProcess & EventEmitter {
  const proc = new EventEmitter();
  return Object.assign(proc, {
    exitCode: null, signalCode: null, pid: 1234,
    stdout: Object.assign(new EventEmitter(), { setEncoding: vi.fn() }),
    stderr: Object.assign(new EventEmitter(), { setEncoding: vi.fn() }),
    kill: vi.fn(() => true),
  }) as unknown as ChildProcess & EventEmitter;
}

// resolveWindowsCommand itself is covered in `windows-command.test.ts`; here we
// only assert that CliProcessManager routes its spawns through it.

// ===========================================================================
// CliProcessManager Windows resolution wiring
// ===========================================================================

describe('CliProcessManager Windows resolution wiring', () => {
  const originalPlatform = process.platform;

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  });

  it('per-turn spawn goes through resolveWindowsCommand (cmd.exe on Windows)', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const cp = await import('node:child_process');
    const mockSpawn = cp.spawn as unknown as ReturnType<typeof vi.fn>;
    mockSpawn.mockReset();
    mockSpawn.mockReturnValue({ on: vi.fn() });

    const manager = new CliProcessManager();
    const cwd = asAbsolutePath(
      mkdtempSync(path.join(tmpdir(), 'rolestra-cli-wire-')),
      'test.cwd',
    );
    try {
      manager.spawnPerTurn(
        {
          command: 'claude.cmd',
          args: [],
          inputFormat: 'pipe',
          outputFormat: 'raw-stdout',
          sessionStrategy: 'per-turn',
          hangTimeout: { first: 1000, subsequent: 1000 },
          cwd,
        },
        ['--add-dir', 'C:\\some dir'],
      );

      expect(mockSpawn).toHaveBeenCalledWith(
        'cmd.exe',
        [buildCmdCommandLine('claude.cmd', ['--add-dir', 'C:\\some dir'])],
        // The verbatim flag must travel with the pre-built command line; if it
        // is dropped, libuv quotes the line a second time and F01 returns.
        // No `detached` on Windows: it would open a console window.
        expect.objectContaining({ shell: false, windowsVerbatimArguments: true, detached: false }),
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

// ===========================================================================
// CliProcessManager.kill
// ===========================================================================

describe('CliProcessManager.kill', () => {
  let manager: CliProcessManager;

  beforeEach(() => {
    manager = new CliProcessManager();
    vi.mocked(killProcessTree).mockClear();
  });

  it('stops a live process as a whole tree and never calls child.kill()', async () => {
    const proc = fakeChild();
    manager.process = proc;

    await manager.kill();

    expect(killProcessTree).toHaveBeenCalledWith(proc);
    expect(proc.kill).not.toHaveBeenCalled();
    expect(manager.process).toBeNull();
  });

  it('propagates a failed tree kill instead of hiding it', async () => {
    const proc = fakeChild();
    manager.process = proc;
    vi.mocked(killProcessTree).mockRejectedValueOnce(new Error('taskkill failed for PID 1234'));

    await expect(manager.kill()).rejects.toThrow('taskkill failed for PID 1234');
  });

  it('does nothing when no process is assigned', async () => {
    await expect(manager.kill()).resolves.toBeUndefined();
    expect(killProcessTree).not.toHaveBeenCalled();
  });

  it('does nothing for a process that already exited', async () => {
    const proc = fakeChild();
    Object.assign(proc, { exitCode: 0 });
    manager.process = proc;

    await manager.kill();

    expect(killProcessTree).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// CliProcessManager.ping / check (`--version` through execWithTreeTimeout)
// ===========================================================================

type ProbeOutcome =
  | { spawnError: string }
  | { exitCode: number | null; signal?: NodeJS.Signals | null }
  | 'hang';

/** Makes every `--version` spawn end the given way on the next tick. */
function probeEndsWith(mockSpawn: ReturnType<typeof vi.fn>, outcome: ProbeOutcome): void {
  mockSpawn.mockImplementation(() => {
    const proc = fakeChild();
    setTimeout(() => {
      if (outcome === 'hang') return;
      if ('spawnError' in outcome) {
        proc.emit('error', Object.assign(new Error(`spawn ${outcome.spawnError}`), { code: outcome.spawnError }));
        return;
      }
      proc.emit('close', outcome.exitCode, outcome.signal ?? null);
    }, 0);
    return proc;
  });
}

const PROBE_CONFIG: CliRuntimeConfig = {
  command: 'claude', args: [], inputFormat: 'stdin-json', outputFormat: 'stream-json',
  sessionStrategy: 'persistent', hangTimeout: { first: 30000, subsequent: 15000 },
};

describe('CliProcessManager.ping', () => {
  let manager: CliProcessManager;
  let mockSpawn: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const cp = await import('node:child_process');
    mockSpawn = cp.spawn as unknown as ReturnType<typeof vi.fn>;
    mockSpawn.mockReset();
    manager = new CliProcessManager();
  });

  it('resolves true on successful exit', async () => {
    probeEndsWith(mockSpawn, { exitCode: 0 });
    expect(await manager.ping(PROBE_CONFIG)).toBe(true);
  });

  it('resolves false on ENOENT (command not found)', async () => {
    probeEndsWith(mockSpawn, { spawnError: 'ENOENT' });
    expect(await manager.ping({ ...PROBE_CONFIG, command: 'nonexistent-command' })).toBe(false);
  });

  it('resolves false on EACCES (permission denied)', async () => {
    probeEndsWith(mockSpawn, { spawnError: 'EACCES' });
    expect(await manager.ping({ ...PROBE_CONFIG, command: 'protected-command' })).toBe(false);
  });

  it('resolves false on a non-zero exit code', async () => {
    probeEndsWith(mockSpawn, { exitCode: 1 });
    expect(await manager.ping({ ...PROBE_CONFIG, command: 'quirky-cli' })).toBe(false);
  });
});

// QA Medium-1: the same probe, naming why it failed.
describe('CliProcessManager.check', () => {
  let manager: CliProcessManager;
  let mockSpawn: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const cp = await import('node:child_process');
    mockSpawn = cp.spawn as unknown as ReturnType<typeof vi.fn>;
    mockSpawn.mockReset();
    vi.mocked(killProcessTree).mockClear();
    manager = new CliProcessManager();
  });

  afterEach(() => { vi.useRealTimers(); });

  it('reports a non-zero exit rather than treating a failed wrapper as a working CLI', async () => {
    probeEndsWith(mockSpawn, { exitCode: 1 });
    expect(await manager.check(PROBE_CONFIG)).toEqual({ code: 'cli-failed', detail: 'exit=1' });
  });

  it('reports signal termination and unclassified execution failures', async () => {
    probeEndsWith(mockSpawn, { exitCode: null, signal: 'SIGTERM' });
    expect(await manager.check(PROBE_CONFIG)).toEqual({ code: 'cli-failed', detail: 'signal=SIGTERM' });
    probeEndsWith(mockSpawn, { exitCode: null });
    expect(await manager.check(PROBE_CONFIG)).toEqual({ code: 'cli-failed', detail: null });
  });

  it.runIf(process.platform === 'win32')('rejects a missing Windows command through the real cmd.exe wrapper', async () => {
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    mockSpawn.mockImplementation(actual.spawn);

    const failure = await manager.check({ ...PROBE_CONFIG, command: 'rolestra-missing-cli-935812' });

    expect(mockSpawn).toHaveBeenCalledWith('cmd.exe', expect.any(Array), expect.any(Object));
    expect(failure).toEqual({ code: 'cli-failed', detail: 'exit=1' });
  });

  it('says the command was not found or could not run', async () => {
    probeEndsWith(mockSpawn, { spawnError: 'ENOENT' });
    expect(await manager.check(PROBE_CONFIG)).toEqual({ code: 'cli-not-found', detail: 'ENOENT' });
    probeEndsWith(mockSpawn, { spawnError: 'EACCES' });
    expect(await manager.check(PROBE_CONFIG)).toEqual({ code: 'cli-failed', detail: 'EACCES' });
  });

  it('on timeout stops the whole process tree and reports a timeout', async () => {
    vi.useFakeTimers();
    probeEndsWith(mockSpawn, 'hang');
    vi.mocked(killProcessTree).mockImplementationOnce(async (proc) => {
      (proc as unknown as EventEmitter).emit('close', null, 'SIGTERM');
    });

    const pending = manager.check(PROBE_CONFIG);
    await vi.advanceTimersByTimeAsync(15_000);

    expect(await pending).toEqual({ code: 'timeout', detail: null });
    expect(killProcessTree).toHaveBeenCalledTimes(1);
    const spawned = mockSpawn.mock.results[0]?.value as ChildProcess;
    expect(spawned.kill).not.toHaveBeenCalled();
  });

  it('rejects when the timed-out tree could not be killed', async () => {
    vi.useFakeTimers();
    probeEndsWith(mockSpawn, 'hang');
    vi.mocked(killProcessTree).mockRejectedValueOnce(new Error('taskkill failed for PID 1234'));

    const pending = manager.check(PROBE_CONFIG);
    const assertion = expect(pending).rejects.toThrow('taskkill failed for PID 1234');
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });
});

// ===========================================================================
// CliProcessManager cwd enforcement
// ===========================================================================

describe('CliProcessManager cwd enforcement', () => {
  let manager: CliProcessManager;
  let mockSpawn: ReturnType<typeof vi.fn>;
  let cwd: AbsolutePath;
  let filePath: AbsolutePath;

  function makeConfig(overrides: Partial<CliRuntimeConfig> = {}): CliRuntimeConfig {
    return {
      command: 'echo',
      args: [],
      inputFormat: 'pipe',
      outputFormat: 'raw-stdout',
      sessionStrategy: 'per-turn',
      hangTimeout: { first: 1000, subsequent: 1000 },
      cwd,
      ...overrides,
    };
  }

  beforeEach(async () => {
    const cp = await import('node:child_process');
    mockSpawn = cp.spawn as unknown as ReturnType<typeof vi.fn>;
    mockSpawn.mockReset();
    manager = new CliProcessManager();
    cwd = asAbsolutePath(
      mkdtempSync(path.join(tmpdir(), 'rolestra-cli-cwd-')),
      'test.cwd',
    );
    filePath = asAbsolutePath(path.join(cwd, 'not-a-dir.txt'), 'test.filePath');
    writeFileSync(filePath, 'file');
    mockSpawn.mockReturnValue({
      on: vi.fn(),
    });
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it('passes resolved cwd to per-turn spawn', () => {
    manager.spawnPerTurn(makeConfig(), ['hello']);

    expect(mockSpawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({
        cwd: path.resolve(cwd),
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
      }),
    );
  });

  it('rejects missing cwd before spawning', () => {
    // brand 를 통과하지 못하는 값을 일부러 만든다 — spawn 직전 runtime 가드가
    // 살아 있는지 보는 테스트다. 타입만 믿고 가드를 지우면, 브랜드가 없는
    // 옛 호출자가 하나라도 남아 있을 때 빈 cwd 가 그대로 spawn 으로 간다.
    const emptyCwd = unsafeMarkAbsolute('');
    expect(() => manager.spawnPerTurn(makeConfig({ cwd: emptyCwd }), [])).toThrow(
      /cwd required/,
    );
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it('rejects file cwd before spawning', () => {
    expect(() => manager.spawnPerTurn(makeConfig({ cwd: filePath }), [])).toThrow(
      /not a directory/,
    );
    expect(mockSpawn).not.toHaveBeenCalled();
  });
});
