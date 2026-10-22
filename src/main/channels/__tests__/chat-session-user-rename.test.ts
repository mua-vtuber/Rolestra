/**
 * CLI sessions keep going when the user's name changes, and each session
 * hears about it exactly once (spec 2026-10-22 user-nickname 6-2, 10-1
 * #10-#13). The coordinator gets the name per turn (`ChatSessionTurn.userName`);
 * the name is never part of the session fingerprint.
 */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message as ChannelMessage } from '../../../shared/message-types';
import { asAbsolutePath } from '../../../shared/absolute-path';
import type { BaseProvider } from '../../providers/provider-interface';
import { ChatCliSessionMissingError } from '../../providers/cli/cli-provider';
import { ChatSessionRepository } from '../chat-session-repository';
import { ChatSessionCoordinator } from '../chat-session-coordinator';
import { roomOutputPersona } from '../chat-whisper-output';
import { withChatRuntimeRules } from '../../members/persona-builder';

const INSTRUCTIONS_DIR = asAbsolutePath('C:/app-data/chat-cli-instructions', 'rename test');
const NOTICE = 'previously shown as';
const PERSONA = withChatRuntimeRules(roomOutputPersona('Frozen Alice'));

let db: Database.Database;
let repo: ChatSessionRepository;
let sid: string | null;
let calls: Array<{ messages: string[]; resumed: string | null }>;
let clone: {
  streamCompletion: ReturnType<typeof vi.fn>;
  getChatSessionId: () => string | null;
  resetConversationContext: ReturnType<typeof vi.fn>;
  cooldown: ReturnType<typeof vi.fn>;
};
let coordinator: ChatSessionCoordinator;
let provider: BaseProvider;
let seq = 0;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE messages (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL,
    meeting_id TEXT, author_id TEXT NOT NULL, author_kind TEXT NOT NULL,
    role TEXT NOT NULL, content TEXT NOT NULL, meta_json TEXT, created_at INTEGER NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'public', whisper_recipient_id TEXT,
    whisper_recipient_kind TEXT, whisper_sender_name TEXT, whisper_recipient_name TEXT,
    whisper_source_message_id TEXT, whisper_reply_to_message_id TEXT);
    CREATE TABLE cli_chat_sessions (channel_id TEXT NOT NULL, provider_id TEXT NOT NULL,
    session_id TEXT NOT NULL, context_fingerprint TEXT NOT NULL,
    last_message_id TEXT, user_name_delivered TEXT NOT NULL DEFAULT 'User',
    updated_at INTEGER NOT NULL, PRIMARY KEY(channel_id,provider_id));
    CREATE TABLE chat_room_members (channel_id TEXT NOT NULL, provider_id TEXT NOT NULL,
    joined_after_message_rowid INTEGER, PRIMARY KEY(channel_id,provider_id));`);
  repo = new ChatSessionRepository(db);
  sid = null;
  seq = 0;
  calls = [];
  provider = {
    id: 'alice', type: 'cli', displayName: 'Alice', persona: '',
    config: { type: 'cli', command: 'codex', model: 'model-a' },
  } as unknown as BaseProvider;
  clone = {
    streamCompletion: vi.fn(async function* (messages: Array<{ content: string }>, _persona: string,
      options: { chatSession: { resumeSessionId: string | null } }) {
      calls.push({ messages: messages.map((m) => m.content), resumed: options.chatSession.resumeSessionId });
      sid = 'session-a';
      yield 'reply';
    }),
    getChatSessionId: () => sid,
    resetConversationContext: vi.fn(() => { sid = null; }),
    cooldown: vi.fn(async () => undefined),
  };
  coordinator = new ChatSessionCoordinator(repo, INSTRUCTIONS_DIR, () => clone as never);
});
afterEach(() => db.close());

function userSays(content: string): void {
  seq += 1;
  db.prepare(`INSERT INTO messages (id, channel_id, meeting_id, author_id, author_kind, role, content, meta_json,
    created_at) VALUES (?, 'room', NULL, 'user', 'user', 'user', ?, NULL, 1)`).run(`m-${seq}`, content);
}

function turn(userName: string, requiresNewInput = false) {
  return {
    channelId: 'room', provider, persona: PERSONA, options: {},
    currentStateHint: 'Continue.', requiresNewInput, userName, speakerName: (id: string) => id,
    assertActive: () => undefined, onStart: vi.fn(),
    appendReply: (content: string) => {
      seq += 1;
      db.prepare(`INSERT INTO messages (id, channel_id, meeting_id, author_id, author_kind, role, content,
        meta_json, created_at) VALUES (?, 'room', NULL, 'alice', 'member', 'assistant', ?, NULL, 1)`)
        .run(`r-${seq}`, content);
      return {} as ChannelMessage;
    },
  };
}

/** Runs one turn after a new user line, and returns that call's input. */
async function turnAs(userName: string, line = `line ${seq + 1}`): Promise<{ messages: string[]; resumed: string | null }> {
  userSays(line);
  await coordinator.respond(turn(userName));
  const call = calls.at(-1);
  if (!call) throw new Error('No CLI call');
  return call;
}

const notices = (call: { messages: string[] }) => call.messages.filter((m) => m.includes(NOTICE));
const fingerprint = () => repo.load('room', 'alice')?.contextFingerprint;

describe('CLI session rename notice (spec 2026-10-22 6-2)', () => {
  it('keeps the session and its fingerprint when only the user name changes (#10)', async () => {
    await turnAs('Mina');
    const before = fingerprint();
    const second = await turnAs('Rin');
    expect(second.resumed).toBe('session-a');
    expect(fingerprint()).toBe(before);
    expect(PERSONA).not.toContain('Mina');
    expect(PERSONA).not.toContain('Rin');
  });

  it('sends one notice first in the resumed input, then none once delivered (#11 a, b)', async () => {
    await turnAs('Mina');
    expect(repo.load('room', 'alice')?.userNameDelivered).toBe('Mina');
    const renamed = await turnAs('Rin', 'hello');
    expect(renamed.messages[0]).toBe('[Notice]\nThe human user previously shown as "Mina" is now shown as "Rin". ' +
      'Messages labelled "Mina" before this notice came from the same person.');
    expect(renamed.messages[1]).toBe('[Speaker: "Rin"]\nhello');
    expect(notices(renamed)).toHaveLength(1);
    expect(repo.load('room', 'alice')?.userNameDelivered).toBe('Rin');
    expect(notices(await turnAs('Rin'))).toEqual([]);
  });

  it('sends nothing while the name stays the same, the default name included (#11 c)', async () => {
    await turnAs('User');
    expect(notices(await turnAs('User'))).toEqual([]);
    expect(notices(await turnAs('User'))).toEqual([]);
  });

  it('tells a session that missed two renames only first to last (#11 d)', async () => {
    await turnAs('Ann');
    // Ann -> Bea -> Cyd while no turn ran.
    const call = await turnAs('Cyd');
    expect(notices(call)).toEqual([expect.stringContaining('previously shown as "Ann" is now shown as "Cyd"')]);
    expect(call.messages.join('\n')).not.toContain('Bea');
  });

  it('sends nothing when the name went back before the next turn (#11 e)', async () => {
    await turnAs('Ann');
    expect(notices(await turnAs('Ann'))).toEqual([]);
  });

  it('gives an existing pre-update session (stored "User") one notice for a chosen nickname', async () => {
    await turnAs('User');
    db.prepare("UPDATE cli_chat_sessions SET user_name_delivered = 'User'").run();
    expect(notices(await turnAs('Mina'))).toHaveLength(1);
  });

  it('sends no notice to a new session and stores the current name (#12)', async () => {
    const first = await turnAs('Mina');
    expect(first.resumed).toBeNull();
    expect(notices(first)).toEqual([]);
    expect(repo.load('room', 'alice')?.userNameDelivered).toBe('Mina');
  });

  it('sends no notice when the fingerprint changed and the session starts over (#12)', async () => {
    await turnAs('Mina');
    provider.config = { ...provider.config, model: 'model-b' } as BaseProvider['config'];
    const fresh = await turnAs('Rin', 'after');
    expect(fresh.resumed).toBeNull();
    expect(notices(fresh)).toEqual([]);
    expect(fresh.messages).toContain('[Speaker: "Rin"]\nafter');
    expect(fresh.messages.join('\n')).not.toContain('"Mina"');
    expect(repo.load('room', 'alice')?.userNameDelivered).toBe('Rin');
  });

  it('drops the notice when a lost session is rebuilt, which re-sends the rows under the new name (#12)', async () => {
    await turnAs('Mina', 'old line');
    clone.streamCompletion.mockImplementationOnce(async function* (messages: Array<{ content: string }>) {
      calls.push({ messages: messages.map((m) => m.content), resumed: 'session-a' });
      yield* [];
      throw new ChatCliSessionMissingError('session not found');
    });
    userSays('new line');
    await coordinator.respond(turn('Rin'));
    const [attempt, rebuilt] = calls.slice(-2);
    expect(notices(attempt!)).toHaveLength(1);
    expect(rebuilt!.resumed).toBeNull();
    expect(notices(rebuilt!)).toEqual([]);
    expect(rebuilt!.messages).toContain('[Speaker: "Rin"]\nold line');
    expect(rebuilt!.messages.join('\n')).not.toContain('"Mina"');
    expect(repo.load('room', 'alice')?.userNameDelivered).toBe('Rin');
  });

  it('after a failed call the next turn is a new session without a notice (#12)', async () => {
    await turnAs('Mina');
    clone.streamCompletion.mockImplementationOnce(async function* () {
      yield* [];
      throw new Error('authentication failed');
    });
    userSays('fails');
    await expect(coordinator.respond(turn('Rin'))).rejects.toThrow('authentication failed');
    expect(repo.load('room', 'alice')).toBeNull();
    const next = await turnAs('Rin');
    expect(next.resumed).toBeNull();
    expect(notices(next)).toEqual([]);
  });

  it('keeps the notice for the next real turn when a reply turn is skipped for lack of new input (#12)', async () => {
    await turnAs('Mina');
    const callsBefore = calls.length;
    await expect(coordinator.respond(turn('Rin', true))).resolves.toBeNull();
    expect(calls).toHaveLength(callsBefore);
    expect(repo.load('room', 'alice')?.userNameDelivered).toBe('Mina');
    expect(notices(await turnAs('Rin'))).toHaveLength(1);
  });

  it('makes the notice the whole input of a regular turn with nothing new to read', async () => {
    await turnAs('Mina');
    await coordinator.respond(turn('Rin'));
    expect(calls.at(-1)?.messages).toEqual([expect.stringContaining(NOTICE)]);
    expect(repo.load('room', 'alice')?.userNameDelivered).toBe('Rin');
  });

  it('keeps the fingerprint inputs of existing sessions: room-whisper-json-v2 and room-provider-v2 (#17, 7-4)', async () => {
    await turnAs('Mina');
    // A session saved before this update has exactly this fingerprint, so it keeps resuming.
    const expected = createHash('sha256').update(JSON.stringify({
      persona: PERSONA, config: provider.config, promptSchema: 'room-whisper-json-v2', visibility: 'room-provider-v2',
    })).digest('hex');
    expect(fingerprint()).toBe(expected);
  });

  it('names only the user in the notice: no provider id and no alias (#13)', async () => {
    await turnAs('Mina');
    const [notice] = notices(await turnAs('Rin'));
    expect(notice).not.toMatch(/alice|p-[0-9a-f]{6,}/i);
  });
});
