/**
 * CLI Provider base class — abstract foundation for all CLI-based AI providers.
 *
 * Starts CLIs with child_process.spawn, never a shell (Windows `.cmd` shims
 * go through windows-command.ts), and stops them as a whole process tree
 * (kill-process-tree.ts). Supports persistent and per-turn strategies.
 *
 * This is a thin orchestration shell. Actual logic is delegated to:
 * - CliSessionState    — mutable per-session state
 * - CliOutputParser    — stdout parsing (stream-json, jsonl, raw)
 * - CliPromptBuilder   — prompt/payload construction
 * - CliProcessManager  — subprocess spawn/kill lifecycle
 * - CliStreamer        — async stdout reading with hang timeout
 * - streamPerTurn / streamPersistent — the two turn strategies
 *   (cli-per-turn-stream.ts / cli-persistent-stream.ts)
 * - cli-runtime-config.ts, chat-cli-session-error.ts, cli-workspace-key.ts
 *
 * D1 (2026-09-28): the legacy CLI "worker" permission-mode path
 * (`respawnWithPermissions()` and friends) was removed — no production
 * caller ever reached it, so `buildCliConfig()` always builds read-only argv.
 */

import { BaseProvider } from '../provider-interface';
import type { ConnectionFailure } from '../../../shared/connection-failure-types';
import { probeFailure } from '../connection-failure';
import type {
  ChatCliSessionOptions,
  CliWorkspaceContext,
  Message,
  CompletionOptions,
} from '../../../shared/provider-types';
import type { CliPermissionAdapter, ReadOnlyAdapterContext } from './permission-adapter';
import type { ParsedCliPermissionRequest } from './cli-permission-parser';
import type { CliStreamerCallbacks } from './cli-stream';
import type { CliProviderInit, CliRuntimeConfig } from './cli-runtime-config';

import { CliWorkspaceRequiredError } from './cli-workspace';
import {
  applyChannelPermissionFilter,
  createPermissionFilterLogGuard,
  type PermissionFilterLogGuard,
} from './cli-channel-permissions';
import { CliSessionState } from './cli-session-state';
import { CliOutputParser } from './cli-output-parser';
import { CliPromptBuilder } from './cli-prompt-builder';
import { CliProcessManager } from './cli-process';
import { CliStreamer } from './cli-stream';
import { streamPerTurn, type CliTurnDeps } from './cli-per-turn-stream';
import { streamPersistent } from './cli-persistent-stream';
import { ChatCliSessionMissingError, isMissingChatSessionError } from './chat-cli-session-error';
import { cliWorkspaceKey, toCliVisiblePath } from './cli-workspace-key';
import { chatCliInstructionArgs, chatCliIsolationArgs } from './chat-cli-isolation';
import { ChatCliInstructionFile, chatCliInstructionFilePath } from '../../files/chat-cli-instructions';
import { tryGetLogger } from '../../log/logger-accessor';

// Re-exports for existing importers of this module.
export { resolveWindowsCommand } from './windows-command';
export type { CliRuntimeConfig, CliProviderInit } from './cli-runtime-config';
export { ChatCliSessionMissingError } from './chat-cli-session-error';

/**
 * Callback type for CLI native permission requests.
 *
 * Implementations should display an approval UI and return a Promise that
 * resolves to true (approved) or false (rejected).
 *
 * @param participantId - The provider/participant ID that owns the CLI process.
 * @param req - Parsed permission request data from the CLI.
 */
export type CliPermissionRequestCallback = (
  participantId: string,
  req: ParsedCliPermissionRequest,
) => Promise<boolean>;

export class CliProvider extends BaseProvider {
  protected readonly cliConfig: CliRuntimeConfig;

  // Delegated modules
  private readonly sessionState = new CliSessionState();
  private readonly outputParser = new CliOutputParser();
  private readonly promptBuilder = new CliPromptBuilder();
  private readonly processManager = new CliProcessManager();
  private readonly streamer = new CliStreamer(
    this.outputParser,
    this.sessionState,
  );

  /** Workspace currently associated with the cached CLI conversation. */
  private _activeWorkspaceKey: string | null = null;
  /**
   * WP11c 항목 8 — 채널 권한 사유 로그를 workspace 당 한 번만 남기기 위한
   * 기록장. filter 는 매 turn 도는데 사유는 workspace 가 바뀔 때만 달라진다.
   */
  private readonly permissionFilterLogGuard: PermissionFilterLogGuard =
    createPermissionFilterLogGuard();

  /** Callback for CLI-native permission requests. Set by TurnExecutor before each turn. */
  private _permissionRequestCallback: CliPermissionRequestCallback | null = null;

  /** Chat/vote only: the persona file that replaces the CLI's default system prompt. */
  private readonly chatInstructionFile = new ChatCliInstructionFile();

  constructor(init: CliProviderInit) {
    super(init);
    this.cliConfig = init.cliConfig;
  }

  /** Get the permission adapter, if configured. */
  getPermissionAdapter(): CliPermissionAdapter | null {
    return this.cliConfig.permissionAdapter ?? null;
  }

  /**
   * Register a callback to handle CLI-native permission requests.
   *
   * The callback is invoked when the CLI emits a permission_request event.
   * It should display an approval UI and return true (approved) or false (rejected).
   * Pass null to clear the callback (e.g. after the turn ends).
   */
  setPermissionRequestCallback(cb: CliPermissionRequestCallback | null): void {
    this._permissionRequestCallback = cb;
  }

  /** Build CliStreamerCallbacks from the current permission request callback. */
  private buildStreamerCallbacks(): CliStreamerCallbacks | undefined {
    if (!this._permissionRequestCallback) return undefined;
    const cb = this._permissionRequestCallback;
    return {
      onPermissionRequest: (req) => cb(this.id, req),
    };
  }

  // ── Lifecycle ─────────────────────────────────────────────

  async warmup(): Promise<void> {
    const cmd = this.cliConfig.command;
    console.log(`[cli:warmup] starting: command=${cmd}, strategy=${this.cliConfig.sessionStrategy}`);
    this.setStatus('warming-up');
    const failure = await this.checkConnection();
    console.log(`[cli:warmup] check result: ${failure === null ? 'ok' : failure.code}, command=${cmd}`);
    this.recordConnectionCheck(failure);
    this.setStatus(failure === null ? 'ready' : 'not-installed');
  }

  async cooldown(): Promise<void> {
    // Awaited: the caller (room close, idle clone eviction, shutdown) moves
    // on only after the CLI and everything it started are gone.
    try {
      await this.processManager.kill();
    } finally {
      this.discardChatInstructionFile();
      this.setStatus('not-installed');
    }
  }

  private discardChatInstructionFile(): void {
    try {
      this.chatInstructionFile.discard();
    } catch (error) {
      // Cleanup must not stop the caller from cooling down other clones; the
      // leftover file is logged here and removed at the next app start.
      const cause = error instanceof Error ? error.message : String(error);
      const logger = tryGetLogger();
      if (logger) {
        logger.error({ component: 'cli-provider', action: 'chat-instructions-discard',
          result: 'failure', metadata: { providerId: this.id, cause } });
      } else {
        console.error(`[cli-provider] chat instruction file cleanup failed (${this.id}): ${cause}`);
      }
    }
  }

  async validateConnection(): Promise<boolean> {
    return (await this.checkConnection()) === null;
  }

  async ping(): Promise<boolean> {
    return (await this.checkConnection()) === null;
  }

  /**
   * `<command> --version` only — no permission argv and no cwd, so the base
   * config goes in as is. Names why the CLI could not run (QA Medium-1).
   */
  async checkConnection(): Promise<ConnectionFailure | null> {
    try {
      return await this.processManager.check(this.cliConfig);
    } catch (error) {
      return probeFailure(error);
    }
  }

  /**
   * Drop any cached conversation context so the next `streamCompletion`
   * starts fresh (the chat session coordinator does this when a saved native
   * session is gone). Per-turn providers (Codex) only need `sessionState`
   * cleared. A persistent provider (Claude Code) keeps conversation memory
   * inside its long-running process, so that process is stopped as well and
   * the next call respawns a fresh one.
   */
  override resetConversationContext(): void {
    this.sessionState.clearSession();
    this.sessionState.resetForTurn();
    if (this.cliConfig.sessionStrategy === 'persistent') {
      this.killPersistentInBackground('reset-kill');
    }
  }

  /** Captured after a completed room turn; never exposes meeting state to the room. */
  getChatSessionId(): string | null {
    return this.sessionState.sessionId;
  }

  // ── Streaming ─────────────────────────────────────────────

  async *streamCompletion(
    messages: Message[],
    persona: string,
    options?: CompletionOptions,
    signal?: AbortSignal,
  ): AsyncGenerator<string> {
    if (signal?.aborted) {
      return;
    }

    // Optional warmup delay on first call.
    const workspace = this.resolveWorkspace(options);
    const config = this.buildCliConfig(workspace, options?.chatSession, persona);
    await this.ensureWorkspaceIsolation(config);
    // Scoped chat: the persona is the CLI system prompt (instruction file), never input.
    const inputPersona = options?.chatSession ? '' : persona;
    if (options?.chatSession) {
      const desired = options.chatSession.resumeSessionId;
      if (this.sessionState.sessionId !== desired) {
        await this.processManager.kill();
        this.sessionState.sessionId = desired;
      }
      // Claude uses --session-id to choose a new ID; saved rooms require --resume.
      if (config.sessionStrategy === 'persistent') config.sessionIdFlag = '--resume';
    }
    if (!this.sessionState.warmedUp && config.warmupDelay) {
      this.sessionState.warmedUp = true;
      await new Promise<void>((r) => setTimeout(r, config.warmupDelay ?? 0));
      if (signal?.aborted) return;
    }

    this.setStatus('busy');
    this.sessionState.isFirstResponse = true;

    let emittedText = false;
    try {
      const stream = this.cliConfig.sessionStrategy === 'per-turn'
        ? streamPerTurn(this.turnDeps(), config, messages, inputPersona, options, signal)
        : streamPersistent(this.turnDeps(), config, messages, inputPersona, options, signal);
      for await (const token of stream) {
        emittedText = true;
        yield token;
      }
    } catch (error) {
      if (options?.chatSession) {
        this.sessionState.clearSession();
        await this.processManager.kill();
      }
      if (options?.chatSession?.resumeSessionId && !emittedText && isMissingChatSessionError(error)) {
        throw new ChatCliSessionMissingError(error instanceof Error ? error.message : String(error));
      }
      throw error;
    } finally {
      if (this.status === 'busy') {
        this.setStatus('ready');
      }
    }
  }

  // ── Protected helpers ─────────────────────────────────────

  private buildCliConfig(workspace: CliWorkspaceContext, chat: ChatCliSessionOptions | undefined,
    persona: string): CliRuntimeConfig {
    if (chat !== undefined && !chat.scopeKey.trim()) {
      throw new Error('Scoped chat CLI requires a nonempty scope key');
    }
    // The instruction file is part of the key: a different persona respawns
    // a persistent CLI instead of reusing one started with the old prompt.
    const instructionFile = chat
      ? chatCliInstructionFilePath(chat.instructionsDir, chat.scopeKey, persona) : null;
    const workspaceKey = cliWorkspaceKey(workspace) +
      (chat ? `|chat:${chat.scopeKey}|${instructionFile}` : '');
    const adapter = this.cliConfig.permissionAdapter;
    if (!adapter) {
      if (chat) throw new Error('Scoped chat CLI requires a permission adapter');
      return { ...this.cliConfig, cwd: workspace.cwd, workspaceKey };
    }

    // 읽기 전용 argv 는 cwd + consensusPath 만 쓴다 (`buildReadOnlyPermissionFlags`).
    // Worker-mode argv was removed in D1 (see the file header).
    const wslDistro = this.cliConfig.wslDistro;
    const readOnlyCtx: ReadOnlyAdapterContext = {
      cwd: toCliVisiblePath(workspace.cwd, wslDistro),
      consensusPath: toCliVisiblePath(workspace.consensusPath, wslDistro),
    };
    const baseArgs = adapter.buildReadOnlyArgs(readOnlyCtx);
    const permArgs = applyChannelPermissionFilter({
      workspace,
      baseArgs,
      adapter,
      providerId: this.id,
      workspaceKey,
      logGuard: this.permissionFilterLogGuard,
    });
    const isolationArgs = chat && instructionFile ? [
      ...chatCliIsolationArgs(adapter, readOnlyCtx.cwd),
      ...chatCliInstructionArgs(adapter,
        toCliVisiblePath(this.chatInstructionFile.prepare(instructionFile, workspace.cwd, persona), wslDistro)),
    ] : [];

    if (permArgs.length === 0 && isolationArgs.length === 0) {
      return { ...this.cliConfig, cwd: workspace.cwd, workspaceKey };
    }

    return {
      ...this.cliConfig,
      args: [...this.cliConfig.args, ...permArgs, ...isolationArgs],
      cwd: workspace.cwd,
      workspaceKey,
    };
  }

  /**
   * R12-X T4 — workspace 는 호출자가 반드시 넘긴다.
   *
   * 옛 구조는 workspace 가 없으면 합의 폴더나 `process.cwd()` 를 스스로
   * 골랐고, 그래서 DM 응답 / 회의록 요약 / 메모리 reflection 이 앱 실행
   * 폴더에서 CLI 를 띄웠다. 이제는 빠진 즉시 멈춘다.
   */
  private resolveWorkspace(options?: CompletionOptions): CliWorkspaceContext {
    const explicit = options?.cliWorkspace;
    if (!explicit) {
      throw new CliWorkspaceRequiredError(this.id);
    }
    return explicit;
  }

  private async ensureWorkspaceIsolation(config: CliRuntimeConfig): Promise<void> {
    const nextKey = config.workspaceKey ?? null;
    if (
      nextKey &&
      this._activeWorkspaceKey &&
      this._activeWorkspaceKey !== nextKey
    ) {
      this.sessionState.clearSession();
      this.sessionState.resetForTurn();
      this._activeWorkspaceKey = nextKey;
      await this.processManager.kill();
      return;
    }
    this._activeWorkspaceKey = nextKey;
  }

  /** Persistent CLI process stop, for callers that cannot await it. */
  private killPersistentInBackground(action: string): void {
    this.processManager.kill().then(undefined, (error: unknown) => {
      // killProcessTree already logged the cause; this names the provider.
      const cause = error instanceof Error ? error.message : String(error);
      const logger = tryGetLogger();
      if (logger) {
        logger.error({ component: 'cli-provider', action, result: 'failure',
          metadata: { providerId: this.id, cause } });
      } else {
        console.error(`[cli-provider] ${action} failed (${this.id}): ${cause}`);
      }
    });
  }

  private turnDeps(): CliTurnDeps {
    return {
      sessionState: this.sessionState,
      outputParser: this.outputParser,
      promptBuilder: this.promptBuilder,
      processManager: this.processManager,
      streamer: this.streamer,
      streamerCallbacks: this.buildStreamerCallbacks(),
    };
  }
}
