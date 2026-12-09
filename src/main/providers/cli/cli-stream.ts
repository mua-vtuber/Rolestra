/**
 * CLI stream reader — reads stdout from child processes as async generators.
 *
 * Provides two reading strategies:
 * - readStdout: chunk-based reading for per-turn processes (stops on close)
 * - readPersistentResponse: line-buffered reading with boundary detection
 *   for persistent processes (stops on response boundary, process stays alive);
 *   its body lives in cli-persistent-reader.ts
 *
 * Both strategies use CliOutputParser for token processing and
 * CliSessionState for hang timeout management.
 * The hang timer is re-armed on every stdout chunk, but the shorter
 * `subsequent` budget only takes over once the first parsed text token
 * has been yielded to the consumer — meta events (stream-json `init`,
 * tool events) keep the longer `first` budget in force.
 *
 * When the output format is stream-json (e.g. Claude Code), the streamer
 * also intercepts permission_request events and suspends the hang timer
 * while waiting for the user to respond via the onPermissionRequest callback
 * (cli-stream-permission.ts).
 */

import type { ChildProcess } from 'node:child_process';
import type { CliRuntimeConfig } from './cli-runtime-config';
import type { CliOutputParser } from './cli-output-parser';
import type { CliSessionState } from './cli-session-state';
import { cliSpawnFailure } from './cli-failure-patterns';
import { answerPermissionRequest, type CliStreamerCallbacks } from './cli-stream-permission';
import { readPersistentResponse } from './cli-persistent-reader';
import { guardToolCallLine } from './cli-tool-call-guard';

export type { CliStreamerCallbacks } from './cli-stream-permission';

export class CliStreamer {
  constructor(
    private readonly parser: CliOutputParser,
    private readonly sessionState: CliSessionState,
  ) {}

  /**
   * Read stdout chunks from a child process as an async generator.
   *
   * Used for per-turn processes and persistent fallback. Stops when
   * the process exits or the abort signal fires.
   *
   * When config.outputFormat is 'stream-json' and callbacks.onPermissionRequest
   * is provided, permission_request events are intercepted: the hang timer is
   * suspended, the callback is awaited, and the response is written to child.stdin.
   */
  async *readStdout(
    child: ChildProcess,
    config: CliRuntimeConfig,
    signal?: AbortSignal,
    callbacks?: CliStreamerCallbacks,
  ): AsyncGenerator<string> {
    if (!child.stdout) {
      return;
    }

    const stdout = child.stdout;
    let lineBuffer = '';
    const bufferJsonLines = !config.outputParser
      && (config.outputFormat === 'stream-json' || config.outputFormat === 'jsonl');
    let hangTimer: ReturnType<typeof setTimeout> | null = null;
    let done = false;

    const cleanup = (): void => {
      if (hangTimer) {
        clearTimeout(hangTimer);
        hangTimer = null;
      }
      done = true;
      signal?.removeEventListener('abort', onAbort);
    };

    // Create an async iterator from the stream events
    const chunks: string[] = [];
    let resolveWait: (() => void) | null = null;
    let rejectWait: ((err: Error) => void) | null = null;

    const onAbort = (): void => {
      cleanup();
      resolveWait?.();
      resolveWait = null;
      rejectWait = null;
    };

    const resetHangTimer = (): void => {
      if (hangTimer) {
        clearTimeout(hangTimer);
      }
      const timeoutMs = this.sessionState.getHangTimeout(config);
      hangTimer = setTimeout(() => {
        cleanup();
        if (rejectWait) {
          rejectWait(
            new Error(
              `CLI response hang timeout (${config.command}, ${config.sessionStrategy}, ${timeoutMs}ms)`,
            ),
          );
        }
      }, timeoutMs);
    };

    // The `first` -> `subsequent` hang budget switch is driven by the first
    // text token actually handed to the consumer, not by the first stdout
    // chunk: a stream-json `init` or tool event proves the process is alive
    // while the model may still be thinking for far longer than the short
    // `subsequent` budget.
    const markTextYielded = (): void => {
      if (!this.sessionState.isFirstResponse) return;
      this.sessionState.markTextYielded();
      if (!done && hangTimer) resetHangTimer();
    };

    stdout.setEncoding('utf-8');
    stdout.on('data', (chunk: string) => {
      if (bufferJsonLines) {
        lineBuffer += chunk;
        const lastNewline = lineBuffer.lastIndexOf('\n');
        if (lastNewline >= 0) {
          chunks.push(lineBuffer.slice(0, lastNewline + 1));
          lineBuffer = lineBuffer.slice(lastNewline + 1);
        }
      } else {
        chunks.push(chunk);
      }
      resetHangTimer();
      if (resolveWait) {
        resolveWait();
        resolveWait = null;
        rejectWait = null;
      }
    });

    // `close`, not `exit`: `close` comes after the process ended AND its
    // stdout/stderr closed, so the last stdout chunk is never lost (spec
    // 2026-12-09 C2). If `close` never comes, the hang timer still ends it.
    child.on('close', () => {
      if (lineBuffer) { chunks.push(lineBuffer); lineBuffer = ''; }
      cleanup();
      if (resolveWait) {
        resolveWait();
        resolveWait = null;
        rejectWait = null;
      }
    });

    child.on('error', (err) => {
      cleanup();
      if (rejectWait) {
        rejectWait(cliSpawnFailure(err));
        resolveWait = null;
        rejectWait = null;
      }
    });

    // Start hang timer for first chunk
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    if (!done) resetHangTimer();

    try {
      while (!done || chunks.length > 0) {
        if (signal?.aborted) {
          return;
        }

        if (chunks.length === 0 && !done) {
          // Wait for data or completion
          await new Promise<void>((resolve, reject) => {
            resolveWait = resolve;
            rejectWait = reject;
          });
        }

        // Drain all available chunks
        while (chunks.length > 0) {
          const chunk = chunks.shift();
          if (chunk === undefined) break;
          // With a tool-call watch, every line is checked before any of its
          // text is read (spec 2026-12-09 §5), so lines go one at a time.
          const units = config.detectToolCall ? splitLines(chunk) : [chunk];
          for (const raw of units) {
            if (config.detectToolCall) await guardToolCallLine(child, config, raw);

            // For stream-json format, intercept permission_request events
            if (
              config.outputFormat === 'stream-json' &&
              callbacks?.onPermissionRequest
            ) {
              const { tokens, permissionRequest } = this.parser.parseStreamJsonWithPermission(raw);
              if (tokens) {
                yield tokens;
                markTextYielded();
              }

              if (permissionRequest !== null) {
                // Suspend hang timer while waiting for user response
                if (hangTimer) { clearTimeout(hangTimer); hangTimer = null; }
                await answerPermissionRequest(child, callbacks.onPermissionRequest, permissionRequest);
                // Resume hang timer
                if (!done) resetHangTimer();
              }
            } else {
              const parsed = this.parser.parseOutputChunk(raw, config);
              if (parsed) {
                yield parsed;
                markTextYielded();
              }
            }
          }
        }
      }
    } finally {
      cleanup();
    }
  }

  /**
   * Read persistent process stdout line-by-line with boundary detection.
   * See {@link readPersistentResponse} in cli-persistent-reader.ts.
   */
  readPersistentResponse(
    proc: ChildProcess,
    config: CliRuntimeConfig,
    signal?: AbortSignal,
    callbacks?: CliStreamerCallbacks,
  ): AsyncGenerator<string> {
    return readPersistentResponse(this.parser, this.sessionState, proc, config, signal, callbacks);
  }
}

/** Non-empty lines of a line-buffered chunk (a final partial line included). */
function splitLines(chunk: string): string[] {
  return chunk.split('\n').filter((line) => line.trim().length > 0);
}
