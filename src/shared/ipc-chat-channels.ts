/**
 * IPC channels of chat conversations: channels, rooms, messages, rounds,
 * whispers and votes (split out of `ipc-types.ts`, whose `IpcChannelMap`
 * joins this map with the setup channels).
 */
import type { AutoRunState } from './auto-run-types';
import type { ChannelSummary } from './channel-summary-types';
import type {
  ChatRoom, ChatRoomMember, CreateChatRoomParticipant, CreateChatRoomRequest, EnsureDefaultRoomResponse,
} from './chat-room-types';
import type { ProgressionMode, RoomOptions, WhisperVisibility } from './room-options-types';
import type { RoomSeat } from './room-seat-types';
import type { AppLocale } from './locale-types';
import type { Message } from './message-types';
import type { ChatVote, ChatVoteProposal, ChatVoteValue } from './chat-vote-types';
import type { MemberView } from './member-profile-types';
import type { MessageSearchResponse } from './message-search-types';

export interface MessageAppendInput {
  channelId: string;
  content: string;
  mentions?: string[];
}

export interface MessageSearchInput {
  query: string;
  /**
   * `channel`: one conversation (the in-room search). `chats`: every
   * conversation the user sees — rooms, archived ones too — for
   * the chat list's search field (spec 2026-10-01-messenger-redesign.md R2-2).
   */
  scope: { kind: 'channel'; channelId: string } | { kind: 'chats' };
  limit?: number;
}

export type ChatIpcChannelMap = {
  'channel:list-members': {
    request: { channelId: string };
    response: { members: MemberView[] };
  };
  /**
   * Chat list rows (spec 2026-10-01-messenger-redesign.md R4): every
   * conversation the user sees with its last message (observer view,
   * whispers as names only, codes as codes), last activity and unread count.
   */
  'channel:list-summaries': {
    request: undefined;
    response: { summaries: ChannelSummary[] };
  };
  /** Moves a chat channel's read marker up to `messageId` (never back). */
  'channel:mark-read': {
    request: { channelId: string; messageId: string };
    response: { success: true };
  };
  'room:create': {
    request: CreateChatRoomRequest;
    response: { room: ChatRoom };
  };
  'room:list': {
    request: undefined;
    response: { rooms: ChatRoom[] };
  };
  'room:update-options': {
    request: {
      channelId: string;
      whisperVisibility?: WhisperVisibility;
      progressionMode?: ProgressionMode;
      autoRoundLimit?: number;
    };
    response: { options: RoomOptions };
  };
  'room:set-user-seat': {
    request: { channelId: string; seat: RoomSeat };
    response: { seat: RoomSeat; changed: boolean };
  };
  'room:post-narration': {
    request: { channelId: string; text: string };
    response: { messageId: string };
  };
  'room:auto-run-start': {
    request: { channelId: string };
    response: { state: AutoRunState };
  };
  'room:auto-run-pause': {
    request: { channelId: string };
    response: { state: AutoRunState };
  };
  'room:get-auto-run': {
    request: { channelId: string };
    response: { state: AutoRunState; hasModelContext: boolean };
  };
  'room:archive': {
    request: { channelId: string };
    response: { room: ChatRoom };
  };
  'room:delete': {
    request: { channelId: string };
    response: { success: true };
  };
  'room:get-members': {
    request: { channelId: string };
    response: { members: ChatRoomMember[] };
  };
  /**
   * Invites registered AIs into an open room (spec 2026-10-20 7-7). Returns
   * every member after the invite, by sort order. A refusal throws
   * `room_invite_rejected:<code>` (`chat-room-invite-types.ts`).
   */
  'room:invite': {
    request: { channelId: string; participants: CreateChatRoomParticipant[] };
    response: { members: ChatRoomMember[] };
  };
  /**
   * Makes the default chat room if it is due (spec 2026-10-20 4-2, 4-5),
   * named in the renderer's current screen language. Safe to call every time
   * the chat view opens; once made it answers `already_provisioned`.
   */
  'room:ensure-default': {
    request: { language: AppLocale };
    response: EnsureDefaultRoomResponse;
  };
  'message:append': {
    request: MessageAppendInput;
    response: { message: Message };
  };
  'message:list-by-channel': {
    request: { channelId: string; limit?: number; beforeCreatedAt?: number; beforeMessageId?: string };
    response: { messages: Message[] };
  };
  'message:search': {
    request: MessageSearchInput;
    response: MessageSearchResponse;
  };
  /**
   * Pass button (spec 2026-10-01 F1): stores a code-only pass row that starts
   * one round without user text. Chat rooms only; an archived room or a channel with a running or waiting round is refused
   * with a named code (`chat-pass-types.ts`).
   */
  'chat:pass-turn': {
    request: { channelId: string };
    response: { message: Message };
  };
  /**
   * User whisper (spec 2026-10-18): the user whispers to one AI participant of
   * an open chat room and that AI's reply call starts. Refusals carry a named
   * code (`chat-user-whisper-types.ts`).
   */
  'chat:send-whisper': {
    request: { channelId: string; recipientProviderId: string; content: string };
    response: { message: Message };
  };
  /**
   * Spectator manual round advance (spec 2026-12-10 §1-3, §6-1).
   * Stores a hidden `round_advanced` system row and starts one round.
   */
  'chat:advance-round': {
    request: { channelId: string };
    response: { sourceMessageId: string };
  };
  /**
   * Channels with a round running or waiting right now (QA M1): the state
   * `stream:chat-round` last reported. A reloaded renderer starts from it.
   */
  'chat:list-active-rounds': {
    request: undefined;
    response: { channelIds: string[] };
  };
  /**
   * Room votes (spec 2026-10-21 unified-vote §9). A vote is named by its
   * `questionId`, which survives a restart. Reads work in an archived room;
   * writes need an open one. Refusals carry `vote_open_rejected:<code>` /
   * `vote_ballot_rejected:<code>` (`chat-vote-types.ts`).
   */
  'vote:list': {
    request: { channelId: string };
    /** Newest first. */
    response: { result: ChatVote[] };
  };
  'vote:get': {
    request: { questionId: string };
    response: { result: ChatVote | null };
  };
  'vote:open': {
    request: { channelId: string; question: string; participate: boolean; proposalId: string | null };
    response: { result: ChatVote };
  };
  'vote:restart': {
    request: { questionId: string };
    response: { result: ChatVote };
  };
  'vote:submitBallot': {
    request: { questionId: string; vote: ChatVoteValue; reason: string | null };
    response: { result: ChatVote };
  };
  'vote:skipBallot': {
    request: { questionId: string };
    response: { result: ChatVote };
  };
  'vote:sendResult': {
    request: { questionId: string };
    response: { result: ChatVote };
  };
  'vote:listProposals': {
    request: { channelId: string };
    /** Open proposals, newest first. */
    response: { result: ChatVoteProposal[] };
  };
  'vote:dismissProposal': {
    request: { proposalId: string };
    response: { result: { proposalId: string } };
  };
};
