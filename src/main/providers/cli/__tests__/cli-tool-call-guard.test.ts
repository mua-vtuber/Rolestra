/**
 * Tool-call watch (spec 2026-12-09 §5) and the per-turn reader's `close`
 * ending (C2), driven through CliStreamer with fake child processes.
 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../kill-process-tree', () => ({
  killProcessTree: vi.fn(async () => undefined),
  hasExited: (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null,
}));

import { killProcessTree } from '../kill-process-tree';
import { CliOutputParser } from '../cli-output-parser';
import { CliSessionState } from '../cli-session-state';
import { CliStreamer } from '../cli-stream';
import type { CliRuntimeConfig } from '../cli-runtime-config';
import { ANTIGRAVITY_CLI_CONFIG } from '../antigravity-config';
import { CODEX_CLI_CONFIG } from '../codex-config';
import { CLAUDE_CLI_CONFIG } from '../claude-config';
import { CliToolCallBlockedError, detectClaudeToolCall, detectCodexToolCall } from '../cli-tool-call-guard';
import { ProviderCallError } from '../../provider-call-error';
import { ProviderUsageLimitError } from '../../provider-usage-limit-error';

interface FakeChild {
  proc: ChildProcess;
  stdout: PassThrough;
  events: EventEmitter;
}

function makeChild(): FakeChild {
  const events = new EventEmitter();
  const stdout = new PassThrough();
  Object.defineProperty(events, 'stdout', { value: stdout });
  Object.defineProperty(events, 'stdin', { value: null });
  Object.assign(events, { exitCode: null, signalCode: null });
  return { proc: events as unknown as ChildProcess, stdout, events };
}

function makeStreamer(): CliStreamer {
  return new CliStreamer(new CliOutputParser(), new CliSessionState());
}

async function collect(gen: AsyncGenerator<string>): Promise<string[]> {
  const tokens: string[] = [];
  for await (const token of gen) tokens.push(token);
  return tokens;
}

const json = (value: unknown): string => `${JSON.stringify(value)}\n`;
const agyText = (text: string): string =>
  json({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: text } });

beforeEach(() => {
  vi.mocked(killProcessTree).mockClear();
});

describe('per-turn tool-call watch', () => {
  it('agy: a tool step stops the tree and fails with cli-tool-blocked, its text never reaches the consumer', async () => {
    const child = makeChild();
    const gen = makeStreamer().readStdout(child.proc, ANTIGRAVITY_CLI_CONFIG);
    const run = collect(gen);
    child.stdout.write(agyText('hello'));
    child.stdout.write(json({ event: 'step_update',
      step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'manage_task', text_delta: 'leak' } }));
    const error = await run.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CliToolCallBlockedError);
    expect((error as ProviderCallError).failureCause).toBe('cli-tool-blocked');
    expect((error as ProviderCallError).failureDetail).toBeNull();
    expect((error as CliToolCallBlockedError).toolName).toBe('manage_task');
    expect(killProcessTree).toHaveBeenCalledWith(child.proc);
  });

  it('Codex: a non-text item stops the tree', async () => {
    const child = makeChild();
    const run = collect(makeStreamer().readStdout(child.proc, CODEX_CLI_CONFIG));
    child.stdout.write(json({ type: 'item.started', item: { type: 'command_execution', command: 'ls' } }));
    await expect(run).rejects.toBeInstanceOf(CliToolCallBlockedError);
    expect(killProcessTree).toHaveBeenCalledWith(child.proc);
  });

  it('a config without a watch keeps reading as before', async () => {
    const child = makeChild();
    const config: CliRuntimeConfig = { ...CODEX_CLI_CONFIG, detectToolCall: undefined };
    const run = collect(makeStreamer().readStdout(child.proc, config));
    child.stdout.write(json({ type: 'item.completed', item: { type: 'agent_message', text: 'hi' } }));
    child.events.emit('exit', 0, null);
    child.events.emit('close', 0, null);
    expect(await run).toEqual(['hi']);
    expect(killProcessTree).not.toHaveBeenCalled();
  });
});

describe('persistent tool-call watch', () => {
  it('Claude: an assistant tool_use block stops the process', async () => {
    const child = makeChild();
    const run = collect(makeStreamer().readPersistentResponse(child.proc, CLAUDE_CLI_CONFIG));
    child.stdout.write(json({ type: 'assistant', message: { content: [
      { type: 'text', text: 'let me look' }, { type: 'tool_use', name: 'Read', input: {} },
    ] } }));
    await expect(run).rejects.toBeInstanceOf(CliToolCallBlockedError);
    expect(killProcessTree).toHaveBeenCalledWith(child.proc);
  });
});

describe('agy output through the per-turn reader', () => {
  it('yields only agent_response deltas', async () => {
    const child = makeChild();
    const run = collect(makeStreamer().readStdout(child.proc, ANTIGRAVITY_CLI_CONFIG));
    child.stdout.write(json({ event: 'init', conversation_id: 'c-1', init: { tools: ['run_command'] } }));
    child.stdout.write(json({ event: 'step_update', step_update: { step_type: 'user_input', text_delta: 'echo' } }));
    child.stdout.write(agyText('안녕'));
    child.stdout.write(agyText('하세요'));
    child.stdout.write(json({ event: 'result', result: { status: 'SUCCESS', response: '안녕하세요' } }));
    child.events.emit('exit', 0, null);
    child.events.emit('close', 0, null);
    expect((await run).join('')).toBe('안녕하세요');
  });

  it('an ERROR result fails with its error sentence', async () => {
    const child = makeChild();
    const run = collect(makeStreamer().readStdout(child.proc, ANTIGRAVITY_CLI_CONFIG));
    child.stdout.write(json({ event: 'result', result: { status: 'ERROR', error: 'you have exhausted your quota' } }));
    await expect(run).rejects.toBeInstanceOf(ProviderUsageLimitError);
  });

  it('an ERROR result after some text still fails the turn (no partial answer)', async () => {
    const child = makeChild();
    const run = collect(makeStreamer().readStdout(child.proc, ANTIGRAVITY_CLI_CONFIG));
    child.stdout.write(agyText('partial'));
    child.stdout.write(json({ event: 'result', result: { status: 'ERROR', error: 'model failed' } }));
    child.events.emit('exit', 0, null);
    child.events.emit('close', 0, null);
    await expect(run).rejects.toThrow('model failed');
  });

  it('reads result.response when no delta came', () => {
    const parser = new CliOutputParser();
    const stdout = json({ event: 'result', result: { status: 'SUCCESS', response: 'whole answer' } });
    expect(parser.extractFinalResponse(stdout)).toBe('whole answer');
    expect(parser.extractFinalResponse(json({ event: 'result', result: { status: 'ERROR' } }))).toBeNull();
  });
});

describe('per-turn reader ends on close, not exit (C2)', () => {
  it('keeps a stdout chunk that arrives after exit', async () => {
    const child = makeChild();
    const run = collect(makeStreamer().readStdout(child.proc, CODEX_CLI_CONFIG));
    child.events.emit('exit', 0, null);
    child.stdout.write(json({ type: 'item.completed', item: { type: 'agent_message', text: 'late' } }));
    await new Promise((resolve) => setImmediate(resolve));
    child.stdout.end();
    child.events.emit('close', 0, null);
    expect(await run).toEqual(['late']);
  });

  it('a tree kill whose close never comes still ends at the hang timer', async () => {
    vi.useFakeTimers();
    try {
      const child = makeChild();
      const config: CliRuntimeConfig = { ...CODEX_CLI_CONFIG, hangTimeout: { first: 1_000, subsequent: 1_000 } };
      const run = collect(makeStreamer().readStdout(child.proc, config)).catch((error: unknown) => error);
      child.events.emit('exit', null, 'SIGTERM');
      await vi.advanceTimersByTimeAsync(1_001);
      expect(String(await run)).toMatch(/hang timeout/);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('detectors', () => {
  it('Claude ignores text-only assistant messages', () => {
    expect(detectClaudeToolCall(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }] } })))
      .toBeNull();
  });

  it('Codex ignores agent_message, reasoning and error items', () => {
    for (const type of ['agent_message', 'reasoning', 'error']) {
      expect(detectCodexToolCall(JSON.stringify({ type: 'item.completed', item: { type } }))).toBeNull();
    }
    expect(detectCodexToolCall(JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call' } })))
      .toBe('mcp_tool_call');
  });
});
