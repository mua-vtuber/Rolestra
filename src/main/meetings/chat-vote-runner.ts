import type { AbsolutePath } from '../../shared/absolute-path';
import type { ChatVoteError, ChatVoteValue } from '../../shared/chat-vote-types';
import type { Message, MessageViewer } from '../../shared/message-types';
import type { RoomSeat } from '../../shared/room-seat-types';
import type { Message as ProviderMessage } from '../../shared/provider-types';
import type { BaseProvider } from '../providers/provider-interface';
import type { ChatVoteRepository, VoteParticipantSnapshot } from './chat-vote-repository';
import { consensusOnlyCliWorkspace } from '../providers/cli/cli-workspace';
import { tryGetLogger } from '../log/logger-accessor';
import { maskSecrets } from '../log/mask-secrets';
import {
  CHAT_HISTORY_LIMIT, CHAT_RESPONSE_MAX_BYTES, LOG_ERROR_CAUSE_MAX_CHARS,
} from '../channels/chat-limits';
import {
  modelFacingBody, unwrapSingleJsonFence, userNameHintLine,
} from '../channels/chat-whisper-output';
import { EMPTY_GAME_SYSTEM_LINE_FORMATTERS, modelSystemLine } from '../channels/model-system-lines';
import { withChatRuntimeRules } from '../members/persona-builder';
import { participantAlias } from '../channels/participant-alias';
import { describeChatFailure } from '../channels/chat-failure';

type VoteProvider = Pick<BaseProvider, 'streamCompletion' | 'cooldown'>;

export interface ChatVoteMessageLookup {
  listByChannel(channelId: string, options: { limit: number }, viewer?: MessageViewer): Array<
    Pick<Message, 'role' | 'content' | 'authorKind' | 'authorId' | 'meta'>
  >;
}
export interface ChatVoteProviderLookup {
  get(id: string): BaseProvider | undefined;
}
export type IsolatedVoteProviderFactory = (provider: BaseProvider) => VoteProvider;

const VOTE_RESPONSE_FORMAT_LINE = 'Respond with only JSON {"opinion":"non-empty opinion","vote":"agree|oppose|abstain"}. ' +
  'No other fields or text.';

/**
 * The question every AI participant receives (spec 2026-10-21 unified-vote
 * 5-2, spec 2026-12-10 §5-1). `detail` is the body of an old opinion card,
 * present only when such a vote is restarted; a new vote has none. The user's
 * ballot never enters this text or anything else a model reads (5-7). A
 * player-opened vote ends with the line naming the human user; a spectator-
 * opened vote omits it so models see no user trace.
 */
export function voteQuestionPrompt(
  question: string,
  detail: string | null,
  userName: string,
  openedSeat: RoomSeat,
): ProviderMessage {
  const base = `Vote question: ${question}\n${detail !== null ? `${detail}\n` : ''}${VOTE_RESPONSE_FORMAT_LINE}`;
  return {
    role: 'user',
    content: openedSeat === 'player' ? `${base}\n${userNameHintLine(userName)}` : base,
  };
}

/** W9: the same single-code-fence tolerance as the room-turn and private-reply parsers. */
function parseResponse(raw: string): { opinion: string; vote: ChatVoteValue } | null {
  let value: unknown;
  try { value = JSON.parse(unwrapSingleJsonFence(raw)); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 2 || !Object.hasOwn(record, 'opinion') || !Object.hasOwn(record, 'vote')) return null;
  if (typeof record.opinion !== 'string' || !record.opinion.trim() || record.opinion.length > 100_000) return null;
  if (record.vote !== 'agree' && record.vote !== 'oppose' && record.vote !== 'abstain') return null;
  return { opinion: record.opinion.trim(), vote: record.vote };
}

/**
 * Captures every participant's context in one synchronous section, before
 * any participant can submit a vote. Each one reads through its own join
 * boundary (`member-public`, spec 2026-10-20 §8): an invited AI sees only
 * public rows after it joined, an original member sees the same rows as the
 * public viewer. The question itself goes to everyone; an empty post-join
 * context is normal and leaves the question alone. The viewer already leaves
 * out stored system rows (observer notices and legacy failure lines) except
 * the invite notice, which reads as a join line (spec 2026-10-22 7-2); any
 * other one that still arrives is refused, never sent. A speaker without a
 * snapshot name is labelled by its opaque alias, never its provider id (spec
 * 2026-09-29 §C); the user is `userName`, read once for the whole vote.
 * Messages are the only source: the user's vote ballot is not a message and
 * cannot reach this context (unified-vote 5-1).
 */
export function buildVoteContexts(channelId: string, snapshots: readonly VoteParticipantSnapshot[],
  messages: ChatVoteMessageLookup, prompt: ProviderMessage, userName: string): Map<string, ProviderMessage[]> {
  const messagesByProvider = new Map<string, ProviderMessage[]>();
  const nameOf = (providerId: string): string =>
    snapshots.find((other) => other.providerId === providerId)?.displayName ?? participantAlias(channelId, providerId);
  for (const part of snapshots) {
    const history = messages.listByChannel(channelId, { limit: CHAT_HISTORY_LIMIT },
      { kind: 'member-public', providerId: part.providerId })
      .slice().reverse().filter((item) => item.role !== 'tool')
      .map((item): ProviderMessage => {
        if (item.role === 'system') {
          return {
            role: 'user',
            content: modelSystemLine(item, { userName, nameFor: nameOf }, EMPTY_GAME_SYSTEM_LINE_FORMATTERS, channelId),
          };
        }
        return {
          role: item.role === 'assistant' ? 'assistant' : 'user',
          content: `[Speaker: ${JSON.stringify(item.authorKind === 'user' ? userName : nameOf(item.authorId))}]\n` +
            modelFacingBody(item),
        };
      });
    messagesByProvider.set(part.providerId, [...history, prompt]);
  }
  return messagesByProvider;
}

/**
 * Runs the AI side of a vote: participants in order, one isolated provider
 * call each, each limited to the response timeout and size. The loop never
 * reads or waits for the user's ballot; completing the vote also checks it.
 */
export class ChatVoteRunner {
  private readonly controllers = new Map<string, AbortController>();
  private readonly runs = new Set<Promise<void>>();
  private stopping = false;

  constructor(
    private readonly repo: ChatVoteRepository,
    private readonly providers: ChatVoteProviderLookup,
    private readonly createIsolatedProvider: IsolatedVoteProviderFactory,
    private readonly consensusPath: () => string,
    /** Persona files for CLI vote calls (`files/chat-cli-instructions.ts`). */
    private readonly chatCliInstructionsDir: AbsolutePath,
    private readonly timeoutMs: number,
  ) {}

  get shuttingDown(): boolean { return this.stopping; }

  /** Queues the run after the caller's transaction returned the stored vote. */
  start(voteId: string, channelId: string, snapshots: VoteParticipantSnapshot[],
    messagesByProvider: ReadonlyMap<string, ProviderMessage[]>): void {
    queueMicrotask(() => {
      if (this.stopping) return;
      const run = this.run(voteId, channelId, snapshots, messagesByProvider);
      this.runs.add(run);
      void run.catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        const logger = tryGetLogger();
        if (logger) {
          logger.error({
            component: 'chat-vote',
            action: 'runner-failed',
            result: 'failure',
            metadata: { channelId, cause: maskSecrets(message).slice(0, LOG_ERROR_CAUSE_MAX_CHARS) },
          });
        } else {
          console.error('[chat-vote] runner failed', error);
        }
        this.repo.interruptChannel(channelId);
      }).finally(() => this.runs.delete(run));
    });
  }

  /** Aborts the live call of a closed room; the caller already interrupted its votes. */
  abortChannel(channelId: string): void {
    for (const [key, controller] of this.controllers) {
      if (key.startsWith(`${channelId}:`)) controller.abort();
    }
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    for (const controller of this.controllers.values()) controller.abort();
    this.repo.interruptRunning();
    await Promise.allSettled([...this.runs]);
  }

  private async run(
    voteId: string, channelId: string, snapshots: VoteParticipantSnapshot[],
    messagesByProvider: ReadonlyMap<string, ProviderMessage[]>,
  ): Promise<void> {
    for (const part of snapshots) {
      const current = this.repo.getById(voteId);
      if (!current || current.status !== 'running') return;
      const messages = messagesByProvider.get(part.providerId);
      if (!messages) throw new Error(`Vote context missing for participant: ${part.providerId}`);
      const provider = this.providers.get(part.providerId);
      if (!provider) {
        this.repo.settleParticipant(voteId, part.providerId, { status: 'failed', opinion: null, vote: null, error: 'provider_unavailable',
          errorCause: null, errorDetail: null });
        continue;
      }
      const controller = new AbortController();
      const key = `${channelId}:${voteId}:${part.providerId}`;
      this.controllers.set(key, controller);
      let isolated: VoteProvider | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      let oversized = false;
      let onAbort: (() => void) | undefined;
      try {
        isolated = this.createIsolatedProvider(provider);
        const voteProvider = isolated;
        const work = async () => {
          let raw = '';
          const options = provider.type === 'cli'
            ? { cliWorkspace: consensusOnlyCliWorkspace(this.consensusPath()),
                chatSession: { scopeKey: `vote:${voteId}:${part.providerId}`, resumeSessionId: null,
                  currentStateHint: '', instructionsDir: this.chatCliInstructionsDir } }
            : undefined;
          // Runtime rules join the stored snapshot persona here (spec 2026-10-01 F4-6).
          const persona = withChatRuntimeRules(part.persona);
          for await (const chunk of voteProvider.streamCompletion(messages, persona, options, controller.signal)) {
            raw += chunk;
            if (Buffer.byteLength(raw, 'utf8') > CHAT_RESPONSE_MAX_BYTES) {
              oversized = true;
              controller.abort(); throw new Error('Vote response too large');
            }
          }
          return raw;
        };
        const raw = await Promise.race([work(), new Promise<never>((_, reject) => {
          timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new Error('Vote timeout')); }, this.timeoutMs);
        }), new Promise<never>((_, reject) => {
          onAbort = () => reject(new Error('Vote interrupted'));
          controller.signal.addEventListener('abort', onAbort, { once: true });
        })]);
        const parsed = parseResponse(raw);
        this.repo.settleParticipant(voteId, part.providerId,
          !this.providers.get(part.providerId)
            ? { status: 'failed', opinion: null, vote: null, error: 'provider_unavailable', errorCause: null, errorDetail: null }
            : parsed
              ? { status: 'submitted', opinion: parsed.opinion, vote: parsed.vote, error: null, errorCause: null, errorDetail: null }
              : { status: 'failed', opinion: null, vote: null, error: 'invalid_response', errorCause: null, errorDetail: null });
      } catch (error) {
        const code: ChatVoteError = !this.providers.get(part.providerId)
          ? 'provider_unavailable' : timedOut
          ? 'timeout' : oversized ? 'invalid_response'
            : controller.signal.aborted ? 'interrupted' : 'provider_error';
        // Only a provider failure can carry a known cause (spec 2026-10-08 F3).
        const failure = code === 'provider_error' ? describeChatFailure(error, false, provider.config) : null;
        this.repo.settleParticipant(voteId, part.providerId, {
          status: 'failed', opinion: null, vote: null, error: code,
          errorCause: failure?.cause ?? null, errorDetail: failure?.causeDetail ?? null,
        });
      } finally {
        if (timer) clearTimeout(timer);
        if (onAbort) controller.signal.removeEventListener('abort', onAbort);
        this.controllers.delete(key);
        // A failed cleanup (e.g. the CLI process tree could not be killed) must
        // not stop the next participant, but it is logged with its cause.
        if (isolated) {
          await isolated.cooldown().catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            const logger = tryGetLogger();
            if (logger) {
              logger.error({
                component: 'chat-vote',
                action: 'cooldown-failed',
                result: 'failure',
                metadata: { channelId, providerId: part.providerId,
                  cause: maskSecrets(message).slice(0, LOG_ERROR_CAUSE_MAX_CHARS) },
              });
            } else {
              console.error('[chat-vote] cooldown failed', error);
            }
          });
        }
      }
    }
    // Completes only when the user's ballot is not pending either (spec 5-5).
    this.repo.complete(voteId);
  }
}
