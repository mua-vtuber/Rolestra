import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Channel } from '../../../shared/channel-types';
import { CURRENT_SCHEMA_VERSION, LIVE_IPC_CHANNELS } from '../../../shared/ipc-types';

const registered = vi.hoisted(() => new Map<string, (_event: unknown, envelope: unknown) => Promise<unknown>>());
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (_event: unknown, envelope: unknown) => Promise<unknown>) => {
      registered.set(channel, handler);
    },
    removeHandler: (channel: string) => registered.delete(channel),
  },
  app: { getPath: () => 'C:/temp' },
  dialog: {},
}));

import { registerIpcHandlers, unregisterIpcHandlers } from '../router';
import { setChatPassServiceAccessor } from '../handlers/chat-pass-handler';
import { setChatRoundStateAccessor } from '../handlers/chat-round-handler';
import { setDmChannelServiceAccessor } from '../handlers/channel-handler';
import { setUserWhisperServiceAccessor } from '../handlers/chat-user-whisper-handler';
import { setChatRoomInviteServiceAccessor, setDefaultRoomServiceAccessor } from '../handlers/room-handler';
import { CHAT_ROOM_MAX_PARTICIPANTS } from '../../../shared/chat-room-types';
import type { SettingsConfig } from '../../../shared/config-types';
import { readIpcErrorCause } from '../../../shared/ipc-error';
import { setUserNicknameServiceAccessor } from '../handlers/user-profile-handler';
import { UserNicknameService } from '../../user-profile/user-nickname-service';
import type { EnsureDefaultRoomResponse } from '../../../shared/chat-room-types';
import Database from 'better-sqlite3';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { ChannelRepository } from '../../channels/channel-repository';
import { ChatRoomRepository } from '../../channels/chat-room-repository';
import { ChatRoomService } from '../../channels/chat-room-service';
import { DefaultRoomService } from '../../channels/default-room-service';
import { InstallMarkerRepository } from '../../channels/install-marker-repository';
import { ChatPassService } from '../../channels/chat-pass-service';
import { UserWhisperService } from '../../channels/user-whisper-service';

const channels = {
  get: (id: string) => ({
    id,
    kind: id === 'general' ? 'system_general' : id === 'dm' ? 'dm' : 'user',
  }) as Channel,
};
/** Vote rooms: `work-question` belongs to a work channel, anything else has no vote. */
const votes = {
  channelOfQuestion: (id: string) => (id === 'work-question' ? 'work' : null),
  channelOfProposal: (id: string) => (id === 'work-proposal' ? 'work' : null),
};
const meta = {
  requestId: '550e8400-e29b-41d4-a716-446655440000',
  schemaVersion: CURRENT_SCHEMA_VERSION,
  timestamp: Date.now(),
};

describe('live chat IPC registrations', () => {
  afterEach(() => {
    unregisterIpcHandlers();
    registered.clear();
    vi.unstubAllEnvs();
  });

  it('registers chat and provider/settings handlers without work automation', () => {
    registerIpcHandlers(channels, votes);
    expect([...registered.keys()].sort()).toEqual([...LIVE_IPC_CHANNELS].sort());
    for (const channel of [
      'dm:create', 'message:append',
      'provider:add', 'config:set-secret', 'vote:submitBallot', 'room:invite', 'room:ensure-default',
    ]) {
      expect(registered.has(channel)).toBe(true);
    }
    for (const channel of [
      'project:create', 'queue:add', 'execution:approve', 'meeting:resume',
      'channel:start-meeting', 'handoff:approve', 'approval:decide',
      'onboarding:apply-staff-selection', 'design-checkpoint:decide',
    ]) {
      expect(registered.has(channel)).toBe(false);
    }
  });

  it('no longer registers the retired general channel IPC', () => {
    registerIpcHandlers(channels, votes);
    for (const name of ['channel:get-global-general', 'channel:archive-conversation']) {
      expect(registered.has(name)).toBe(false);
      expect((LIVE_IPC_CHANNELS as readonly string[]).includes(name)).toBe(false);
    }
  });

  it('routes user:get-nickname / user:set-nickname to the nickname service with their causes (spec 2026-10-22 §5)', async () => {
    registerIpcHandlers(channels, votes);
    const settings: { userNickname: string | null } = { userNickname: null };
    const service = new UserNicknameService({
      config: {
        getSettings: () => settings as unknown as SettingsConfig,
        updateSettings: (patch) => { Object.assign(settings, patch); },
      },
      providers: { listAll: () => [{ displayName: 'Ari' }] },
      rooms: { listAllSnapshotNames: () => [] },
    });
    setUserNicknameServiceAccessor(() => service);
    const get = registered.get('user:get-nickname')!;
    const set = registered.get('user:set-nickname')!;
    await expect(get(null, { meta, data: undefined })).resolves.toEqual({ nickname: null, modelName: 'User' });
    await expect(set(null, { meta, data: { nickname: ' Mina ' } })).resolves.toEqual({ nickname: 'Mina', modelName: 'Mina' });
    expect(settings.userNickname).toBe('Mina');
    const refused = await set(null, { meta, data: { nickname: 'ARI' } }).catch((error: unknown) => error);
    expect(readIpcErrorCause(refused)).toBe('user-name-in-use');
    // The schema refuses a broken name before the handler runs.
    await expect(set(null, { meta, data: { nickname: 'a'.repeat(33) } })).rejects.toThrow();
    await expect(set(null, { meta, data: { nickname: 'Mina', extra: 1 } })).rejects.toThrow();
    expect(settings.userNickname).toBe('Mina');
  });

  it('rejects work-channel message and channel mutations', async () => {
    registerIpcHandlers(channels, votes);
    const append = registered.get('message:append')!;
    await expect(append(null, {
      meta, data: { channelId: 'work', content: 'start work' },
    })).rejects.toThrow('Chat channel not found');
    const remove = registered.get('channel:delete')!;
    await expect(remove(null, {
      meta, data: { id: 'work' },
    })).rejects.toThrow('Chat channel not found');
    const search = registered.get('message:search')!;
    await expect(search(null, {
      meta, data: { query: 'work', scope: { kind: 'project', projectId: 'old-project' } },
    })).rejects.toThrow();
    await expect(registered.get('message:list-by-channel')!(null, {
      meta, data: { channelId: 'work' },
    })).rejects.toThrow('Chat channel not found');
    const vote = registered.get('vote:submitBallot')!;
    await expect(vote(null, {
      meta, data: { questionId: 'missing-question', vote: 'agree', reason: null },
    })).rejects.toThrow('Chat vote not found');
    await expect(vote(null, {
      meta, data: { questionId: 'work-question', vote: 'agree', reason: null },
    })).rejects.toThrow('Chat channel not found');
    await expect(registered.get('vote:dismissProposal')!(null, {
      meta, data: { proposalId: 'work-proposal' },
    })).rejects.toThrow('Chat channel not found');
  });

  it('routes channel:delete to the DM service only, and refuses rooms and system_general rows', async () => {
    const roomLookup = { get: (id: string) => (id === 'room' ? { archivedAt: null } : null) };
    registerIpcHandlers({
      get: (id: string) => ({ ...channels.get(id), projectId: null }) as Channel,
    }, votes, roomLookup as never);
    const dmDelete = vi.fn();
    setDmChannelServiceAccessor(() => ({ delete: dmDelete }));
    const remove = registered.get('channel:delete')!;

    await expect(remove(null, { meta, data: { id: 'dm' } })).resolves.toEqual({ success: true });
    expect(dmDelete).toHaveBeenCalledWith('dm');
    await expect(remove(null, { meta, data: { id: 'room' } })).rejects.toThrow('Chat channel not found: room');
    await expect(remove(null, { meta, data: { id: 'general' } })).rejects.toThrow('Chat channel not found: general');
    expect(dmDelete).toHaveBeenCalledTimes(1);
  });

  it('routes a pass request to the pass service and surfaces its named refusal (spec 2026-10-01 F1)', async () => {
    const roomLookup = { get: (id: string) => (id === 'room' ? { archivedAt: null } : null) };
    registerIpcHandlers({
      get: (id: string) => ({ ...channels.get(id), projectId: id === 'work' ? 'old-project' : null }) as Channel,
    }, votes, roomLookup as never);
    const append = vi.fn(() => ({ id: 'pass-row' }));
    setChatPassServiceAccessor(() => new ChatPassService({
      channels: {
        get: (id: string) => ({ ...channels.get(id), projectId: null, readOnly: false }),
      },
      rooms: {
        get: (id: string) => (id === 'room' ? { archivedAt: null } : null),
        listMembers: () => [{ providerId: 'ai-1' }],
      } as never,
      messages: { append } as never,
      rounds: { hasActiveRound: () => false },
    }));
    const pass = registered.get('chat:pass-turn')!;
    await expect(pass(null, { meta, data: { channelId: 'dm' } })).rejects.toThrow('chat_pass_rejected:dm_channel');
    await expect(pass(null, { meta, data: { channelId: 'work' } })).rejects.toThrow('Chat channel not found');
    await expect(pass(null, { meta, data: {} })).rejects.toThrow();
    expect(append).not.toHaveBeenCalled();
    await expect(pass(null, { meta, data: { channelId: 'general' } })).rejects.toThrow('Chat channel not found');
    expect(append).not.toHaveBeenCalled();
    await expect(pass(null, { meta, data: { channelId: 'room' } })).resolves.toEqual({ message: { id: 'pass-row' } });
    expect(append).toHaveBeenCalledWith(expect.objectContaining({
      channelId: 'room', authorId: 'user', authorKind: 'user', role: 'user', meta: { chatPass: 'user_pass' },
    }));
  });

  it('routes a whisper to the user whisper service and surfaces its named refusal (spec 2026-10-18)', async () => {
    const roomLookup = { get: (id: string) => (id === 'room' ? { archivedAt: null } : null) };
    registerIpcHandlers({
      get: (id: string) => ({ ...channels.get(id), projectId: null }) as Channel,
    }, votes, roomLookup as never);
    const appendUserWhisper = vi.fn(() => ({ id: 'uw' }));
    const replyToUserWhisper = vi.fn(async () => undefined);
    setUserWhisperServiceAccessor(() => new UserWhisperService({
      channels: {
        get: (id: string) => ({ ...channels.get(id), projectId: null, readOnly: false }) as Channel,
      },
      rooms: {
        get: (id: string) => (id === 'room' ? { archivedAt: null } : null),
        listMembers: () => [{ providerId: 'ai-1', displayName: 'Ari' }],
      } as never,
      providerLookup: { get: () => ({}) },
      messages: { appendUserWhisper } as never,
      replies: { start: vi.fn() } as never,
      responder: { replyToUserWhisper },
    }));
    const whisper = registered.get('chat:send-whisper')!;
    const data = { channelId: 'room', recipientProviderId: 'ai-1', content: 'psst' };
    await expect(whisper(null, { meta, data: { ...data, channelId: 'dm' } }))
      .rejects.toThrow('user_whisper_rejected:not_room');
    await expect(whisper(null, { meta, data: { ...data, channelId: 'general' } }))
      .rejects.toThrow('Chat channel not found');
    await expect(whisper(null, { meta, data: { ...data, channelId: 'work' } }))
      .rejects.toThrow('Chat channel not found');
    await expect(whisper(null, { meta, data: {} })).rejects.toThrow();
    expect(appendUserWhisper).not.toHaveBeenCalled();
    await expect(whisper(null, { meta, data })).resolves.toEqual({ message: { id: 'uw' } });
    expect(appendUserWhisper).toHaveBeenCalledWith(
      { channelId: 'room', recipientId: 'ai-1', recipientName: 'Ari', content: 'psst' },
      expect.any(Function),
    );
  });

  it('routes room:invite after the chat channel check and validates its payload (spec 2026-10-20 7-7)', async () => {
    const invite = vi.fn(() => []);
    setChatRoomInviteServiceAccessor(() => ({ invite }) as never);
    const roomsWith = (id: string) => ({ get: (channelId: string) => (channelId === id ? { archivedAt: null } : null) });
    registerIpcHandlers({
      get: (id: string) => ({ ...channels.get(id), projectId: null }) as Channel,
    }, votes, roomsWith('room') as never);
    const call = (data: unknown) => registered.get('room:invite')!(null, { meta, data });
    const one = [{ providerId: 'p1', personaSource: 'default' }];

    await expect(call({ channelId: 'room', participants: one })).resolves.toEqual({ members: [] });
    expect(invite).toHaveBeenCalledWith('room', one);
    await expect(call({ channelId: 'room', participants: [] })).rejects.toThrow();
    await expect(call({ channelId: 'room', participants: [...one, ...one] })).rejects.toThrow();
    const tooMany = Array.from({ length: CHAT_ROOM_MAX_PARTICIPANTS + 1 }, (_, n) =>
      ({ providerId: `p${n}`, personaSource: 'default' }));
    await expect(call({ channelId: 'room', participants: tooMany })).rejects.toThrow();
    await expect(call({ channelId: 'work', participants: one })).rejects.toThrow('Chat channel not found');
    expect(invite).toHaveBeenCalledTimes(1);
  });

  it('marks only chat channels read and searches every chat conversation (spec 2026-10-01 R4/R2)', async () => {
    registerIpcHandlers(channels, votes);
    await expect(registered.get('channel:mark-read')!(null, {
      meta, data: { channelId: 'work', messageId: 'm-1' },
    })).rejects.toThrow('Chat channel not found');
    await expect(registered.get('message:search')!(null, {
      meta, data: { query: 'x', scope: { kind: 'chats', channelId: 'work' } },
    })).rejects.toThrow();
  });

  it('answers which channels have a round in progress (QA M1)', async () => {
    registerIpcHandlers(channels, votes);
    setChatRoundStateAccessor(() => ({ activeRoundChannelIds: () => ['room-1'] }));
    await expect(registered.get('chat:list-active-rounds')!(null, { meta, data: undefined }))
      .resolves.toEqual({ channelIds: ['room-1'] });
    await expect(registered.get('chat:list-active-rounds')!(null, { meta, data: { channelId: 'x' } }))
      .rejects.toThrow();
  });

  it('validates live mutating payloads in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    registerIpcHandlers(channels, votes);
    await expect(registered.get('message:append')!(null, {
      meta, data: { channelId: 'dm', content: '' },
    })).rejects.toThrow();
    await expect(registered.get('provider:add')!(null, {
      meta, data: { displayName: 'A', config: { type: 'api', endpoint: 'https://example.com' } },
    })).rejects.toThrow();
    await expect(registered.get('config:set-secret')!(null, {
      meta, data: { key: '../bad', value: 'value' },
    })).rejects.toThrow();
    await expect(registered.get('notification:test')!(null, {
      meta, data: { kind: 'work_done' },
    })).rejects.toThrow();
    await expect(registered.get('notification:update-prefs')!(null, {
      meta, data: { patch: {
        new_message: { enabled: true }, approval_pending: { enabled: false },
      } },
    })).rejects.toThrow();
  });
});

describe('room:ensure-default (spec 2026-10-20 4-5)', () => {
  let db: Database.Database;
  let realRooms: ChatRoomService;

  function realDefaultRoomService(ids: readonly string[]): DefaultRoomService {
    return new DefaultRoomService(
      new InstallMarkerRepository(db), realRooms,
      { listAll: () => ids.map((id) => ({ id })) },
      { restored: [...ids], skipped: [], failed: [] },
    );
  }

  const call = (channel: string, data: unknown) =>
    registered.get(channel)!(null, { meta, data }) as Promise<EnsureDefaultRoomResponse>;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, migrations);
    const channelRepo = new ChannelRepository(db);
    realRooms = new ChatRoomService(
      new ChatRoomRepository(db, channelRepo), channelRepo,
      { get: (id: string) => ({ displayName: `AI ${id}` }) },
      { getProfile: (providerId: string) => ({
        providerId, characterSheet: '', avatarKind: 'default', avatarData: null, statusOverride: null, updatedAt: 0,
      }) },
    );
  });

  afterEach(() => {
    unregisterIpcHandlers();
    registered.clear();
    db.close();
  });

  it('answers two concurrent ensure-default calls with one created and one already_provisioned', async () => {
    const service = realDefaultRoomService(['p1']);
    setDefaultRoomServiceAccessor(() => service);
    registerIpcHandlers(channels, votes);
    const results = await Promise.all([
      call('room:ensure-default', { language: 'ko' }),
      call('room:ensure-default', { language: 'ko' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['already_provisioned', 'created']);
    expect(realRooms.list()).toHaveLength(1);
  });

  it('rejects an unsupported ensure-default language', async () => {
    setDefaultRoomServiceAccessor(() => realDefaultRoomService(['p1']));
    registerIpcHandlers(channels, votes);
    await expect(call('room:ensure-default', { language: 'ko-KR' })).rejects.toThrow();
    await expect(call('room:ensure-default', undefined)).rejects.toThrow();
    expect(realRooms.list()).toHaveLength(0);
  });

  it('passes a creation failure through as an IPC error', async () => {
    setDefaultRoomServiceAccessor(() => new DefaultRoomService(
      new InstallMarkerRepository(db), { create: () => { throw new Error('db down'); } },
      { listAll: () => [{ id: 'p1' }] }, { restored: ['p1'], skipped: [], failed: [] },
    ));
    registerIpcHandlers(channels, votes);
    await expect(call('room:ensure-default', { language: 'en' })).rejects.toThrow('db down');
  });
});
