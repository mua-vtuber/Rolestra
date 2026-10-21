import { randomUUID } from 'node:crypto';
import type { AbsolutePath } from '../../shared/absolute-path';
import type { ChatVote, ChatVoteError, ChatVoteValue } from '../../shared/chat-vote-types';
import type { Message as ProviderMessage } from '../../shared/provider-types';
import type { Message, MessageViewer } from '../../shared/message-types';
import type { Opinion } from '../../shared/opinion-types';
import { CHAT_VOTE_RESULT_CODE, USER_AUTHOR_LITERAL } from '../../shared/message-types';
import type { MessageService } from '../channels/message-service';
import type { BaseProvider } from '../providers/provider-interface';
import type { OpinionRepository } from './opinion-repository';
import { ChatVoteRepository, type VoteParticipantSnapshot } from './chat-vote-repository';
import { consensusOnlyCliWorkspace } from '../providers/cli/cli-workspace';
import { tryGetLogger } from '../log/logger-accessor';
import { maskSecrets } from '../log/mask-secrets';
import {
  CHAT_HISTORY_LIMIT, CHAT_RESPONSE_MAX_BYTES, CHAT_RESPONSE_TIMEOUT_MS, LOG_ERROR_CAUSE_MAX_CHARS,
} from '../channels/chat-limits';
import { MODEL_USER_SPEAKER_NAME, modelFacingBody, unwrapSingleJsonFence } from '../channels/chat-whisper-output';
import { withChatRuntimeRules } from '../members/persona-builder';
import { participantAlias } from '../channels/participant-alias';
import { describeChatFailure } from '../channels/chat-failure';
import { SystemRowInModelInputError } from '../channels/message-visibility';

type VoteProvider = Pick<BaseProvider, 'streamCompletion' | 'cooldown'>;

export interface ChatVoteRoomLookup {
  get(channelId: string): { archivedAt: number | null } | null;
  listMembers(channelId: string): Array<{
    providerId: string; displayName: string; effectivePersona: string; sortOrder: number;
  }>;
}
export interface ChatVoteMessageLookup {
  listByChannel(channelId: string, options: { limit: number }, viewer?: MessageViewer): Array<
    Pick<Message, 'role' | 'content' | 'authorKind' | 'authorId' | 'meta'>
  >;
}
export interface ChatVoteProviderLookup {
  get(id: string): BaseProvider | undefined;
}
export type IsolatedVoteProviderFactory = (provider: BaseProvider) => VoteProvider;

export interface ChatVoteResultDelivery {
  append: Pick<MessageService, 'append'>['append'];
  assertWritable(channelId: string): void;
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

export class ChatVoteService {
  private readonly controllers = new Map<string, AbortController>();
  private readonly runs = new Set<Promise<void>>();
  private shuttingDown = false;
  constructor(
    private readonly repo: ChatVoteRepository,
    private readonly opinions: OpinionRepository,
    private readonly rooms: ChatVoteRoomLookup,
    private readonly messages: ChatVoteMessageLookup,
    private readonly providers: ChatVoteProviderLookup,
    private readonly createIsolatedProvider: IsolatedVoteProviderFactory,
    private readonly consensusPath: () => string,
    /** Persona files for CLI vote calls (`files/chat-cli-instructions.ts`). */
    private readonly chatCliInstructionsDir: AbsolutePath,
    private readonly timeoutMs = CHAT_RESPONSE_TIMEOUT_MS,
    private readonly resultDelivery?: ChatVoteResultDelivery,
  ) {
    // An unfinished persisted run cannot be resumed: it has no live model call.
    this.repo.interruptRunning();
  }

  getVote(opinionId: string): ChatVote | null { return this.repo.getByOpinion(opinionId); }

  sendResult(opinionId: string): ChatVote {
    if (this.shuttingDown) throw new Error('Chat vote service is shutting down');
    const opinion = this.opinions.get(opinionId);
    if (!opinion || opinion.meetingId !== null ||
        (opinion.kind !== 'self-raised' && opinion.kind !== 'user-raised')) {
      throw new Error(`Chat opinion not found: ${opinionId}`);
    }
    const room = this.rooms.get(opinion.channelId);
    if (!room) throw new Error(`Chat room not found: ${opinion.channelId}`);
    if (room.archivedAt != null) throw new Error(`Chat room archived: ${opinion.channelId}`);
    const vote = this.getVote(opinionId);
    if (!vote || vote.status !== 'completed' || vote.channelId !== opinion.channelId) {
      throw new Error(`Chat vote must be completed: ${opinionId}`);
    }
    if (!this.resultDelivery) throw new Error('Chat vote result delivery is unavailable');
    this.resultDelivery.assertWritable(opinion.channelId);
    if (vote.resultMessageId !== null) return vote;
    try {
      // append commits before its message event starts the normal AI round.
      // A DB trigger commits its durable delivery marker in the same insert.
      const message = this.resultDelivery.append({
        channelId: opinion.channelId, meetingId: null, authorId: USER_AUTHOR_LITERAL,
        authorKind: 'user', role: 'user', content: CHAT_VOTE_RESULT_CODE,
        meta: { chatVoteResult: {
          voteId: vote.id, title: opinion.title ?? '',
          counts: { agree: vote.counts.agree, oppose: vote.counts.oppose,
            abstain: vote.counts.abstain, failed: vote.counts.failed },
        } },
      });
      return { ...vote, resultMessageId: message.id };
    } catch (error) {
      // Another service may have inserted the same result after our read.
      // The delivery table's vote-id key chooses one row; only that append emits.
      const raced = this.getVote(opinionId);
      if (raced?.resultMessageId) return raced;
      throw error;
    }
  }

  startVote(opinionId: string): ChatVote {
    const opinion = this.requireVotableOpinion(opinionId);
    const existing = this.getVote(opinionId);
    if (existing) return existing;
    return this.launch(opinion, null);
  }

  /**
   * Starts an interrupted vote over (spec 2026-10-21 §1): the interrupted
   * record and its ballots are replaced by a fresh run with the current
   * members and context. A running or completed vote comes back unchanged,
   * so a double click starts one run.
   */
  restartVote(opinionId: string): ChatVote {
    const opinion = this.requireVotableOpinion(opinionId);
    const existing = this.getVote(opinionId);
    if (!existing) throw new Error(`Chat vote not found: ${opinionId}`);
    if (existing.status !== 'interrupted') return existing;
    return this.launch(opinion, existing.id);
  }

  private requireVotableOpinion(opinionId: string): Opinion {
    if (this.shuttingDown) throw new Error('Chat vote service is shutting down');
    const opinion = this.opinions.get(opinionId);
    if (!opinion || opinion.meetingId !== null ||
        (opinion.kind !== 'self-raised' && opinion.kind !== 'user-raised')) {
      throw new Error(`Chat opinion not found: ${opinionId}`);
    }
    const room = this.rooms.get(opinion.channelId);
    if (!room) throw new Error(`Chat room not found: ${opinion.channelId}`);
    if (room.archivedAt != null) throw new Error(`Chat room archived: ${opinion.channelId}`);
    return opinion;
  }

  /** `replaceVoteId` names the interrupted vote a restart replaces; null on a first start. */
  private launch(opinion: Opinion, replaceVoteId: string | null): ChatVote {
    const opinionId = opinion.id;
    const snapshots: VoteParticipantSnapshot[] = this.rooms.listMembers(opinion.channelId)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((item) => ({ providerId: item.providerId,
        displayName: item.displayName, persona: item.effectivePersona }));
    if (!snapshots.length) throw new Error('Chat vote requires at least one participant');
    const prompt: ProviderMessage = { role: 'user', content:
      `Proposal: ${opinion.title ?? ''}\n${opinion.content ?? ''}\n` +
      'Respond with only JSON {"opinion":"non-empty opinion","vote":"agree|oppose|abstain"}. ' +
      'No other fields or text.' };
    // Capture every participant's context in this synchronous section, before
    // any participant can submit a vote. Each one reads through its own join
    // boundary (`member-public`, spec 2026-10-20 §8): an invited AI sees only
    // public rows after it joined, an original member sees the same rows as
    // the public viewer. The proposal itself goes to everyone (user decision
    // 8); an empty post-join context is normal and leaves the proposal alone.
    // The viewer already leaves out stored system rows (observer notices,
    // invite notices and legacy failure lines); one that still arrives is
    // refused, never sent. A speaker without a snapshot name is labelled by
    // its opaque alias, never its provider id (spec 2026-09-29 §C).
    const messagesByProvider = new Map<string, ProviderMessage[]>();
    for (const part of snapshots) {
      const history = this.messages.listByChannel(opinion.channelId, { limit: CHAT_HISTORY_LIMIT },
        { kind: 'member-public', providerId: part.providerId })
        .slice().reverse().filter((item) => item.role !== 'tool')
        .map((item): ProviderMessage => {
          if (item.role === 'system') throw new SystemRowInModelInputError(opinion.channelId, null);
          return {
            role: item.role === 'assistant' ? 'assistant' : 'user',
            content: `[Speaker: ${JSON.stringify(item.authorKind === 'user' ? MODEL_USER_SPEAKER_NAME :
              snapshots.find((other) => other.providerId === item.authorId)?.displayName
                ?? participantAlias(opinion.channelId, item.authorId))}]\n${modelFacingBody(item)}`,
          };
        });
      messagesByProvider.set(part.providerId, [...history, prompt]);
    }
    const voteId = randomUUID();
    try {
      if (replaceVoteId === null) this.repo.insert(voteId, opinionId, opinion.channelId, snapshots);
      else if (!this.repo.replaceInterrupted(replaceVoteId, voteId, opinionId, opinion.channelId, snapshots)) {
        // Another restart replaced the interrupted row first; return that run.
        const raced = this.getVote(opinionId);
        if (raced) return raced;
        throw new Error(`Chat vote not found: ${opinionId}`);
      }
    } catch (error) {
      // A second click may race with the first insert; return the persisted
      // row. The interrupted row a failed restart left in place is not one.
      const raced = this.getVote(opinionId);
      if (raced && raced.id !== replaceVoteId) return raced;
      throw error;
    }
    const vote = this.getVote(opinionId);
    if (!vote) throw new Error(`Chat vote missing after insert: ${voteId}`);
    queueMicrotask(() => {
      if (this.shuttingDown) return;
      const run = this.run(voteId, opinion.channelId, snapshots, messagesByProvider);
      this.runs.add(run);
      void run.catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        const logger = tryGetLogger();
        if (logger) {
          logger.error({
            component: 'chat-vote',
            action: 'runner-failed',
            result: 'failure',
            metadata: { channelId: opinion.channelId, cause: maskSecrets(message).slice(0, LOG_ERROR_CAUSE_MAX_CHARS) },
          });
        } else {
          console.error('[chat-vote] runner failed', error);
        }
        this.repo.interruptChannel(opinion.channelId);
      }).finally(() => this.runs.delete(run));
    });
    return vote;
  }

  interruptChannel(channelId: string): void {
    this.repo.interruptChannel(channelId);
    for (const [key, controller] of this.controllers) {
      if (key.startsWith(`${channelId}:`)) controller.abort();
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const controller of this.controllers.values()) controller.abort();
    this.repo.interruptRunning();
    await Promise.allSettled([...this.runs]);
  }

  private async run(
    voteId: string, channelId: string, snapshots: VoteParticipantSnapshot[],
    messagesByProvider: ReadonlyMap<string, ProviderMessage[]>,
  ): Promise<void> {
    for (const part of snapshots) {
      const current = this.repo.getByOpinionForId(voteId);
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
        if (isolated) await isolated.cooldown().catch(() => undefined);
      }
    }
    this.repo.complete(voteId);
  }
}
