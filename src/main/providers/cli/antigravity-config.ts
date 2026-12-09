/**
 * Antigravity CLI (`agy`) provider configuration (spec 2026-12-09 §3).
 *
 * One process per turn, like Codex. Base `args` holds the format flags; the
 * chat isolation args add the rest:
 *   agy --agent rolestra-<hash32>
 *       --settings {"toolPermission":"strict"} --disable-slash-commands
 *       --input-format stream-json --output-format stream-json
 *       [--conversation <id>]
 *
 * Protocol (measured with agy 1.5.26 / 1.5.27, 2026-12-09):
 * - Input: one stdin line, then EOF:
 *     {"event":"user","message":{"role":"user","content":"..."}}
 *   The prompt never goes on the command line, so the Windows command-line
 *   length limit does not apply.
 * - Output (one JSON object per line):
 *     {"event":"init","conversation_id":"<uuid>","init":{...}}
 *     {"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"..."}}
 *     {"event":"result","result":{"conversation_id","status":"SUCCESS|ERROR","response","error"?}}
 * - Boundary: `event === "result"`.
 * - Session: `conversation_id` → `--conversation <id>`.
 * - Tool call: a `step_update` with `step_type === "tool"` (the ACTIVE line
 *   arrives before the tool finishes, so the turn is cut there).
 */

import type { CliRuntimeConfig } from './cli-runtime-config';
import { AntigravityPermissionAdapter } from './permission-adapter';

/** `--input-format` / `--output-format` value agy uses for NDJSON. */
const AGY_STREAM_FORMAT = 'stream-json';
/** Flag that resumes an existing agy conversation. */
const AGY_CONVERSATION_FLAG = '--conversation';

function parseRecord(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function nested(record: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const value = record[key];
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null;
}

export const ANTIGRAVITY_CLI_CONFIG: CliRuntimeConfig = {
  command: 'agy',
  // Fixed format flags; the permission adapter (empty read-only argv) and the
  // chat isolation args add the agent, strict tool permission and no slash
  // commands. All are named flags; no positional argument is passed.
  args: ['--input-format', AGY_STREAM_FORMAT, '--output-format', AGY_STREAM_FORMAT],
  inputFormat: 'event-stream-json',
  outputFormat: 'stream-json',
  sessionStrategy: 'per-turn',
  // Measured thinking time before the first text: 14-36 s.
  hangTimeout: { first: 60_000, subsequent: 30_000 },

  responseBoundary(line: string): boolean {
    return parseRecord(line)?.event === 'result';
  },

  extractSessionId(line: string): string | null {
    const record = parseRecord(line);
    if (!record) return null;
    if (record.event === 'init' && typeof record.conversation_id === 'string') {
      return record.conversation_id;
    }
    if (record.event === 'result') {
      const id = nested(record, 'result')?.conversation_id;
      return typeof id === 'string' ? id : null;
    }
    return null;
  },

  buildResumeArgs(sessionId: string, baseArgs: string[]): string[] {
    return [...baseArgs, AGY_CONVERSATION_FLAG, sessionId];
  },

  detectToolCall(line: string): string | null {
    const record = parseRecord(line);
    if (record?.event !== 'step_update') return null;
    const step = nested(record, 'step_update');
    if (step?.step_type !== 'tool') return null;
    return typeof step.tool_name === 'string' && step.tool_name ? step.tool_name : 'unknown';
  },

  permissionAdapter: new AntigravityPermissionAdapter(),
};

