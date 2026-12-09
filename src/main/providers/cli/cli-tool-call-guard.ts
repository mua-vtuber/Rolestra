/**
 * Tool-call watch for chat CLIs (spec 2026-12-09 §5).
 *
 * Chat and vote CLIs must not use tools (CLAUDE.md absolute rule 3). Each
 * CLI is started without tools, but the app does not rely on that promise
 * alone: every stdout line goes through `CliRuntimeConfig.detectToolCall`
 * before its text is read, and a tool call stops the whole process tree and
 * fails the turn with the `cli-tool-blocked` cause.
 *
 * Limits:
 * - agy reports the tool start line (`state: "ACTIVE"`) and the turn is cut
 *   there, but a very fast tool (0.87 s in the 2026-12-09 probe) can finish
 *   first. The first defence is the agent file (`tools: []`,
 *   `excludeDefaultComponents: true`) and strict tool permission.
 * - Codex sub-agent calls leave no trace in its JSONL output (experiment C),
 *   so for Codex the first defence is removing the tools
 *   (`files/codex-model-catalog.ts`); this watch is the second.
 */

import type { ChildProcess } from 'node:child_process';
import { ProviderCallError } from '../provider-call-error';
import { tryGetLogger } from '../../log/logger-accessor';
import { killProcessTree, hasExited } from './kill-process-tree';
import type { CliRuntimeConfig } from './cli-runtime-config';

/**
 * A chat CLI tried to call a tool. The tool name is model-made text: it is
 * kept in the log message only, never in the stored cause detail.
 */
export class CliToolCallBlockedError extends ProviderCallError {
  constructor(readonly cliCommand: string, readonly toolName: string) {
    super(`CLI tool call blocked (${cliCommand}): ${toolName}`, 'cli-tool-blocked', null);
    this.name = 'CliToolCallBlockedError';
  }
}

function parseRecord(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** Claude Code stream-json: an assistant message holding a `tool_use` block. */
export function detectClaudeToolCall(line: string): string | null {
  const record = parseRecord(line);
  if (record?.type !== 'assistant') return null;
  const message = record.message;
  if (typeof message !== 'object' || message === null) return null;
  const content = (message as Record<string, unknown>).content;
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const item = block as Record<string, unknown>;
    if (item.type === 'tool_use') return typeof item.name === 'string' && item.name ? item.name : 'tool_use';
  }
  return null;
}

/** Codex JSONL item types that are not tool calls. */
const CODEX_NON_TOOL_ITEM_TYPES: ReadonlySet<string> = new Set(['agent_message', 'reasoning', 'error']);

/** Codex JSONL: an `item.started` / `item.completed` whose item is not text, reasoning or an error. */
export function detectCodexToolCall(line: string): string | null {
  const record = parseRecord(line);
  if (record?.type !== 'item.started' && record?.type !== 'item.completed') return null;
  const item = record.item;
  if (typeof item !== 'object' || item === null) return null;
  const itemType = (item as Record<string, unknown>).type;
  if (typeof itemType !== 'string' || CODEX_NON_TOOL_ITEM_TYPES.has(itemType)) return null;
  return itemType;
}

/**
 * Checks one stdout line. On a tool call: logs the tool name, stops the
 * process tree and throws {@link CliToolCallBlockedError}. The line's text is
 * never handed to the consumer.
 */
export async function guardToolCallLine(child: ChildProcess, config: CliRuntimeConfig, line: string): Promise<void> {
  const toolName = config.detectToolCall?.(line.trim()) ?? null;
  if (toolName === null) return;
  tryGetLogger()?.warn({ component: 'cli-tool-call-guard', action: 'tool-call-blocked', result: 'failure',
    metadata: { command: config.command, toolName } });
  if (!hasExited(child)) await killProcessTree(child);
  throw new CliToolCallBlockedError(config.command, toolName);
}
