/**
 * CLI-native permission requests met while reading a stream-json stdout
 * (e.g. Claude Code). Shared by the per-turn and persistent readers: both
 * suspend their hang timer, ask the callback, and write the answer back to
 * the CLI's stdin.
 */

import type { ChildProcess } from 'node:child_process';
import { ClaudeCodePermissionParser, type ParsedCliPermissionRequest } from './cli-permission-parser';

/**
 * Optional callbacks for CLI stream events that require external coordination.
 */
export interface CliStreamerCallbacks {
  /**
   * Called when the CLI emits a permission_request event.
   *
   * The implementation should present an approval UI to the user and resolve
   * with true (approved) or false (rejected). The hang timer is suspended
   * for the duration of this call.
   *
   * The streamer writes the permission_response back to the CLI stdin after
   * the callback resolves; the callback itself does not need to do this.
   */
  onPermissionRequest?: (req: ParsedCliPermissionRequest) => Promise<boolean>;
}

/**
 * Asks `onPermissionRequest` about `req` and writes the answer to the CLI's
 * stdin. The caller suspends and resumes its own hang timer around this.
 */
export async function answerPermissionRequest(
  proc: ChildProcess,
  onPermissionRequest: (req: ParsedCliPermissionRequest) => Promise<boolean>,
  req: ParsedCliPermissionRequest,
): Promise<void> {
  let approved = false;
  try {
    approved = await onPermissionRequest(req);
  } catch (err) {
    console.warn('[cli-stream] onPermissionRequest callback threw:', err);
  }

  // Write permission response to CLI stdin
  if (proc.stdin && !proc.stdin.destroyed) {
    const responsePayload = new ClaudeCodePermissionParser().buildResponse(req, approved);
    proc.stdin.write(responsePayload, (writeErr) => {
      if (writeErr) console.warn('[cli-stream] stdin write for permission_response failed:', writeErr.message);
    });
  }
}
