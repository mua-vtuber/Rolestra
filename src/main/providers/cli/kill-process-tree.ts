/**
 * Stops a CLI child together with everything it started.
 *
 * Why a tree kill: on Windows an npm-installed CLI is a `.cmd` shim, so the
 * direct child is `cmd.exe`, which starts `node.exe` (the CLI's JS entry),
 * which may start a native binary (Codex). `child.kill()` terminates only
 * `cmd.exe` and leaves the rest running — still talking to the model and
 * spending the user's quota. On other platforms the child is spawned as a
 * process-group leader (`detached`, see {@link cliSpawnDetached}) so one
 * signal reaches the whole group.
 *
 * Rules this module keeps:
 * - A child that already exited is never touched: Windows can reuse its PID
 *   for an unrelated process tree, and `/T` would take that tree down.
 * - Repeated calls for one child share the first call's promise.
 * - Windows runs `taskkill.exe` from `%SystemRoot%\System32` by absolute
 *   path (no PATH lookup) with structured args and no shell, and never calls
 *   `child.kill()` first: killing `cmd.exe` first would cut the parent link
 *   `/T` follows and orphan the tree.
 * - A failure is logged with its cause and the promise rejects.
 */

import { execFile, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { KILL_GRACE_PERIOD_MS } from '../../../shared/timeouts';
import { tryGetLogger } from '../../log/logger-accessor';

/** taskkill's exit code when the PID no longer exists (the tree is already gone). */
const TASKKILL_PROCESS_NOT_FOUND_EXIT = 128;
/** errno for "no such process" from `process.kill`. */
const NO_SUCH_PROCESS = 'ESRCH';

const inFlight = new WeakMap<ChildProcess, Promise<void>>();

/** True once the child has exited (by code or by signal). */
export function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

/**
 * The `detached` spawn option for CLI children: a process-group leader off
 * Windows (so {@link killProcessTree} can signal the group). On Windows
 * `detached` would open a console window, and taskkill `/T` does not need it.
 */
export function cliSpawnDetached(): boolean {
  return process.platform !== 'win32';
}

/** Absolute path of taskkill.exe; throws naming `SystemRoot` when it is not set. */
export function taskkillPath(): string {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || systemRoot.trim().length === 0) {
    throw new Error('Cannot locate taskkill.exe: the SystemRoot environment variable is not set');
  }
  return path.win32.join(systemRoot, 'System32', 'taskkill.exe');
}

/**
 * Kills `child` and its descendants. Resolves once the kill is done (Windows:
 * taskkill finished; elsewhere: the group leader exited, or SIGKILL was sent
 * after the grace period). Rejects, after logging, when the kill failed.
 */
export function killProcessTree(child: ChildProcess): Promise<void> {
  const pending = inFlight.get(child);
  if (pending) return pending;
  if (hasExited(child)) return Promise.resolve();
  const pid = child.pid;
  // No PID means the spawn itself failed: nothing was started, nothing to stop.
  if (pid === undefined) return Promise.resolve();
  const kill = process.platform === 'win32' ? taskkillTree(pid) : signalGroup(child, pid);
  inFlight.set(child, kill);
  return kill;
}

function taskkillTree(pid: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let command: string;
    try {
      command = taskkillPath();
    } catch (error) {
      logKillFailure(pid, 'taskkill-path', error);
      reject(error);
      return;
    }
    execFile(command, ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true },
      (error, _stdout, stderr) => {
        if (!error) { resolve(); return; }
        if (error.code === TASKKILL_PROCESS_NOT_FOUND_EXIT) { resolve(); return; }
        const failure = new Error(
          `taskkill failed for PID ${pid} (code=${String(error.code)}): ${String(stderr).trim() || error.message}`,
          { cause: error },
        );
        logKillFailure(pid, 'taskkill', failure);
        reject(failure);
      });
  });
}

function signalGroup(child: ChildProcess, pid: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown): void => {
      if (settled) return;
      settled = true;
      if (error === undefined) resolve(); else reject(error);
    };
    child.once('exit', () => finish());
    try {
      process.kill(-pid, 'SIGTERM');
    } catch (error) {
      if (isNoSuchProcess(error)) { finish(); return; }
      logKillFailure(pid, 'sigterm', error);
      finish(error);
      return;
    }
    // A member that ignores SIGTERM is force-killed even after the leader exited.
    setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch (error) {
        if (!isNoSuchProcess(error)) {
          logKillFailure(pid, 'sigkill', error);
          finish(error);
          return;
        }
      }
      finish();
    }, KILL_GRACE_PERIOD_MS);
  });
}

function isNoSuchProcess(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === NO_SUCH_PROCESS;
}

function logKillFailure(pid: number, step: string, error: unknown): void {
  const cause = error instanceof Error ? error.message : String(error);
  const logger = tryGetLogger();
  if (logger) {
    logger.error({ component: 'cli-process', action: 'kill-process-tree', result: 'failure',
      metadata: { pid, step, cause } });
  } else {
    console.error(`[cli-process] process tree kill failed (pid=${pid}, step=${step}): ${cause}`);
  }
}
