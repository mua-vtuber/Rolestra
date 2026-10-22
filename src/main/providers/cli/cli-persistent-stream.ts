/**
 * Persistent CLI strategy (Claude Code): one long-lived process per
 * provider instance, fed one JSON message per turn.
 *
 * Split out of cli-provider.ts. The old "per-turn --print fallback" that ran
 * after two failed persistent attempts was removed: every production caller
 * passes `chatSession` (chat-session-coordinator, chat-vote-runner), and a
 * scoped chat call already threw before reaching it, so it was dead code —
 * and it never killed its own process and could wait forever on an `exit`
 * event that had already fired. A failure now surfaces as an error.
 */

import type { Message, CompletionOptions } from '../../../shared/provider-types';
import { ProviderUsageLimitError } from '../provider-usage-limit-error';
import type { CliRuntimeConfig } from './cli-runtime-config';
import { cliFailureFrom, hasKnownCliCause } from './cli-failure-patterns';
import { hasExited } from './kill-process-tree';
import type { CliTurnDeps } from './cli-per-turn-stream';

/** Pause before reporting a chat `error_during_execution` with no stderr yet. */
const CHAT_STDERR_SETTLE_MS = 100;
/** Persistent attempts per turn (the second one only after a silent hang). */
const PERSISTENT_ATTEMPTS = 2;

export async function* streamPersistent(
  deps: CliTurnDeps,
  config: CliRuntimeConfig,
  messages: Message[],
  persona: string,
  options?: CompletionOptions,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const { processManager, promptBuilder, sessionState } = deps;
  let lastFailure: unknown = null;
  for (let attempt = 0; attempt < PERSISTENT_ATTEMPTS; attempt++) {
    // Ensure persistent process is alive
    if (!processManager.process || hasExited(processManager.process)) {
      await processManager.spawnPersistent(config, sessionState);
    }

    const proc = processManager.process;
    if (!proc?.stdin || !proc?.stdout) {
      console.warn(`[cli:${config.command}] persistent process missing stdin/stdout, attempt ${attempt + 1}/${PERSISTENT_ATTEMPTS}`);
      lastFailure = new Error('Persistent CLI process has no stdin/stdout');
      await processManager.kill();
      continue;
    }

    let stderrTail = '';
    const onStderr = (chunk: Buffer | string): void => {
      stderrTail = (stderrTail + chunk.toString()).slice(-1024);
    };
    proc.stderr?.on('data', onStderr);

    // Build payload: JSON protocol for stdin-json, text for others
    const payload = config.inputFormat === 'stdin-json'
      ? promptBuilder.buildPersistentJsonPayload(messages, persona, sessionState.sessionId, options?.chatSession)
      : promptBuilder.buildStdinPayload(messages, persona, options, config, sessionState.sessionId);

    // Write to stdin (don't close -- process stays alive)
    try {
      proc.stdin.write(payload + '\n', (err) => {
        if (err) console.warn('[cli-provider] stdin write failed:', err.message);
      });
    } catch (writeError) {
      proc.stderr?.removeListener('data', onStderr);
      lastFailure = writeError;
      await processManager.kill();
      continue; // retry with new process
    }

    let yieldedAny = false;
    let responseComplete = false;
    try {
      // Use line-buffered reader with boundary detection when available
      // Pass permission request callbacks for stream-json format interception
      const reader = config.responseBoundary
        ? deps.streamer.readPersistentResponse(proc, config, signal, deps.streamerCallbacks)
        : deps.streamer.readStdout(proc, config, signal, deps.streamerCallbacks);

      for await (const token of reader) {
        yieldedAny = true;
        yield token;
      }
      responseComplete = !signal?.aborted;
      return; // success or abort
    } catch (err) {
      if (err instanceof ProviderUsageLimitError || hasKnownCliCause(err)) throw err;
      const message = err instanceof Error ? err.message : String(err);
      if (options?.chatSession) {
        if (message.includes('error_during_execution') && !stderrTail) {
          await new Promise<void>((resolve) => setTimeout(resolve, CHAT_STDERR_SETTLE_MS));
        }
        throw cliFailureFrom(message, undefined, stderrTail);
      }
      // A silent hang gets one fresh process (the finally stops the hung one).
      if (message.includes('hang timeout') && !yieldedAny) {
        console.warn(`[cli:${config.command}] persistent hang, attempt ${attempt + 1}/${PERSISTENT_ATTEMPTS}`);
        lastFailure = err;
        continue;
      }
      throw cliFailureFrom(message, undefined, stderrTail);
    } finally {
      proc.stderr?.removeListener('data', onStderr);
      // An abort, a failure or a consumer that stopped reading early
      // (oversized reply) leaves the process mid-response: stop it and what
      // it started, so it neither keeps spending quota nor feeds this
      // answer's tail to the next turn. The next turn respawns and resumes.
      if (!responseComplete) await processManager.kill();
    }
  }

  const scope = options?.chatSession ? 'Scoped chat CLI session' : 'Persistent CLI session';
  throw new Error(`${scope} failed before producing a response`, { cause: lastFailure });
}
