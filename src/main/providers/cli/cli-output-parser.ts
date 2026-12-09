/**
 * CLI output parser — parses raw stdout data into text tokens.
 *
 * Handles stream-json, jsonl, and raw-stdout output formats.
 * Extracts text content from nested event objects (Claude, Codex, Gemini).
 * Also provides structured error extraction and output sampling.
 *
 * For stream-json format, the parser also intercepts permission_request
 * events emitted by Claude Code. These events are excluded from the
 * text output and returned separately so the caller can display an
 * approval card and respond via the CLI's stdin.
 */

import type { CliRuntimeConfig } from './cli-runtime-config';
import { cliFailureFrom } from './cli-failure-patterns';
import { ClaudeCodePermissionParser, type ParsedCliPermissionRequest } from './cli-permission-parser';

/** Result of parseStreamJsonWithPermission. */
export interface StreamJsonParseResult {
  /** Text tokens to yield to the conversation stream. */
  tokens: string;
  /**
   * Parsed permission request if a permission_request event was found in
   * this chunk. Only one request is returned per chunk; additional requests
   * in the same chunk are logged and ignored (they are extremely rare).
   */
  permissionRequest: ParsedCliPermissionRequest | null;
}

export class CliOutputParser {
  private readonly claudePermissionParser = new ClaudeCodePermissionParser();

  /** Parse a raw stdout chunk into text tokens using the configured format. */
  parseOutputChunk(raw: string, config: CliRuntimeConfig): string {
    if (config.outputParser) {
      return config.outputParser(raw);
    }

    switch (config.outputFormat) {
      case 'stream-json':
        return this.parseStreamJson(raw);
      case 'jsonl':
        return this.parseJsonl(raw);
      case 'raw-stdout':
        return raw;
      default:
        return raw;
    }
  }

  /** Extract failures only from provider error envelopes, never from ordinary answer text. */
  extractStructuredError(raw: string): Error | null {
    if (!raw) return null;

    // A retryable Codex error can precede the final failure of the same turn.
    for (const line of raw.split('\n').reverse()) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed !== 'object' || parsed === null) continue;
        const obj = parsed as Record<string, unknown>;
        const error = this.extractEventError(obj);
        if (error) return error;
      } catch {
        // ignore invalid lines
      }
    }
    return null;
  }

  /**
   * agy: the `result.response` of a successful turn, for a turn that ended
   * without any `text_delta` (spec 2026-12-09 §4.2). Null when there is none.
   */
  extractFinalResponse(raw: string): string | null {
    for (const line of raw.split('\n').reverse()) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(trimmed); } catch { continue; }
      const result = agyResult(parsed);
      if (result === null) continue;
      return result.status === 'SUCCESS' && typeof result.response === 'string' && result.response
        ? result.response : null;
    }
    return null;
  }

  /** Called only for a provider error envelope or a failed process's stderr. */
  createProviderError(message: string, code?: unknown): Error {
    return cliFailureFrom(message, code);
  }

  private extractEventError(obj: Record<string, unknown>, terminalOnly = false): Error | null {
    // agy: `{"event":"result","result":{"status":"ERROR","error":"..."}}`.
    const agy = agyResult(obj);
    if (agy !== null) {
      if (agy.status !== 'ERROR') return null;
      const message = typeof agy.error === 'string' && agy.error ? agy.error : 'agy result ERROR';
      return this.createProviderError(message);
    }
    const subtype = typeof obj.subtype === 'string' ? obj.subtype : '';
    const assistantError = obj.type === 'assistant' && !!obj.error;
    const resultError = obj.type === 'result' && (obj.is_error === true || subtype.startsWith('error_'));
    const turnError = obj.type === 'turn.failed';
    if (!assistantError && !resultError && !turnError && (terminalOnly || obj.type !== 'error')) return null;

    const error = typeof obj.error === 'object' && obj.error !== null
      ? obj.error as Record<string, unknown> : null;
    const message = this.extractAnyText(obj.result) || this.extractAnyText(obj.message)
      || this.extractAnyText(obj.errors) || this.extractAnyText(obj.error)
      || `CLI result ${subtype || String(obj.type)}`;
    return this.createProviderError(message, error?.code ?? error?.type ?? obj.error ?? obj.code);
  }

  /** Build a truncated sample of raw output for error messages. */
  buildOutputSample(raw: string): string | null {
    if (!raw) return null;
    const compact = raw.replace(/\s+/g, ' ').trim();
    if (!compact) return null;
    return compact.slice(0, 300);
  }

  /**
   * Parse stream-json format while also intercepting permission_request events.
   *
   * Used by CliStreamer when the output format is stream-json (e.g. Claude Code).
   * Permission request lines are excluded from the returned tokens and returned
   * in the permissionRequest field instead.
   */
  parseStreamJsonWithPermission(raw: string): StreamJsonParseResult {
    const results: string[] = [];
    let permissionRequest: ParsedCliPermissionRequest | null = null;

    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      // Check for permission_request before general JSON parsing
      const req = this.claudePermissionParser.tryParseLine(trimmed);
      if (req !== null) {
        // Capture the first request; additional ones in the same chunk are unusual
        if (permissionRequest === null) {
          permissionRequest = req;
        } else {
          console.warn('[cli-output-parser] Multiple permission_request events in one chunk; only first is handled');
        }
        // Do not include this line in text output
        continue;
      }

      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed === 'object' && parsed !== null) {
          const obj = parsed as Record<string, unknown>;
          const extracted = this.extractTextFromEventObject(obj);
          if (extracted) results.push(extracted);
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        // Skip unparseable lines
      }
    }

    return { tokens: results.join(''), permissionRequest };
  }

  // ── Private format parsers ──────────────────────────────────

  /** Parse stream-json format (newline-delimited JSON with type/content fields). */
  private parseStreamJson(raw: string): string {
    const results: string[] = [];

    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed === 'object' && parsed !== null) {
          const obj = parsed as Record<string, unknown>;
          const extracted = this.extractTextFromEventObject(obj);
          if (extracted) results.push(extracted);
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        // Skip unparseable lines
      }
    }

    return results.join('');
  }

  /** Parse JSONL format (one JSON object per line). */
  private parseJsonl(raw: string): string {
    const results: string[] = [];

    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed === 'object' && parsed !== null) {
          const obj = parsed as Record<string, unknown>;
          const extracted = this.extractTextFromEventObject(obj);
          if (extracted) results.push(extracted);
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        // Skip unparseable lines
      }
    }

    return results.join('');
  }

  private extractTextFromEventObject(obj: Record<string, unknown>): string {
    // Claude puts terminal failures in assistant/result events; Codex uses turn.failed.
    // Standalone Codex error events may be retries, so inspect those after process exit.
    const error = this.extractEventError(obj, true);
    if (error) throw error;
    // agy stream-json: only agent_response step deltas are answer text;
    // init, user_input, system_message, tool steps and result give none.
    if (typeof obj.event === 'string') return agyTextDelta(obj);
    const role = typeof obj.role === 'string' ? obj.role : '';
    const eventType = typeof obj.type === 'string' ? obj.type : '';
    const subtype = typeof obj.subtype === 'string' ? obj.subtype : '';

    // Filter tool-related events (tool_use, tool_result, etc.)
    if (eventType.includes('tool') || role === 'tool') return '';
    if (subtype.includes('tool')) return '';
    if (eventType === 'thread.started' || eventType === 'turn.started' || eventType === 'error') {
      return '';
    }
    // Filter system/init events
    if (eventType === 'system' || eventType === 'rate_limit_event') return '';

    // Check nested message role (Claude CLI wraps content in message.role)
    const msgObj = obj.message;
    if (typeof msgObj === 'object' && msgObj !== null) {
      const msgRole = (msgObj as Record<string, unknown>).role;
      if (msgRole === 'tool') return '';
    }

    // Codex JSONL often emits assistant text via:
    // { type: "item.completed", item: { type: "agent_message", text: "..." } }
    if (eventType === 'item.completed') {
      const item = obj.item;
      if (typeof item === 'object' && item !== null) {
        const itemObj = item as Record<string, unknown>;
        const itemType = typeof itemObj.type === 'string' ? itemObj.type : '';
        if (itemType === 'agent_message') {
          const text = this.extractAnyText(itemObj.text) || this.extractAnyText(itemObj.content);
          if (text) return text;
        }
      }
      return '';
    }

    // For assistant messages, extract only from text content blocks (skip tool_use blocks)
    if (eventType === 'assistant' && typeof msgObj === 'object' && msgObj !== null) {
      const content = (msgObj as Record<string, unknown>).content;
      if (Array.isArray(content)) {
        return content
          .filter((block): block is Record<string, unknown> =>
            typeof block === 'object' && block !== null &&
            (block as Record<string, unknown>).type === 'text',
          )
          .map((block) => this.extractAnyText(block.text))
          .filter(Boolean)
          .join('');
      }
    }

    return this.extractAnyText(obj.content)
      || this.extractAnyText(obj.text)
      || this.extractAnyText(obj.output)
      || this.extractAnyText(obj.message)
      || this.extractAnyText(obj.delta)
      || this.extractAnyText(obj.data)
      || this.extractAnyText(obj.item)
      || '';
  }

  private extractAnyText(value: unknown): string {
    if (typeof value === 'string') return value;

    if (Array.isArray(value)) {
      const parts = value
        .map((item) => this.extractAnyText(item))
        .filter((part) => part.length > 0);
      return parts.join('');
    }

    if (typeof value === 'object' && value !== null) {
      const record = value as Record<string, unknown>;
      return this.extractAnyText(record.text)
        || this.extractAnyText(record.content)
        || this.extractAnyText(record.value)
        || this.extractAnyText(record.output_text)
        || this.extractAnyText(record.delta)
        || this.extractAnyText(record.message)
        || '';
    }

    return '';
  }
}

/** The `result` object of an agy `{"event":"result"}` line, else null. */
function agyResult(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.event !== 'result') return null;
  const result = record.result;
  return typeof result === 'object' && result !== null ? result as Record<string, unknown> : null;
}

/** The text delta of an agy `agent_response` step update, else ''. */
function agyTextDelta(obj: Record<string, unknown>): string {
  if (obj.event !== 'step_update') return '';
  const step = obj.step_update;
  if (typeof step !== 'object' || step === null) return '';
  const record = step as Record<string, unknown>;
  if (record.step_type !== 'agent_response') return '';
  return typeof record.text_delta === 'string' ? record.text_delta : '';
}
