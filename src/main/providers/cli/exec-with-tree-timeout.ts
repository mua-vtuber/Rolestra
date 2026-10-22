/**
 * Runs a short-lived CLI command (e.g. `--version`) with a time limit that
 * stops the whole process tree.
 *
 * `execFile`'s own `timeout` option calls `child.kill()`, which on Windows
 * ends only the `cmd.exe` wrapper of an npm `.cmd` shim and leaves the CLI
 * behind it running; and `execFile` does not pass `detached` through, so off
 * Windows the child could not lead its own process group. This uses `spawn`
 * (structured args, no shell) and routes the limit through
 * {@link killProcessTree}.
 */

import { spawn } from 'node:child_process';
import { cliSpawnDetached, killProcessTree } from './kill-process-tree';

/** Output kept per stream; a version probe prints a line or two. */
const OUTPUT_TAIL_CHARS = 64 * 1024;

export interface TreeTimeoutExecOptions {
  windowsVerbatimArguments?: boolean;
  timeoutMs: number;
}

export interface TreeTimeoutExecResult {
  /** The spawn failure (ENOENT, EACCES, ...) — the command never ran. */
  spawnError: NodeJS.ErrnoException | null;
  /** Exit code, or null when the process ended by signal or never ran. */
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  /** True when the time limit ran out and the tree was killed. */
  timedOut: boolean;
}

/**
 * Resolves with the command's outcome, `timedOut` set when the limit ran out.
 * Rejects only when the timed-out tree could not be killed (already logged
 * by {@link killProcessTree}).
 */
export function execWithTreeTimeout(
  command: string,
  args: string[],
  options: TreeTimeoutExecOptions,
): Promise<TreeTimeoutExecResult> {
  return new Promise<TreeTimeoutExecResult>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let stdout = '';
    let stderr = '';
    const child = spawn(command, args, {
      shell: false,
      windowsVerbatimArguments: options.windowsVerbatimArguments,
      windowsHide: true,
      detached: cliSpawnDetached(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const settle = (result: Omit<TreeTimeoutExecResult, 'stdout' | 'stderr' | 'timedOut'>): void => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({ ...result, stdout, stderr, timedOut });
    };
    child.stdout?.setEncoding('utf-8');
    child.stdout?.on('data', (chunk: string) => { stdout = (stdout + chunk).slice(-OUTPUT_TAIL_CHARS); });
    child.stderr?.setEncoding('utf-8');
    child.stderr?.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-OUTPUT_TAIL_CHARS); });
    child.on('error', (error: NodeJS.ErrnoException) => {
      settle({ spawnError: error, exitCode: null, signal: null });
    });
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      settle({ spawnError: null, exitCode: code, signal });
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child).then(undefined, (killError: unknown) => {
        if (settled) return;
        settled = true;
        reject(killError);
      });
    }, options.timeoutMs);
  });
}
