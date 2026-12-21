/**
 * Test-only chat runtime: real SQLite schema, message/room/channel services,
 * CLI session coordinator and responder. Only the model calls are scripted.
 */
import Database from 'better-sqlite3';
import { vi } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import type { ChatRoomMember } from '../../../shared/chat-room-types';
import type { Message } from '../../../shared/message-types';
import type { StreamChatActivityPayload, StreamChatRoundPayload } from '../../../shared/stream-events';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import type { MemberProfile } from '../../../shared/member-profile-types';
import type { BaseProvider } from '../../providers/provider-interface';
import { asAbsolutePath } from '../../../shared/absolute-path';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertProvider } from '../../database/__tests__/_helpers';
import { ChannelRepository } from '../channel-repository';
import { ChannelService } from '../channel-service';
import { ChatRoomInviteService } from '../chat-room-invite-service';
import { ChatRoomRepository } from '../chat-room-repository';
import { ChatRoomService } from '../chat-room-service';
import { RoomSeatRepository } from '../room-seat-repository';
import { RoomSeatService } from '../room-seat-service';
import { ChatSessionCoordinator } from '../chat-session-coordinator';
import { ChatSessionRepository } from '../chat-session-repository';
import { ChatUserWhisperReplyRepository } from '../chat-user-whisper-reply-repository';
import { ChatWhisperRoundRepository } from '../chat-whisper-round-repository';
import { ChatPassService } from '../chat-pass-service';
import { CHAT_ACTIVITY_EVENT, CHAT_ROUND_EVENT, RoomAutoResponder, type RoundSourceKind } from '../room-auto-responder';
import { MessageRepository } from '../message-repository';
import { MessageService } from '../message-service';
import { reportInterruptedUserWhisperReplies } from '../user-whisper-recovery';
import { UserWhisperService } from '../user-whisper-service';
import type { SettingsConfig } from '../../../shared/config-types';
import { readModelUserName } from '../../user-profile/model-user-name';

export interface ModelCall {
  providerId: string;
  kind: 'cli' | 'api';
  /** CLI only: `${channelId}:${providerId}`. */
  scopeKey: string | null;
  /** CLI only: the native session the call resumes. */
  resumed: string | null;
  /** CLI only: the current state hint handed to the CLI adapter. */
  hint: string | null;
  messages: Array<{ role: string; content: string }>;
  persona: string;
  /** The completion options the provider received (`null` when an API call got none). */
  options: Record<string, unknown> | null;
  signal: AbortSignal | undefined;
}

export type ModelStep = (call: ModelCall) => AsyncGenerator<string>;

export const reply = (text: string): ModelStep => async function* () { yield text; };

/** The hint a model received: CLI adapters get it directly, API calls as the last system message. */
export const hintOf = (call: ModelCall | undefined): string | null => call?.kind === 'cli'
  ? call.hint : call?.messages.filter((m) => m.role === 'system').at(-1)?.content ?? null;

const HINT_PARTICIPANTS_MARKER = 'at most once each: ';
/** The `{id, name}` list a room-turn hint offers, read the way a model reads it. */
export function hintParticipants(call: ModelCall): Array<{ id: string; name: string }> {
  const hint = hintOf(call);
  const start = hint?.indexOf(HINT_PARTICIPANTS_MARKER) ?? -1;
  if (!hint || start < 0) throw new Error(`No room-turn participant list in ${call.providerId}'s hint`);
  const list = hint.slice(start + HINT_PARTICIPANTS_MARKER.length);
  return JSON.parse(list.slice(0, list.indexOf(']. ') + 1)) as Array<{ id: string; name: string }>;
}

/**
 * Regular room turn output (2026-09-28 contract). Recipients are given by
 * provider id; like a model, the step addresses each by the alias its hint
 * lists for that participant's name (this harness names providers
 * `id.toUpperCase()`). A recipient the hint does not list fails the step.
 */
export const roomTurn = (publicText: string | null,
  whispers: Array<[recipientProviderId: string, content: string]> = []): ModelStep =>
  async function* (call) {
    const listed = whispers.length > 0 ? hintParticipants(call) : [];
    yield JSON.stringify({ public: publicText, whispers: whispers.map(([providerId, content]) => {
      const alias = listed.find((item) => item.name === providerId.toUpperCase())?.id;
      if (alias === undefined) throw new Error(`Hint for ${call.providerId} does not list ${providerId}`);
      return { recipientId: alias, content };
    }) });
  };
/** A room turn that whispers to the user by the alias its hint lists under the name "User". */
export const whisperToUser = (...contents: string[]): ModelStep => async function* (call) {
  const alias = hintParticipants(call).find((item) => item.name === 'User')?.id;
  if (alias === undefined) throw new Error(`Hint for ${call.providerId} does not list the user`);
  yield JSON.stringify({ public: null, whispers: contents.map((content) => ({ recipientId: alias, content })) });
};
/** Every string a model could read from one call. */
export function modelFacingText(call: ModelCall): string {
  return [
    ...call.messages.map((m) => m.content), call.persona, hintOf(call) ?? '',
    JSON.stringify(call.options?.structuredOutput ?? null),
  ].join('\n');
}
export const publicReply = (content: string): ModelStep => roomTurn(content);
export const whisperTo = (recipientId: string, content: string): ModelStep =>
  roomTurn(null, [[recipientId, content]]);
export const silentTurn = (): ModelStep => roomTurn(null);
/** Private reply turn output; null means the recipient chose not to reply. */
export const privateReply = (text: string | null): ModelStep => reply(JSON.stringify({ reply: text }));
export const emptyReply = (): ModelStep => async function* () { yield* []; };
export const whitespaceReply = (): ModelStep => async function* () { yield '   \n\t  '; };
export const hang = (): ModelStep => async function* () {
  await new Promise<never>(() => undefined);
  yield 'unreachable';
};
export const after = (ms: number, step: ModelStep): ModelStep => async function* (call) {
  await new Promise((resolve) => setTimeout(resolve, ms));
  yield* step(call);
};

export interface ChatRuntime {
  db: Database.Database;
  channels: ChannelService;
  rooms: ChatRoomService;
  seats: RoomSeatService;
  messages: MessageService;
  /** The send service the app's `chat:send-whisper` uses (spec 2026-10-18 8-2). */
  whispers: UserWhisperService;
  coordinator: ChatSessionCoordinator;
  responder: RoomAutoResponder;
  providers: Map<string, BaseProvider>;
  calls: ModelCall[];
  /** Provider ids whose scoped CLI clone was cooled down, in order. */
  cooldowns: string[];
  /**
   * Sets the settings value `userNickname` the app reads on every call
   * (spec 2026-10-22 user-nickname 4-2). `null` (the start) = not chosen;
   * any other value, broken ones included, goes through the real reader.
   */
  setUserNickname(value: unknown): void;
  /** The real `readModelUserName` over that setting, as the app wires it into services. */
  readUserName(): string;
  observer(channelId: string): Message[];
  script(providerId: string, ...steps: ModelStep[]): void;
  createRoom(name: string, providerIds: string[]): Channel;
  /** Invites AIs with their default persona through the real invite service (spec 2026-10-20 7-8). */
  invite(channel: Channel, providerIds: string[]): ChatRoomMember[];
  /** Appends a real user row, then runs the responder for it. */
  sendUser(channel: Channel, content: string): Promise<void>;
  /** Claims `source` and enqueues a round (mirrors chat-event-bridges / RoundTrigger). */
  startRound(channel: Channel, source: Message, kind: RoundSourceKind): Promise<void>;
  /**
   * Stores a user whisper to one AI through `MessageService.appendUserWhisper`
   * only; the responder is not run, so no reply call happens.
   */
  sendUserWhisperRow(channel: Channel, recipientId: string, content: string): Message;
  /**
   * Sends a user whisper the way the app does (spec 2026-10-18 8-2), through
   * `whispers.send`. Resolves with the stored whisper once the reply call
   * that send started ended.
   */
  sendWhisper(channel: Channel, recipientId: string, content: string): Promise<Message>;
  /** Reply-call status rows of user whispers (`chat_user_whisper_replies`). */
  userReplies: ChatUserWhisperReplyRepository;
  /** Every activity event the responder emitted (spec 2026-10-01 F5), in order. */
  activity: StreamChatActivityPayload[];
  /**
   * Activity and round events of one channel in emission order, as
   * `round:true|false` and `<providerId>:<phase>` (QA M1).
   */
  timeline(channelId: string): string[];
  /**
   * Presses the pass button (spec 2026-10-01 F1): stores the pass row through
   * the real pass service, then runs the responder for it the way the app's
   * message listener does. A rejection throws before anything is stored.
   */
  passTurn(channel: Channel): Promise<void>;
  /** Chat error codes of the system notices the observer sees, oldest first. */
  notices(channelId: string): unknown[];
  /** Observer-visible silence notices as `code:providerId`, oldest first. */
  silences(channelId: string): string[];
  publicReplies(channelId: string, providerId: string): string[];
  callsFor(providerId: string): ModelCall[];
  /**
   * Simulates an app crash and relaunch on the same database: the old
   * responder is abandoned mid-call, a fresh one takes over, and running
   * rounds and user whisper replies are interrupted (the replies reported)
   * exactly as bootstrap/chat-event-bridges.ts does.
   */
  restart(): void;
  roundStatus(userMessageId: string): string | null;
  close(): void;
}

/**
 * `names` overrides a provider's display name (default: its id in upper case).
 * `roomTurn` / `whisperTo` resolve recipients by the default name, so a test
 * that renames providers writes whisper outputs with `participantAlias`.
 */
/**
 * Inserts a legacy global general-channel row (kind 'system_general'). The
 * app no longer creates one (spec 2026-10-20 6-1), but the DB CHECK still
 * allows it, so tests use this to prove every chat boundary refuses it.
 */
export function insertLegacyGeneralRow(db: Database.Database, id: string): Channel {
  db.prepare(
    `INSERT INTO channels
       (id, project_id, name, kind, read_only, created_at, role, purpose, handoff_mode)
     VALUES (?, NULL, '#일반', 'system_general', 0, ?, NULL, NULL, 'check')`,
  ).run(id, Date.now());
  const channel = new ChannelRepository(db).get(id);
  if (!channel) throw new Error(`Legacy general row missing after insert: ${id}`);
  return channel;
}

export function createChatRuntime(input: { cli?: string[]; api?: string[]; names?: Record<string, string> }): ChatRuntime {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrations);
  const scripts = new Map<string, ModelStep[]>();
  const calls: ModelCall[] = [];
  const cooldowns: string[] = [];
  const providers = new Map<string, BaseProvider>();
  const nextStep = (call: ModelCall): AsyncGenerator<string> => {
    calls.push(call);
    const step = scripts.get(call.providerId)?.shift();
    if (!step) throw new Error(`No scripted model step for ${call.providerId}`);
    return step(call);
  };
  for (const id of input.cli ?? []) {
    insertProvider(db, id);
    providers.set(id, {
      id, type: 'cli', displayName: input.names?.[id] ?? id.toUpperCase(), persona: '',
      config: { type: 'cli', command: 'codex', model: 'model-a' },
      setPermissionRequestCallback: vi.fn(), resetConversationContext: vi.fn(),
      streamCompletion: () => { throw new Error(`Unscoped CLI call for ${id}`); },
    } as unknown as BaseProvider);
  }
  for (const id of input.api ?? []) {
    insertProvider(db, id);
    providers.set(id, {
      id, type: 'api', displayName: input.names?.[id] ?? id.toUpperCase(), persona: '',
      config: { type: 'api' }, resetConversationContext: vi.fn(),
      streamCompletion: (messages: Array<{ role: string; content: string }>, persona: string,
        options: Record<string, unknown> | undefined, signal?: AbortSignal) => nextStep({
        providerId: id, kind: 'api', scopeKey: null, resumed: null, hint: null,
        messages: messages.map((m) => ({ role: m.role, content: m.content })), persona,
        options: options ?? null, signal,
      }),
    } as unknown as BaseProvider);
  }
  const activity: StreamChatActivityPayload[] = [];
  const events: Array<{ channelId: string; step: string }> = [];
  const providerLookup = { get: (id: string) => providers.get(id) };
  // The settings copy the app reads through `readModelUserName`; tests set it with `setUserNickname`.
  const settings: { userNickname: unknown } = { userNickname: null };
  const readUserName = (): string =>
    readModelUserName({ getSettings: () => settings as unknown as SettingsConfig });
  const profiles = { getProfile: (providerId: string) => ({
    providerId, characterSheet: '', avatarKind: 'default',
    avatarData: null, statusOverride: null, updatedAt: 0,
  } as MemberProfile) };
  const channelRepository = new ChannelRepository(db);
  const channels = new ChannelService(channelRepository);
  const roomRepository = new ChatRoomRepository(db, channelRepository);
  const roomSeats = new RoomSeatService({ repo: new RoomSeatRepository(db), now: () => 1 });
  const rooms = new ChatRoomService(roomRepository, channelRepository, providerLookup, profiles, roomSeats);
  const messages = new MessageService(new MessageRepository(db), {
    assertAppendAllowed: (channelId) => rooms.assertAppendAllowed(channelId),
  });
  const roomGuards = {
    assertNoGameOwner: () => undefined,
    assertUserCanSpeak: (channelId: string) => roomSeats.assertUserCanSpeak(channelId),
    assertUserCanVote: (channelId: string) => roomSeats.assertUserCanVote(channelId),
  };
  const invites = new ChatRoomInviteService(
    roomRepository, providerLookup, profiles, messages, readUserName, roomGuards,
  );
  const userReplies = new ChatUserWhisperReplyRepository(db);
  const buildResponder = (): {
    coordinator: ChatSessionCoordinator;
    responder: RoomAutoResponder;
    roundRepository: ChatWhisperRoundRepository;
  } => {
    const coordinator = new ChatSessionCoordinator(new ChatSessionRepository(db),
      asAbsolutePath('C:/chat-cli-instructions', 'chat-runtime-harness'), (source) => {
      let sessionId: string | null = null;
      return {
        streamCompletion: (messages: Array<{ role: string; content: string }>, persona: string,
          options: { chatSession: { scopeKey: string; resumeSessionId: string | null; currentStateHint: string } },
          signal?: AbortSignal) => {
          sessionId = options.chatSession.resumeSessionId ?? `session:${options.chatSession.scopeKey}`;
          return nextStep({
            providerId: source.id, kind: 'cli', scopeKey: options.chatSession.scopeKey,
            resumed: options.chatSession.resumeSessionId, hint: options.chatSession.currentStateHint,
            messages: messages.map((m) => ({ role: m.role, content: m.content })), persona,
            options: options as unknown as Record<string, unknown>, signal,
          });
        },
        getChatSessionId: () => sessionId,
        resetConversationContext: () => { sessionId = null; },
        cooldown: async () => { cooldowns.push(source.id); },
      } as never;
    });
    const roundRepository = new ChatWhisperRoundRepository(db);
    roundRepository.interruptRunning();
    const responder = new RoomAutoResponder({
      channelService: channels, messageService: messages, providerLookup,
      consensusPath: () => 'C:/chat-consensus',
      roomService: rooms, roundRepository, cliSessionCoordinator: coordinator, userWhisperReplies: userReplies,
      readUserName,
      readUserSeat: (channelId) => roomSeats.getEffectiveSeat(channelId, USER_SEAT_HOLDER),
    });
    responder.on(CHAT_ACTIVITY_EVENT, (event: StreamChatActivityPayload) => {
      activity.push(event);
      events.push({ channelId: event.channelId, step: `${event.providerId}:${event.phase}` });
    });
    responder.on(CHAT_ROUND_EVENT, (event: StreamChatRoundPayload) => {
      events.push({ channelId: event.channelId, step: `round:${String(event.active)}` });
    });
    return { coordinator, responder, roundRepository };
  };
  let current = buildResponder();
  // The reply call each send started, by whisper id, so `sendWhisper` waits for its own call only.
  const replyCalls = new Map<string, Promise<void>>();
  const whispers = new UserWhisperService({
    channels, rooms, providerLookup, messages, replies: userReplies,
    guards: roomGuards,
    responder: { replyToUserWhisper: (whisper, channel) => {
      const call = current.responder.replyToUserWhisper(whisper, channel);
      replyCalls.set(whisper.id, call);
      return call;
    } },
  });
  // Same close wiring as bootstrap/chat-event-bridges.ts.
  rooms.on('closed', ({ channelId }: { channelId: string }) => current.responder.closeRoom(channelId));
  const observer = (channelId: string): Message[] =>
    messages.listByChannel(channelId, { limit: 200 }, { kind: 'observer' }).reverse();

  const passes = new ChatPassService({
    channels, rooms, messages,
    rounds: { hasActiveRound: (channelId) => current.responder.hasActiveRound(channelId) },
    guards: roomGuards,
  });

  return {
    db, channels, rooms, seats: roomSeats, messages, whispers, providers, calls, cooldowns, observer, activity, userReplies,
    setUserNickname(value: unknown): void { settings.userNickname = value; },
    readUserName,
    timeline: (channelId: string) => events.filter((event) => event.channelId === channelId).map((event) => event.step),
    startRound(channel: Channel, source: Message, kind: RoundSourceKind): Promise<void> {
      if (!current.roundRepository.claim(channel.id, source.id)) return Promise.resolve();
      return current.responder.enqueueRound(channel, source, kind);
    },
    passTurn(channel: Channel): Promise<void> {
      const message = passes.pass(channel.id);
      if (!current.roundRepository.claim(channel.id, message.id)) return Promise.resolve();
      return current.responder.enqueueRound(channel, message, 'pass');
    },
    get coordinator() { return current.coordinator; },
    get responder() { return current.responder; },
    restart(): void {
      current = buildResponder();
      reportInterruptedUserWhisperReplies({ replies: userReplies, messages });
    },
    roundStatus(userMessageId: string): string | null {
      const row = db.prepare('SELECT status FROM chat_whisper_rounds WHERE user_message_id = ?')
        .get(userMessageId) as { status: string } | undefined;
      return row?.status ?? null;
    },
    script(providerId: string, ...steps: ModelStep[]): void {
      scripts.set(providerId, [...(scripts.get(providerId) ?? []), ...steps]);
    },
    createRoom(name: string, providerIds: string[]): Channel {
      return rooms.create({
        name,
        participants: providerIds.map((providerId) => ({ providerId, personaSource: 'default' as const })),
        userSeat: 'player',
        progressionMode: 'manual',
        autoRoundLimit: null,
      });
    },
    invite(channel: Channel, providerIds: string[]): ChatRoomMember[] {
      return invites.invite(channel.id, providerIds.map((providerId) => ({
        providerId, personaSource: 'default' as const })));
    },
    sendUser(channel: Channel, content: string): Promise<void> {
      const message = messages.append({ channelId: channel.id, meetingId: null,
        authorId: 'user', authorKind: 'user', role: 'user', content });
      if (!current.roundRepository.claim(channel.id, message.id)) return Promise.resolve();
      return current.responder.enqueueRound(channel, message, 'user_message');
    },
    sendUserWhisperRow(channel: Channel, recipientId: string, content: string): Message {
      const recipient = providers.get(recipientId);
      if (!recipient) throw new Error(`Unknown whisper recipient ${recipientId}`);
      return messages.appendUserWhisper({ channelId: channel.id, recipientId,
        recipientName: recipient.displayName, content });
    },
    async sendWhisper(channel: Channel, recipientId: string, content: string): Promise<Message> {
      const message = whispers.send({ channelId: channel.id, recipientProviderId: recipientId, content });
      const call = replyCalls.get(message.id);
      if (!call) throw new Error(`The send of whisper ${message.id} started no reply call`);
      try { await call; } finally { replyCalls.delete(message.id); }
      return message;
    },
    notices(channelId: string): unknown[] {
      return observer(channelId).filter((m) => m.role === 'system' && m.meta?.chatError !== undefined)
        .map((m) => m.meta?.chatError);
    },
    silences(channelId: string): string[] {
      return observer(channelId).filter((m) => m.role === 'system' && m.meta?.chatSilence !== undefined)
        .map((m) => `${m.meta?.chatSilence?.code}:${m.authorId}`);
    },
    publicReplies(channelId: string, providerId: string): string[] {
      return observer(channelId).filter((m) => m.authorId === providerId &&
        m.role === 'assistant' && m.visibility === 'public').map((m) => m.content);
    },
    callsFor(providerId: string): ModelCall[] { return calls.filter((call) => call.providerId === providerId); },
    close(): void { db.close(); },
  };
}
