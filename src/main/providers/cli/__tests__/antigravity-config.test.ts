import { describe, expect, it } from 'vitest';
import { ANTIGRAVITY_CLI_CONFIG } from '../antigravity-config';
import { AntigravityPermissionAdapter } from '../permission-adapter';

const ID = '7a0d3c55-2f1e-4b8e-9d55-1c2b3a4d5e6f';
const line = (value: unknown): string => JSON.stringify(value);

describe('ANTIGRAVITY_CLI_CONFIG (spec 2026-12-09 A2)', () => {
  it('runs per turn with NDJSON stdin and stream-json output', () => {
    expect(ANTIGRAVITY_CLI_CONFIG.command).toBe('agy');
    expect(ANTIGRAVITY_CLI_CONFIG.inputFormat).toBe('event-stream-json');
    expect(ANTIGRAVITY_CLI_CONFIG.outputFormat).toBe('stream-json');
    expect(ANTIGRAVITY_CLI_CONFIG.sessionStrategy).toBe('per-turn');
    expect(ANTIGRAVITY_CLI_CONFIG.args).toEqual(['--input-format', 'stream-json', '--output-format', 'stream-json']);
    expect(ANTIGRAVITY_CLI_CONFIG.permissionAdapter).toBeInstanceOf(AntigravityPermissionAdapter);
  });

  it('ends the response at the result event', () => {
    const boundary = ANTIGRAVITY_CLI_CONFIG.responseBoundary;
    expect(boundary?.(line({ event: 'result', result: { status: 'SUCCESS' } }))).toBe(true);
    expect(boundary?.(line({ event: 'step_update', step_update: {} }))).toBe(false);
    expect(boundary?.('not json')).toBe(false);
  });

  it('reads the conversation id from init and from result', () => {
    const extract = ANTIGRAVITY_CLI_CONFIG.extractSessionId;
    expect(extract?.(line({ event: 'init', conversation_id: ID, init: {} }))).toBe(ID);
    expect(extract?.(line({ event: 'result', result: { conversation_id: ID, status: 'SUCCESS' } }))).toBe(ID);
    expect(extract?.(line({ event: 'step_update', step_update: { conversation_id: ID } }))).toBeNull();
  });

  it('resumes with --conversation after the base args', () => {
    expect(ANTIGRAVITY_CLI_CONFIG.buildResumeArgs?.(ID, ['--agent', 'a'])).toEqual(['--agent', 'a', '--conversation', ID]);
  });

  it('detects tool steps (any state) and nothing else', () => {
    const detect = ANTIGRAVITY_CLI_CONFIG.detectToolCall;
    expect(detect?.(line({ event: 'step_update',
      step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'manage_task' } }))).toBe('manage_task');
    expect(detect?.(line({ event: 'step_update', step_update: { step_type: 'tool', state: 'DONE' } }))).toBe('unknown');
    expect(detect?.(line({ event: 'step_update',
      step_update: { step_type: 'agent_response', text_delta: 'hi' } }))).toBeNull();
    expect(detect?.(line({ event: 'init', init: { tools: ['run_command'] } }))).toBeNull();
  });
});
