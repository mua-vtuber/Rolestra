/**
 * Where a scoped chat CLI gets its persona, per CLI (split out of
 * cli-provider.ts, spec 2026-12-09 §4.2):
 * - Claude / Codex: a persona file outside the working folder
 *   (`files/chat-cli-instructions.ts`).
 * - agy: a named agent file inside `<cwd>/.agents/agents/`
 *   (`files/agy-agent-file.ts`).
 * Codex also needs the tool-free model catalog copy (`codex-model-catalog.ts`).
 *
 * One instance per CliProvider; it owns at most one persona file of each kind.
 */
import type { AbsolutePath } from '../../../shared/absolute-path';
import type { ChatCliSessionOptions, CliWorkspaceContext } from '../../../shared/provider-types';
import { ChatCliInstructionFile, chatCliInstructionFilePath } from '../../files/chat-cli-instructions';
import { AgyAgentFile, agyAgentName } from '../../files/agy-agent-file';
import { chatCliInstructionArgs, chatCliIsolationArgs } from './chat-cli-isolation';
import { prepareCodexModelCatalog, wslCodexModelsCachePath } from '../../files/codex-model-catalog';
import { toCliVisiblePath } from './cli-workspace-key';
import {
  AntigravityPermissionAdapter,
  CodexPermissionAdapter,
  type CliPermissionAdapter,
} from './permission-adapter';

export class ChatCliInstructionTarget {
  private readonly instructionFile = new ChatCliInstructionFile();
  private readonly agentFile = new AgyAgentFile();

  /**
   * The persona identity that goes into the workspace key: a different
   * persona yields a different file or agent name, so the CLI session
   * starts fresh instead of reusing one started with the old prompt.
   */
  identity(adapter: CliPermissionAdapter | undefined, chat: ChatCliSessionOptions, persona: string): string {
    return adapter instanceof AntigravityPermissionAdapter
      ? agyAgentName(chat.scopeKey, persona)
      : chatCliInstructionFilePath(chat.instructionsDir, chat.scopeKey, persona);
  }

  /** Writes the persona (and Codex catalog) files and returns the isolation + persona args. */
  prepareArgs(adapter: CliPermissionAdapter, chat: ChatCliSessionOptions, workspace: CliWorkspaceContext,
    persona: string, cliVisibleCwd: AbsolutePath, wslDistro: string | undefined): string[] {
    if (adapter instanceof AntigravityPermissionAdapter) {
      const agentName = this.agentFile.prepare(workspace.cwd, chat.scopeKey, persona);
      return [...chatCliIsolationArgs(adapter, cliVisibleCwd), ...chatCliInstructionArgs(adapter, agentName)];
    }
    // The persona file first: it refuses an instructions folder inside the
    // CLI working folder before anything (the Codex catalog) is written there.
    const file = this.instructionFile.prepare(
      chatCliInstructionFilePath(chat.instructionsDir, chat.scopeKey, persona), workspace.cwd, persona);
    const codexModelCatalogFile = adapter instanceof CodexPermissionAdapter
      ? toCliVisiblePath(prepareCodexModelCatalog(chat.instructionsDir,
        wslDistro ? wslCodexModelsCachePath(wslDistro) : undefined), wslDistro) : undefined;
    return [
      ...chatCliIsolationArgs(adapter, cliVisibleCwd, { codexModelCatalogFile }),
      ...chatCliInstructionArgs(adapter, toCliVisiblePath(file, wslDistro)),
    ];
  }

  /** Deletes whichever persona files this owner holds. Both are tried; the first failure is rethrown. */
  discard(): void {
    let failure: unknown = null;
    for (const owned of [this.instructionFile, this.agentFile]) {
      try {
        owned.discard();
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== null) throw failure;
  }
}
