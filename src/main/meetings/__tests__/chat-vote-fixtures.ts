/**
 * Test-only vote room: real SQLite schema, room service and vote repository;
 * model calls are scripted per provider. Rooms `room` with AIs a, b, c.
 */
import Database from 'better-sqlite3';
import { vi } from 'vitest';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import { ChatVoteRepository } from '../chat-vote-repository';
import { ChatVoteService, type OpenVoteInput } from '../chat-vote-service';
import type { BaseProvider } from '../../providers/provider-interface';
import { asAbsolutePath } from '../../../shared/absolute-path';
import { ChatRoomService } from '../../channels/chat-room-service';
import { ChatRoomRepository } from '../../channels/chat-room-repository';
import { ChannelRepository } from '../../channels/channel-repository';
import type { Message } from '../../../shared/message-types';
import type { ChatVote } from '../../../shared/chat-vote-types';
import { MODEL_USER_DEFAULT_NAME } from '../../../shared/user-profile-types';

export type MockResponse = string | Error | Promise<string> | { partial: string; rest: Promise<string> };
export type HistoryRow = Pick<Message, 'role' | 'content' | 'authorKind' | 'authorId' | 'meta'>;
export const ROOM_HISTORY: HistoryRow[] = [
  { role: 'user', content: 'room history', authorKind: 'user', authorId: 'user', meta: null },
];

export interface VoteRoomFixture {
  db: Database.Database;
  repo: ChatVoteRepository;
  service: ChatVoteService;
  calls: Array<{ id: string; persona: string; messages: Array<{ role: string; content: string }> }>;
  viewers: unknown[];
  roomService: ChatRoomService;
  /** Providers the lookup still finds; delete one to make it unavailable. */
  available: Set<string>;
  open(input?: Partial<OpenVoteInput>): ChatVote;
  count(table: string): number;
  /** The user's model name the service reads at vote start; set `current` to change it. */
  /** `read` replaces the plain name, e.g. to throw like a broken stored nickname. */
  userName: { current: string; read?: () => string };
}

export function setupVoteRoom(responses: Record<string, MockResponse> = {}, timeoutMs = 60_000,
  history: HistoryRow[] = ROOM_HISTORY): VoteRoomFixture {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON'); runMigrations(db, migrations);
  for (const id of ['a', 'b', 'c']) insertProvider(db, id);
  insertChannel(db, 'room', null, 'user');
  db.prepare("INSERT INTO chat_rooms(channel_id, created_at) VALUES ('room', 1)").run();
  for (const [i, id] of ['a', 'b', 'c'].entries()) {
    db.prepare(`INSERT INTO chat_room_members(channel_id,provider_id,sort_order,display_name,persona_source,role,personality,expertise,legacy_persona,effective_persona)
      VALUES ('room', ?, ?, ?, 'default','','','','',?)`).run(id, i, id.toUpperCase(), `persona-${id}`);
  }
  const calls: Array<{ id: string; persona: string; messages: Array<{ role: string; content: string }> }> = [];
  const viewers: unknown[] = [];
  const available = new Set(['a', 'b', 'c']);
  const userName: { current: string; read?: () => string } = { current: MODEL_USER_DEFAULT_NAME };
  const providerLookup = { get: (id: string) => available.has(id) ? ({
    id, displayName: id.toUpperCase(), config: { type: 'local' },
  } as unknown as BaseProvider) : undefined };
  const channels = new ChannelRepository(db);
  const roomService = new ChatRoomService(new ChatRoomRepository(db, channels), channels,
    providerLookup as never, { getProfile: () => ({}) } as never);
  const createIsolatedProvider = (provider: BaseProvider) => ({
    async *streamCompletion(messages: Array<{ role: string; content: string }>, persona: string) {
      calls.push({ id: provider.id, persona, messages });
      const response = responses[provider.id];
      if (response instanceof Error) throw response;
      if (response && typeof response === 'object' && 'partial' in response) {
        yield response.partial;
        yield await response.rest;
        return;
      }
      yield await (response ?? '{"opinion":"ok","vote":"agree"}');
    },
    cooldown: vi.fn(async () => undefined),
  });
  const repo = new ChatVoteRepository(db);
  const service = new ChatVoteService(
    repo, roomService,
    { listByChannel: (_channelId, _options, viewer) => {
      viewers.push(viewer);
      return history;
    } },
    () => (userName.read ? userName.read() : userName.current),
    providerLookup, createIsolatedProvider as never, () => 'C:/test-consensus',
    asAbsolutePath('C:/test-app-data/chat-cli-instructions', 'vote test'),
    timeoutMs,
    undefined,
    { assertNoGameOwner: () => undefined, assertUserCanSpeak: () => undefined, assertUserCanVote: () => undefined },
  );
  roomService.on('closed', ({ channelId }: { channelId: string }) => service.interruptChannel(channelId));
  const open = (input: Partial<OpenVoteInput> = {}): ChatVote => service.openVote({
    channelId: 'room', question: 'Proposal', participate: false, proposalId: null, ...input,
  });
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { db, repo, service, calls, viewers, roomService, available, open, count, userName };
}

/** A stalled model response; the vote waits on it until the test ends the run. */
export const stalled = (): Promise<string> => new Promise<string>(() => undefined);

export function held(): { promise: Promise<string>; resolve: (value: string) => void } {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => { resolve = done; });
  return { promise, resolve };
}

export async function settle(): Promise<void> { await new Promise((resolve) => setTimeout(resolve, 0)); }
