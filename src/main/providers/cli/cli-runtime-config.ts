/**
 * Parsed CLI runtime config and the CliProvider init shape.
 *
 * Split out of cli-provider.ts so the helper modules (process manager,
 * readers, prompt builder) can import the type without importing the
 * provider class. cli-provider.ts re-exports both names.
 */

import type { BaseProviderInit } from '../provider-interface';
import type { AbsolutePath } from '../../../shared/absolute-path';
import type { CliPermissionAdapter } from './permission-adapter';

/** Parsed CLI-specific config extracted from CliProviderConfig. */
export interface CliRuntimeConfig {
  command: string;
  args: string[];
  /** `event-stream-json`: one agy NDJSON user event on stdin (spec 2026-12-09). */
  inputFormat: 'stdin-json' | 'args' | 'pipe' | 'event-stream-json';
  outputFormat: 'stream-json' | 'jsonl' | 'raw-stdout';
  sessionStrategy: 'persistent' | 'per-turn';
  hangTimeout: { first: number; subsequent: number };
  outputParser?: (raw: string) => string;
  /** CLI flag for passing session ID on respawn (e.g., '--session-id'). */
  sessionIdFlag?: string;
  /** Check if a stdout line signals response complete for persistent sessions. */
  responseBoundary?: (line: string) => boolean;
  /** Extract session ID from a stdout line. */
  extractSessionId?: (line: string) => string | null;
  /** Detect rate-limit from a stderr line (e.g., 429). When detected, hang timeout extends to rateLimitTimeout. */
  detectRateLimit?: (stderrLine: string) => boolean;
  /** Extended hang timeout when rate-limited (ms). */
  rateLimitTimeout?: number;
  /** Delay before the very first API call to reduce rate-limit risk (ms). */
  warmupDelay?: number;
  /** Custom arg builder for session resume (e.g., Codex uses subcommand instead of flag). */
  buildResumeArgs?: (sessionId: string, baseArgs: string[]) => string[];
  /** WSL distro name when the CLI is installed inside WSL (undefined = native). */
  wslDistro?: string;
  /**
   * Returns the tool name when a stdout line shows the model calling a tool,
   * else null (spec 2026-12-09 §5). Chat CLIs must not use tools: the reader
   * stops the process tree and fails the turn with `cli-tool-blocked`.
   */
  detectToolCall?: (line: string) => string | null;
  /** Permission adapter for state-based CLI permission control. */
  permissionAdapter?: CliPermissionAdapter;
  /** Native host cwd passed to child_process for this request. */
  cwd?: AbsolutePath;
  /** Workspace identity used to isolate persistent CLI sessions. */
  workspaceKey?: string;
}

/** Init params for CliProvider, extending BaseProviderInit with CLI runtime config. */
export interface CliProviderInit extends BaseProviderInit {
  cliConfig: CliRuntimeConfig;
}
