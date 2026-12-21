import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// createChatServices reads the user's nickname through the app config (spec
// 2026-10-22 user-nickname 4-2); Electron's app paths do not exist here.
vi.mock('../../config/instance', () => {
  const settings: Record<string, unknown> = { userNickname: null };
  return { getConfigService: () => ({
    getSettings: () => ({ ...settings }),
    updateSettings: (patch: Record<string, unknown>) => { Object.assign(settings, patch); },
  }) };
});
import { ArenaRootService } from '../../arena/arena-root-service';
import { ChannelRepository } from '../../channels/channel-repository';
import { closeDatabase, getDatabase, initDatabaseRoot } from '../../database/connection';
import { runMigrations } from '../../database/migrator';
import { migrations } from '../../database/migrations';
import { insertChannel, insertProvider } from '../../database/__tests__/_helpers';
import { ProjectRepository } from '../../projects/project-repository';
import { createChatServices } from '../chat-services';
import type { Channel } from '../../../shared/channel-types';
import { asAbsolutePath } from '../../../shared/absolute-path';
import { providerRegistry } from '../../providers/registry';
import type { BaseProvider } from '../../providers/provider-interface';
import type { ProviderRestoreReport } from '../../providers/provider-restore';

const NO_RESTORE_FAILURES: ProviderRestoreReport = { restored: [], skipped: [], failed: [] };

describe('chat-only Main composition on an existing database', () => {
  const directories: string[] = [];
  afterEach(() => {
    closeDatabase();
    for (const directory of directories.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('reopens room and archived project history without work services', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rolestra-chat-main-'));
    directories.push(directory);
    const arena = new ArenaRootService({
      getSettings: () => ({ arenaRoot: directory }),
      updateSettings: () => undefined,
    });
    await arena.ensure();
    initDatabaseRoot(arena);
    runMigrations();
    const first = createChatServices(arena, asAbsolutePath(path.join(directory, 'chat-cli-instructions'), 'test'), NO_RESTORE_FAILURES);
    const db = getDatabase();
    insertChannel(db, 'room', null, 'user');
    db.prepare('INSERT INTO chat_rooms (channel_id, created_at) VALUES (?, 1)').run('room');
    const room = first.channelService.get('room')!;
    first.messageService.append({
      channelId: room.id, meetingId: null, authorId: 'user',
      authorKind: 'user', role: 'user', content: 'saved room hello',
    });

    new ProjectRepository(db).insert({
      id: 'archived-project', slug: 'archive', name: 'Archived', description: '',
      kind: 'new', externalLink: null, permissionMode: 'hybrid',
      autonomyMode: 'manual', status: 'archived', createdAt: 1, archivedAt: 2,
    });
    const archivedChannel = {
      ...room, id: 'archived-channel', projectId: 'archived-project',
      name: 'old room', kind: 'user', createdAt: 2,
    } as Channel;
    new ChannelRepository(db).insert(archivedChannel);
    first.messageService.append({
      channelId: archivedChannel.id, meetingId: null, authorId: 'user',
      authorKind: 'user', role: 'user', content: 'saved archived hello',
    });
    db.prepare(`INSERT INTO queue_items
      (id, project_id, target_channel_id, order_index, prompt, status, created_at)
      VALUES ('old-in-progress', 'archived-project', 'archived-channel',
        1000, 'unfinished archived work', 'in_progress', 1)`).run();
    db.prepare(`INSERT INTO providers
      (id, display_name, kind, config_json, created_at, updated_at)
      VALUES ('saved-provider', 'Saved', 'api', '{}', 1, 1)`).run();
    db.prepare(`INSERT INTO member_profiles
      (provider_id, role, personality, expertise, updated_at)
      VALUES ('saved-provider', 'friend', 'warm', 'chat', 1)`).run();

    closeDatabase();
    initDatabaseRoot(arena);
    runMigrations();
    const second = createChatServices(arena, asAbsolutePath(path.join(directory, 'chat-cli-instructions'), 'test'), NO_RESTORE_FAILURES);
    expect(second.messageService.listByChannel(room.id, {}, { kind: 'observer' })[0]?.content).toBe('saved room hello');
    expect(second.messageService.listByChannel(archivedChannel.id, {}, { kind: 'observer' })[0]?.content).toBe('saved archived hello');
    expect(new ProjectRepository(getDatabase()).get('archived-project')?.status).toBe('archived');
    expect((getDatabase().prepare(`SELECT status FROM queue_items WHERE id = 'old-in-progress'`).get() as { status: string }).status).toBe('in_progress');
    expect((getDatabase().prepare(`SELECT role FROM member_profiles WHERE provider_id = 'saved-provider'`).get() as { role: string }).role).toBe('friend');
    expect('queueService' in second).toBe(false);
    expect('projectService' in second).toBe(false);
    expect('meetingService' in second).toBe(false);
    expect('executionService' in second).toBe(false);
  });

  it('writes a user whisper and its reply state on one connection, in one transaction', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rolestra-chat-main-'));
    directories.push(directory);
    const arena = new ArenaRootService({
      getSettings: () => ({ arenaRoot: directory }),
      updateSettings: () => undefined,
    });
    await arena.ensure();
    initDatabaseRoot(arena);
    runMigrations();
    const services = createChatServices(arena, asAbsolutePath(path.join(directory, 'chat-cli-instructions'), 'test'), NO_RESTORE_FAILURES);
    const db = getDatabase();
    insertProvider(db, 'x');
    insertChannel(db, 'room', null, 'user');
    db.prepare('INSERT INTO chat_rooms (channel_id, created_at) VALUES (?, 1)').run('room');
    const replies = services.chatUserWhisperReplyRepository;
    const send = (content: string, after?: () => void) => services.messageService.appendUserWhisper(
      { channelId: 'room', recipientId: 'x', recipientName: 'X', content },
      (stored) => { replies.start(stored.id, 'room'); after?.(); },
    );

    // Another connection could neither see the uncommitted whisper (foreign key) nor write under its lock.
    const stored = send('kept');
    expect(replies.status(stored.id)).toBe('running');
    expect(() => send('rolled back', () => { throw new Error('crash after the state row'); }))
      .toThrow('crash after the state row');
    expect(db.prepare("SELECT count(*) AS n FROM messages WHERE content = 'rolled back'").get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) AS n FROM chat_user_whisper_replies').get()).toEqual({ n: 1 });
  });

  it('boots on a migrated install with no general channel and keeps room history', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rolestra-chat-main-'));
    directories.push(directory);
    const arena = new ArenaRootService({
      getSettings: () => ({ arenaRoot: directory }),
      updateSettings: () => undefined,
    });
    await arena.ensure();
    initDatabaseRoot(arena);
    // A database as it stood at 041: a general channel and a room, both with history.
    runMigrations(getDatabase(), migrations.filter((item) => item.id < '042-default-room-and-invites'));
    const db = getDatabase();
    insertChannel(db, 'general', null, 'system_general');
    insertChannel(db, 'room', null, 'user');
    db.prepare('INSERT INTO chat_rooms (channel_id, created_at) VALUES (?, 1)').run('room');
    for (const [id, channelId] of [['g1', 'general'], ['r1', 'room']]) {
      db.prepare(`INSERT INTO messages (id, channel_id, author_id, author_kind, role, content, created_at)
        VALUES (?, ?, 'user', 'user', 'user', ?, 1)`).run(id, channelId, `kept ${id}`);
    }

    runMigrations();
    const services = createChatServices(arena, asAbsolutePath(path.join(directory, 'chat-cli-instructions'), 'test'),
      NO_RESTORE_FAILURES);

    expect((getDatabase().prepare(`SELECT COUNT(*) AS n FROM channels WHERE kind = 'system_general'`)
      .get() as { n: number }).n).toBe(0);
    expect(services.messageService.listByChannel('room', {}, { kind: 'observer' }).map((message) => message.content)).toEqual(['kept r1']);
    expect(services.channelSummaryRepository.listSummaries().map((summary) => summary.channelId)).toEqual(['room']);
  });

  it('does not create a default room at boot, even with a registered AI (spec 2026-10-20 4-2)', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rolestra-chat-main-'));
    directories.push(directory);
    const arena = new ArenaRootService({
      getSettings: () => ({ arenaRoot: directory }),
      updateSettings: () => undefined,
    });
    await arena.ensure();
    initDatabaseRoot(arena);
    runMigrations();
    providerRegistry.register({
      id: 'boot-ai', displayName: 'Boot AI', warmup: async () => undefined,
      toInfo: () => ({ id: 'boot-ai', displayName: 'Boot AI' }),
    } as unknown as BaseProvider);
    try {
      const services = createChatServices(arena, asAbsolutePath(path.join(directory, 'chat-cli-instructions'), 'test'),
        { restored: ['boot-ai'], skipped: [], failed: [] });
      expect(providerRegistry.listAll().map((provider) => provider.id)).toContain('boot-ai');
      expect(services.chatRoomService.list()).toEqual([]);
      expect(services.defaultRoomService).toBeDefined();
    } finally {
      providerRegistry.discardUnstarted('boot-ai');
    }
  });
});
