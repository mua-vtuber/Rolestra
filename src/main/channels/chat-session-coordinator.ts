import { createHash } from 'node:crypto';
import type { AbsolutePath } from '../../shared/absolute-path';
import type { Message as ChannelMessage } from '../../shared/message-types';
import type { CompletionOptions, Message as ProviderMessage } from '../../shared/provider-types';
import type { BaseProvider } from '../providers/provider-interface';
import { ChatCliSessionMissingError, CliProvider } from '../providers/cli/cli-provider';
import { createProvider } from '../providers/factory';
import { CHAT_HISTORY_LIMIT } from './chat-limits';
import { ChatSessionRepository, type VisibleMessageSlice } from './chat-session-repository';
import { collectChatOutput, isEmptyChatOutput, toModelInputMessage, userRenamedModelLine } from './chat-whisper-output';

const MAX_IDLE_CLI_SESSIONS = 8;
// W11: the real version marker of the room output contract is the
// `roomOutputPersona` text, not this string. If the contract changes while
// the persona text stays the same, bump this value.
// v2 (spec 2026-09-29 §B2/§C): the persona moved from the first input into
// the CLI system prompt file, and participants are addressed by opaque alias.
// A resumed v1 session would keep the CLI's recorded coding prompt and the
// raw provider ids it already saw, so every v1 session is rebuilt once.
const PROMPT_SCHEMA = 'room-whisper-json-v2';
// v2: stored system rows (legacy failure lines included) left model input.
// The meaning of v2 gained one exception — the invite notice row reaches
// models as a join line — but it was deliberately NOT raised, so no session
// is rebuilt by that update (spec 2026-10-22 user-nickname 7-4). A resumed
// session simply never sees invite notices from before its checkpoint; the
// per-turn recipient list already tells it who is in the room.
const VISIBILITY_SCHEMA = 'room-provider-v2';

type ScopedCliProvider = Pick<CliProvider,
  'streamCompletion' | 'getChatSessionId' | 'resetConversationContext' | 'cooldown'>;

export interface ChatSessionTurn {
  channelId: string;
  provider: BaseProvider;
  persona: string;
  options: CompletionOptions;
  currentStateHint: string;
  /**
   * True for a private reply: it answers the new root whisper and is skipped
   * when nothing unseen is visible. A regular turn resumes a live session with
   * the current state hint alone instead of being skipped.
   */
  requiresNewInput: boolean;
  /**
   * The user's name for this whole turn (spec 2026-10-22 user-nickname 6-1),
   * read once where the turn is built. Never part of the fingerprint: a
   * rename keeps the session and sends one notice instead (6-2).
   */
  userName: string;
  speakerName(authorId: string): string;
  assertActive(): void;
  /** Validates and stores the output; throwing keeps the checkpoint unsaved. */
  appendReply(content: string): void;
  signal?: AbortSignal;
  /** Called once when the turn leaves the shared CLI queue and starts running. */
  onStart(): void;
}

/**
 * CLI input rows in the one model-facing form shared with the API history
 * (`toModelInputMessage`): current names in labels (the observer UI keeps
 * showing the stored names), the turn's user name for the user, the invite
 * notice as a join line, and any other stored system row refused instead of
 * passed to the CLI.
 */
function toProviderMessages(messages: ChannelMessage[], speakerName: (id: string) => string,
  userName: string): ProviderMessage[] {
  return messages.map((message) => toModelInputMessage(message, speakerName, userName));
}

/**
 * Cools every clone down even when one fails: a clone whose process tree
 * could not be killed must not leave the others running. Failures are
 * collected and thrown together after all clones were tried.
 */
async function cooldownAll(clones: readonly ScopedCliProvider[]): Promise<void> {
  const results = await Promise.allSettled(clones.map((clone) => clone.cooldown()));
  const failures = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, `${failures.length} CLI clones failed to cool down`);
}

/** Room-scoped CLI clones and crash-safe durable continuation checkpoints. */
export class ChatSessionCoordinator {
  private readonly clones = new Map<string, ScopedCliProvider>();
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly repository: ChatSessionRepository,
    /** Where each clone keeps its persona file (`files/chat-cli-instructions.ts`). */
    private readonly instructionsDir: AbsolutePath,
    private readonly createClone: (source: BaseProvider) => ScopedCliProvider = (source) => {
      if (source.config.type !== 'cli') throw new Error('Scoped chat requires a CLI provider');
      // F3 (QA defect 1): no `persona` passed — the clone's own
      // `this.persona` is never read by streamCompletion; the actual
      // persona text always arrives as the `persona` PARAMETER on each
      // `respond()` call (see toProviderMessages / respondNow below).
      const clone = createProvider({
        id: source.id, displayName: source.displayName,
        config: source.config,
      });
      if (!(clone instanceof CliProvider)) throw new Error('CLI factory returned a non-CLI provider');
      return clone;
    },
  ) {}

  /**
   * Serializes CLI turns, including turns in different rooms sharing one
   * connection: evicting an idle clone must never stop a clone mid-response.
   * Null means the turn produced no content (or was cancelled while queued);
   * the caller decides whether that is a closed room or a failure to report.
   */
  respond(input: ChatSessionTurn): Promise<string | null> {
    const result = this.queue.then(() => this.respondNow(input));
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async respondNow(input: ChatSessionTurn): Promise<string | null> {
    input.assertActive();
    if (input.signal?.aborted) return null;
    input.onStart();
    const { channelId, provider, persona } = input;
    const providerId = provider.id;
    const fingerprint = createHash('sha256').update(JSON.stringify({
      persona, config: provider.config, promptSchema: PROMPT_SCHEMA, visibility: VISIBILITY_SCHEMA,
    })).digest('hex');
    const checkpoint = this.repository.load(channelId, providerId);
    let sessionId = checkpoint?.contextFingerprint === fingerprint ? checkpoint.sessionId : null;
    let slice: VisibleMessageSlice | null = sessionId && checkpoint?.lastMessageId
      ? this.repository.listVisibleAfter(channelId, providerId, checkpoint.lastMessageId)
      : null;
    if (slice === null) {
      sessionId = null;
      slice = this.repository.listVisibleRecent(channelId, providerId, CHAT_HISTORY_LIMIT);
    }
    // Nothing unseen: a live session still takes a regular turn from the hint
    // alone (already delivered messages are never re-sent).
    if (slice.messages.length === 0 && (sessionId === null || input.requiresNewInput)) return null;
    // A resumed session that last received another user name gets one notice
    // ahead of its new input (spec 2026-10-22 6-2). A new or recovered session
    // gets the recent rows under the current name instead, so no notice. The
    // notice is not new input: the skip check above already ran without it.
    const delivered = sessionId !== null ? checkpoint?.userNameDelivered : undefined;
    const renameNotice: ProviderMessage | null = delivered !== undefined && delivered !== input.userName
      ? { role: 'user', content: userRenamedModelLine(delivered, input.userName) } : null;
    // A crash or cancellation cannot leave a durable session pointing past the app transcript.
    this.repository.invalidate(channelId, providerId);
    const clone = await this.getClone(channelId, provider, fingerprint);
    let content = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      content = '';
      try {
        const messages = toProviderMessages(slice.messages, input.speakerName, input.userName);
        // First item of the resumed input; a recovery attempt (sessionId null) drops it.
        if (sessionId !== null && renameNotice !== null) messages.unshift(renameNotice);
        // The persistent CLI adapter uses the hint on resume. Fresh/recovered
        // sessions need it as a current instruction too; persona stays stable.
        if (sessionId === null) messages.push({ role: 'system', content: input.currentStateHint });
        content = await collectChatOutput(clone.streamCompletion(messages, persona, {
          ...input.options,
          chatSession: {
            scopeKey: `${channelId}:${providerId}`,
            resumeSessionId: sessionId,
            currentStateHint: input.currentStateHint,
            instructionsDir: this.instructionsDir,
          },
        }, input.signal), input.signal, (chunk) => { content += chunk; });
        break;
      } catch (error) {
        if (!(error instanceof ChatCliSessionMissingError) || attempt !== 0 || sessionId === null || content.length > 0) {
          throw error;
        }
        // A native session was pruned. Rebuild once from the visible app transcript.
        clone.resetConversationContext();
        sessionId = null;
        slice = this.repository.listVisibleRecent(channelId, providerId, CHAT_HISTORY_LIMIT);
        if (slice.messages.length === 0) return null;
      }
    }
    if (isEmptyChatOutput(content) || input.signal?.aborted) return null;
    input.assertActive();
    input.appendReply(content);
    const newSessionId = clone.getChatSessionId();
    if (newSessionId && slice.lastInputMessageId) {
      this.repository.save({ channelId, providerId, sessionId: newSessionId,
        contextFingerprint: fingerprint, lastMessageId: slice.lastInputMessageId, userNameDelivered: input.userName });
    }
    return content;
  }

  private async getClone(channelId: string, source: BaseProvider, fingerprint: string): Promise<ScopedCliProvider> {
    const prefix = `${channelId}:${source.id}:`;
    const key = `${prefix}${fingerprint}`;
    const cached = this.clones.get(key);
    if (cached) {
      this.clones.delete(key);
      this.clones.set(key, cached);
      return cached;
    }
    const retired: ScopedCliProvider[] = [];
    for (const [oldKey, oldClone] of this.clones) {
      if (oldKey.startsWith(prefix)) {
        this.clones.delete(oldKey);
        retired.push(oldClone);
      }
    }
    if (this.clones.size >= MAX_IDLE_CLI_SESSIONS) {
      const oldest = this.clones.entries().next().value as [string, ScopedCliProvider] | undefined;
      if (oldest) {
        this.clones.delete(oldest[0]);
        retired.push(oldest[1]);
      }
    }
    await cooldownAll(retired);
    const clone = this.createClone(source);
    this.clones.set(key, clone);
    return clone;
  }

  async closeRoom(channelId: string): Promise<void> {
    this.repository.invalidateRoom(channelId);
    await this.queue;
    const closing: ScopedCliProvider[] = [];
    for (const [key, clone] of this.clones) {
      if (key.startsWith(`${channelId}:`)) {
        this.clones.delete(key);
        closing.push(clone);
      }
    }
    await cooldownAll(closing);
  }

  async shutdown(): Promise<void> {
    await this.queue;
    await Promise.allSettled([...this.clones.values()].map((clone) => clone.cooldown()));
    this.clones.clear();
  }
}
