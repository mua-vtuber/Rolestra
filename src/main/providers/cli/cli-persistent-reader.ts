/**
 * Persistent-process stdout reader: line-buffered, stops at the response
 * boundary while the process stays alive for the next turn.
 *
 * Split out of cli-stream.ts; `CliStreamer.readPersistentResponse` delegates
 * here. The hang-budget rule is the same as the per-turn reader: only a text
 * token yielded to the consumer shortens the budget from `first` to
 * `subsequent`.
 */

import type { ChildProcess } from 'node:child_process';
import type { CliRuntimeConfig } from './cli-runtime-config';
import type { CliOutputParser } from './cli-output-parser';
import type { CliSessionState } from './cli-session-state';
import { answerPermissionRequest, type CliStreamerCallbacks } from './cli-stream-permission';
import { guardToolCallLine } from './cli-tool-call-guard';

/**
 * Read persistent process stdout line-by-line with boundary detection.
 *
 * Unlike the per-turn reader (chunk-based, stops on process exit), this:
 * - Buffers partial lines for reliable JSON parsing
 * - Extracts session ID from response events
 * - Stops when responseBoundary matches (e.g., {"type":"result"})
 * - Properly removes event listeners (process stays alive between turns)
 *
 * When config.outputFormat is 'stream-json' and callbacks.onPermissionRequest
 * is provided, permission_request events are intercepted the same way as in
 * the per-turn reader.
 */
export async function* readPersistentResponse(
  parser: CliOutputParser,
  sessionState: CliSessionState,
  proc: ChildProcess,
  config: CliRuntimeConfig,
  signal?: AbortSignal,
  callbacks?: CliStreamerCallbacks,
): AsyncGenerator<string> {
  if (!proc.stdout) return;

  const stdout = proc.stdout;
  let lineBuffer = '';
  let hangTimer: ReturnType<typeof setTimeout> | null = null;
  let done = false;
  let resolveWait: (() => void) | null = null;
  let rejectWait: ((err: Error) => void) | null = null;
  const pendingLines: string[] = [];

  const cleanup = (): void => {
    if (hangTimer) { clearTimeout(hangTimer); hangTimer = null; }
    done = true;
    stdout.removeListener('data', onData);
    proc.removeListener('exit', onExit);
    proc.removeListener('error', onError);
    signal?.removeEventListener('abort', onAbort);
  };

  const resetHangTimer = (): void => {
    if (hangTimer) clearTimeout(hangTimer);
    const timeoutMs = sessionState.getHangTimeout(config);
    hangTimer = setTimeout(() => {
      cleanup();
      rejectWait?.(
        new Error(`CLI response hang timeout (${config.command}, persistent, ${timeoutMs}ms)`),
      );
    }, timeoutMs);
  };

  const onData = (chunk: string): void => {
    lineBuffer += chunk;
    const lines = lineBuffer.split('\n');
    lineBuffer = lines.pop() ?? ''; // keep incomplete last line

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) pendingLines.push(trimmed);
    }

    if (pendingLines.length > 0) {
      resetHangTimer();
      resolveWait?.();
      resolveWait = null;
      rejectWait = null;
    }
  };

  const onExit = (): void => {
    cleanup();
    resolveWait?.();
    resolveWait = null;
    rejectWait = null;
  };

  const onError = (err: Error): void => {
    cleanup();
    rejectWait?.(err);
    resolveWait = null;
    rejectWait = null;
  };

  const onAbort = (): void => {
    cleanup();
    resolveWait?.();
    resolveWait = null;
    rejectWait = null;
  };

  const markTextYielded = (): void => {
    if (!sessionState.isFirstResponse) return;
    sessionState.markTextYielded();
    if (!done && hangTimer) resetHangTimer();
  };

  stdout.setEncoding('utf-8');
  stdout.on('data', onData);
  proc.on('exit', onExit);
  proc.on('error', onError);
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();

  if (!done) resetHangTimer();

  try {
    while (!done || pendingLines.length > 0) {
      if (signal?.aborted) return;

      if (pendingLines.length === 0 && !done) {
        await new Promise<void>((resolve, reject) => {
          resolveWait = resolve;
          rejectWait = reject;
        });
      }

      while (pendingLines.length > 0) {
        const line = pendingLines.shift() as string;

        // Extract session ID
        if (config.extractSessionId) {
          const sid = config.extractSessionId(line);
          if (sid) sessionState.sessionId = sid;
        }

        // Tool-call watch before any text is read (spec 2026-12-09 §5). It
        // stops the process; the provider then clears the session state.
        if (config.detectToolCall) await guardToolCallLine(proc, config, line);

        // Check response boundary
        if (config.responseBoundary?.(line)) {
          const error = parser.extractStructuredError(line);
          if (error) throw error;
          return; // response complete
        }

        // For stream-json format, intercept permission_request events
        if (
          config.outputFormat === 'stream-json' &&
          callbacks?.onPermissionRequest
        ) {
          const { tokens, permissionRequest } = parser.parseStreamJsonWithPermission(line);
          if (tokens) {
            yield tokens;
            markTextYielded();
          }

          if (permissionRequest !== null) {
            // Suspend hang timer while waiting for user response
            if (hangTimer) { clearTimeout(hangTimer); hangTimer = null; }
            await answerPermissionRequest(proc, callbacks.onPermissionRequest, permissionRequest);
            // Resume hang timer
            if (!done) resetHangTimer();
          }
        } else {
          const parsed = parser.parseOutputChunk(line, config);
          if (parsed) {
            yield parsed;
            markTextYielded();
          }
        }
      }
    }
  } finally {
    cleanup();
  }
}
