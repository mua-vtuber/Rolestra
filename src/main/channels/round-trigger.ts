/**
 * Single round-start gateway and game-ownership registry
 * (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §1-5).
 *
 * Every chat round in the application enters through `RoundTriggerRegistry.startRound`:
 * it verifies no game owns the room, validates or creates the source row, claims
 * it durably in `chat_whisper_rounds`, and hands it to `RoomAutoResponder.enqueueRound`.
 * While a game trigger is registered for a room, chat rounds are rejected with
 * `game_in_progress` and `message:append` routes to `gameTrigger.acceptUserMessage`.
 */
import { EventEmitter } from 'node:events';
import type { IpcRequest } from '../../shared/ipc-types';
import {
  CHAT_NARRATION_CODE,
  CHAT_ROUND_ADVANCED_CODE,
  CHAT_VOTE_RESULT_CODE,
  USER_AUTHOR_LITERAL,
  isChatPassMessage,
  isChatVoteResultMessage,
  type Message as ChannelMessage,
} from '../../shared/message-types';
import type { GameKind, RoomGameOwner, SeatHolder } from '../../shared/room-seat-types';
import { tryGetLogger } from '../log/logger-accessor';
import type { ChannelService } from './channel-service';
import type { ChatRoomService } from './chat-room-service';
import type { ChatWhisperRoundRepository } from './chat-whisper-round-repository';
import type { MessageService } from './message-service';
import type { RoomActivityProbe } from './room-activity-probe';
import type { RoundEnqueuer } from './room-auto-responder';
import { RoomControlRejectedError } from './room-control-errors';
import type { RoomSeatService } from './room-seat-service';
import { isRoundSourceRow } from './round-source-kinds';
import {
  GameInProgressError,
  GameNotReleasedError,
  RoundClaimLostError,
  RoundSourceInvalidError,
  RoundTriggerConflictError,
} from './round-trigger-errors';

export type RoundOwner =
  | { kind: 'chat' }
  | { kind: 'game'; game: GameKind; gameId: string };

export type UserMessageInput = IpcRequest<'message:append'>;

export type RoundSource =
  | { kind: 'advance' }
  | { kind: 'auto'; runId: string }
  | { kind: 'user_message'; messageId: string }
  | { kind: 'pass'; messageId: string }
  | { kind: 'narration'; messageId: string }
  | { kind: 'vote_result'; messageId: string };

export interface ChatRoundTrigger {
  readonly owner: { kind: 'chat' };
  acceptUserMessage(channelId: string, holder: SeatHolder, input: UserMessageInput): ChannelMessage;
  startRound(channelId: string, source: RoundSource): { sourceMessageId: string };
}

export interface GameRoundTrigger {
  readonly owner: { kind: 'game'; game: GameKind; gameId: string };
  acceptUserMessage(channelId: string, holder: SeatHolder, input: UserMessageInput): ChannelMessage;
  endForArchive(): void;
}

export type RoundTrigger = ChatRoundTrigger | GameRoundTrigger;

/** Seats allowed to call `chat:advance-round` (spec §1-3). */
export const ADVANCE_ROUND_SEATS = ['spectator'] as const;

/** Emitted with `{ channelId, gameOwner: RoomGameOwner | null }` on game register/release. */
export const GAME_OWNER_CHANGED_EVENT = 'game-owner-changed' as const;

export interface RoundTriggerDeps {
  seats: Pick<RoomSeatService, 'assertUserCanSpeak'>;
  messages: Pick<MessageService, 'append' | 'get'>;
  channels: Pick<ChannelService, 'get'>;
  rooms: Pick<ChatRoomService, 'get'>;
  claims: Pick<ChatWhisperRoundRepository, 'claim'>;
  enqueuer: RoundEnqueuer;
  probe: RoomActivityProbe;
  now: () => number;
}

function matchesExpectedKind(
  row: ChannelMessage,
  kind: 'user_message' | 'pass' | 'narration' | 'vote_result',
): boolean {
  switch (kind) {
    case 'user_message':
      return row.authorKind === USER_AUTHOR_LITERAL && row.role === USER_AUTHOR_LITERAL
        && (row.visibility ?? 'public') === 'public'
        && !isChatPassMessage(row)
        && !isChatVoteResultMessage(row);
    case 'pass':
      return isChatPassMessage(row);
    case 'narration':
      return row.role === 'system' && row.authorKind === 'system' && row.authorId === 'system'
        && row.content === CHAT_NARRATION_CODE && row.meta?.chatNarration != null;
    case 'vote_result':
      return (row.authorKind === USER_AUTHOR_LITERAL && row.role === USER_AUTHOR_LITERAL && row.meta?.chatVoteResult != null)
        || (row.role === 'system' && row.authorKind === 'system' && row.authorId === 'system'
          && row.content === CHAT_VOTE_RESULT_CODE && row.meta?.chatVoteResult != null);
  }
}

export class RoundTriggerRegistry extends EventEmitter {
  private readonly games = new Map<string, GameRoundTrigger>();
  private readonly defaultTrigger: ChatRoundTrigger;

  constructor(private readonly deps: RoundTriggerDeps) {
    super();
    this.defaultTrigger = {
      owner: { kind: 'chat' },
      acceptUserMessage: (channelId, _holder, input) => {
        const room = this.deps.rooms.get(channelId);
        if (room && room.archivedAt !== null) {
          throw new Error(`Chat room archived: ${channelId}`);
        }
        this.deps.seats.assertUserCanSpeak(channelId);
        return this.deps.messages.append({
          channelId,
          meetingId: null,
          authorId: USER_AUTHOR_LITERAL,
          authorKind: 'user',
          role: 'user',
          content: input.content,
          meta: input.mentions && input.mentions.length > 0 ? { mentions: input.mentions } : null,
        });
      },
      startRound: (channelId, source) => this.runStartRound(channelId, source),
    };
  }

  registerGameTrigger(channelId: string, trigger: GameRoundTrigger): () => void {
    if (this.games.has(channelId)) {
      throw new RoundTriggerConflictError('game_in_progress', channelId);
    }
    if (this.deps.probe.isRoundActive(channelId) || this.deps.probe.hasUserWhisperReplyRunning(channelId)) {
      throw new RoundTriggerConflictError('round_running', channelId);
    }
    const autoState = this.deps.probe.autoRunState(channelId);
    if (autoState === 'running' || autoState === 'pausing') {
      throw new RoundTriggerConflictError('auto_run_running', channelId);
    }
    if (this.deps.probe.hasRunningVote(channelId)) {
      throw new RoundTriggerConflictError('vote_in_progress', channelId);
    }
    this.games.set(channelId, trigger);
    const gameOwner: RoomGameOwner = { game: trigger.owner.game, gameId: trigger.owner.gameId };
    this.emit(GAME_OWNER_CHANGED_EVENT, { channelId, gameOwner });

    let released = false;
    return () => {
      if (released) throw new Error('Game trigger already released');
      released = true;
      if (this.games.get(channelId) === trigger) {
        this.games.delete(channelId);
        this.emit(GAME_OWNER_CHANGED_EVENT, { channelId, gameOwner: null });
      }
    };
  }

  endGameForArchive(channelId: string): void {
    const game = this.games.get(channelId);
    if (!game) return;
    game.endForArchive();
    if (this.getRoundTrigger(channelId).owner.kind !== 'chat') {
      throw new GameNotReleasedError(channelId);
    }
  }

  getRoundTrigger(channelId: string): RoundTrigger {
    return this.games.get(channelId) ?? this.defaultTrigger;
  }

  assertNoGameOwner(channelId: string): void {
    if (this.games.has(channelId)) {
      throw new GameInProgressError(channelId);
    }
  }

  gameOwnerOf(channelId: string): RoomGameOwner | null {
    const game = this.games.get(channelId);
    if (!game) return null;
    return { game: game.owner.game, gameId: game.owner.gameId };
  }

  startRound(channelId: string, source: RoundSource): { sourceMessageId: string } {
    return this.defaultTrigger.startRound(channelId, source);
  }

  private runStartRound(channelId: string, source: RoundSource): { sourceMessageId: string } {
    this.assertNoGameOwner(channelId);
    const channel = this.deps.channels.get(channelId);
    const room = this.deps.rooms.get(channelId);
    if (!channel || !room) throw new RoomControlRejectedError('room_not_found', channelId);
    if (room.archivedAt !== null) throw new RoomControlRejectedError('room_archived', channelId);

    let sourceRow: ChannelMessage;
    if (source.kind === 'advance' || source.kind === 'auto') {
      sourceRow = this.deps.messages.append({
        channelId,
        meetingId: null,
        authorId: 'system',
        authorKind: 'system',
        role: 'system',
        content: CHAT_ROUND_ADVANCED_CODE,
        meta: { chatRoundAdvanced: {} },
      });
    } else {
      const existing = this.deps.messages.get(source.messageId);
      if (!existing || existing.channelId !== channelId) {
        throw new RoundSourceInvalidError(channelId, source.messageId, 'row not found in channel');
      }
      const isSource = isRoundSourceRow({
        role: existing.role,
        authorKind: existing.authorKind,
        authorId: existing.authorId,
        visibility: existing.visibility ?? 'public',
        content: existing.content,
        meta: existing.meta,
      });
      if (!isSource || !matchesExpectedKind(existing, source.kind)) {
        throw new RoundSourceInvalidError(channelId, source.messageId, `row does not match ${source.kind}`);
      }
      sourceRow = existing;
    }

    const claimed = this.deps.claims.claim(channelId, sourceRow.id);
    if (!claimed) {
      if (source.kind === 'advance' || source.kind === 'auto') {
        throw new RoundClaimLostError(channelId, sourceRow.id);
      }
      tryGetLogger()?.warn({
        component: 'round-trigger',
        action: 'claim-lost',
        result: 'failure',
        metadata: { channelId, messageId: sourceRow.id, kind: source.kind },
      });
      return { sourceMessageId: sourceRow.id };
    }

    void this.deps.enqueuer.enqueueRound(channel, sourceRow, source.kind).catch((error: unknown) => {
      tryGetLogger()?.error({
        component: 'round-trigger',
        action: 'enqueue-round-error',
        result: 'failure',
        metadata: {
          channelId,
          sourceMessageId: sourceRow.id,
          kind: source.kind,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    });

    return { sourceMessageId: sourceRow.id };
  }
}
