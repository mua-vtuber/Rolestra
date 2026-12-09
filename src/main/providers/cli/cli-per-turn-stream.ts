/**
 * Per-turn CLI strategy (Codex): one disposable process per call.
 *
 * Split out of cli-provider.ts. Every stop of the process — abort, a failed
 * read, the consumer leaving early — goes through {@link killProcessTree}
 * so the CLI behind a Windows `.cmd` shim does not keep running.
 */

import type { Message, CompletionOptions } from '../../../shared/provider-types';
import type { CliRuntimeConfig } from './cli-runtime-config';
import type { CliSessionState } from './cli-session-state';
import type { CliOutputParser } from './cli-output-parser';
import type { CliPromptBuilder } from './cli-prompt-builder';
import type { CliProcessManager } from './cli-process';
import type { CliStreamer, CliStreamerCallbacks } from './cli-stream';
import { cliFailureFrom } from './cli-failure-patterns';
import { hasExited, killProcessTree } from './kill-process-tree';

/** What the turn strategies need from their CliProvider. */
export interface CliTurnDeps {
  readonly sessionState: CliSessionState;
  readonly outputParser: CliOutputParser;
  readonly promptBuilder: CliPromptBuilder;
  readonly processManager: CliProcessManager;
  readonly streamer: CliStreamer;
  readonly streamerCallbacks: CliStreamerCallbacks | undefined;
}

export async function* streamPerTurn(
  deps: CliTurnDeps,
  config: CliRuntimeConfig,
  messages: Message[],
  persona: string,
  options?: CompletionOptions,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const { sessionState, outputParser, promptBuilder } = deps;
  const args = promptBuilder.buildArgs(messages, persona, options, config, sessionState.sessionId);
  const child = deps.processManager.spawnPerTurn(config, args);

  const stderrChunks: string[] = [];
  const stdoutChunks: string[] = [];
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;

  sessionState.rateLimited = false;

  if (child.stdout) {
    child.stdout.on('data', (chunk: Buffer | string) => {
      stdoutChunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf-8'));
    });
  }

  if (child.stderr) {
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk: string) => {
      stderrChunks.push(chunk);
      // Detect rate-limit (e.g., 429) to extend hang timeout
      if (config.detectRateLimit) {
        for (const line of chunk.split('\n')) {
          if (config.detectRateLimit(line.trim())) {
            sessionState.rateLimited = true;
          }
        }
      }
    });
  }

  const exitPromise = new Promise<void>((resolve) => {
    child.on('exit', (code, sig) => {
      exitCode = code;
      exitSignal = sig;
      resolve();
    });
  });

  // Abort starts the tree kill at once. Its outcome (null, or the failure,
  // already logged) is awaited below before waiting for `exit`, so a failed
  // kill surfaces instead of leaving this turn waiting for an exit that
  // never comes.
  let abortKill: Promise<unknown> | null = null;
  const onAbort = (): void => {
    if (hasExited(child)) return;
    abortKill = killProcessTree(child).then(() => null, (error: unknown) => error);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let yieldedAny = false;

    // Send stdin if needed
    if (
      (config.inputFormat === 'stdin-json' || config.inputFormat === 'pipe'
        || config.inputFormat === 'event-stream-json')
      && child.stdin
    ) {
      const payload = promptBuilder.buildStdinPayload(messages, persona, options, config, sessionState.sessionId);
      child.stdin.write(payload);
      child.stdin.end();
    }

    // Stream stdout (with permission request interception if callback is registered)
    for await (const token of deps.streamer.readStdout(child, config, signal, deps.streamerCallbacks)) {
      yieldedAny = true;
      yield token;
    }

    if (abortKill) {
      const killError = await abortKill;
      if (killError !== null) throw killError;
    }
    await exitPromise;

    // Extract session ID from stdout for per-turn providers.
    if (config.extractSessionId) {
      for (const chunk of stdoutChunks) {
        for (const line of chunk.split('\n')) {
          const sid = config.extractSessionId(line.trim());
          if (sid) { sessionState.sessionId = sid; break; }
        }
        if (sessionState.sessionId) break;
      }
    }

    // Resume produced no output -> clear session so next turn sends full history
    if (config.sessionIdFlag && sessionState.sessionId && !yieldedAny) {
      console.warn(`[cli:${config.command}] resume produced no output, clearing session`);
      sessionState.clearSession();
    }

    if (signal?.aborted) {
      return;
    }

    const stderrText = stderrChunks.join('').trim();
    const stdoutText = stdoutChunks.join('').trim();
    const structuredError = outputParser.extractStructuredError(stdoutText);
    if (exitCode !== 0 || exitSignal) {
      if (structuredError) throw structuredError;
      const exit = `exit code ${String(exitCode)}${exitSignal ? ` (${exitSignal})` : ''}`;
      throw cliFailureFrom(stderrText ? 'CLI process failed' : exit, undefined, stderrText);
    }

    // Terminal errors (Claude/Codex result failures, agy `result.status:
    // "ERROR"`) already fail the turn while streaming, even after some text
    // (`CliOutputParser.extractTextFromEventObject`). What is left here are
    // standalone Codex `error` events, which may be retries that a later
    // success recovered from, so they count only when no text came.
    if (!yieldedAny && structuredError) {
      throw structuredError;
    }

    // agy: a successful turn that streamed no text deltas still carries the
    // whole answer in its `result.response` (spec 2026-12-09 §4.2).
    if (!yieldedAny) {
      const finalResponse = outputParser.extractFinalResponse(stdoutText);
      if (finalResponse) {
        yieldedAny = true;
        yield finalResponse;
      }
    }

    if (!yieldedAny && stderrText) {
      throw cliFailureFrom('CLI returned no output', undefined, stderrText);
    }

    if (!yieldedAny) {
      const sample = outputParser.buildOutputSample(stdoutText);
      if (sample) {
        throw new Error(`CLI returned no output: ${sample}`);
      }
      throw new Error('CLI returned no output');
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    // A hang timeout, a read failure or a consumer that stopped early
    // (oversized reply) leaves the process running: stop the whole tree.
    // An abort's kill already in flight is shared, not repeated.
    if (!hasExited(child)) await killProcessTree(child);
  }
}
