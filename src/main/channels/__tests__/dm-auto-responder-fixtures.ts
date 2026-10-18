/**
 * Shared fixtures of the DmAutoResponder unit tests (dm-auto-responder.test.ts
 * and dm-auto-responder-cli-workspace.test.ts). Test-only.
 */
import { vi } from 'vitest';

import type { Channel, ChannelMember } from '../../../shared/channel-types';
import { catalogDefaultForNullRole } from '../../../shared/permission-set-types';
import type { Message as ChannelMessage } from '../../../shared/message-types';
import type { BaseProvider } from '../../providers/provider-interface';
import type { Project } from '../../../shared/project-types';
import type { MemberProfile } from '../../../shared/member-profile-types';

export const CONSENSUS_PATH = '/arena/consensus';

export const dmChannel: Channel = {
  id: 'dm-1',
  projectId: null,
  name: 'dm:p-claude',
  kind: 'dm',
  readOnly: false,
  createdAt: 0,
  role: null,
  purpose: null,
  handoffMode: 'check',
  maxRounds: null,
  permissions: catalogDefaultForNullRole(),
};

export const dmMember: ChannelMember = {
  channelId: 'dm-1',
  projectId: null,
  providerId: 'p-claude',
  dragOrder: null,
};

export const projectDmChannel: Channel = {
  ...dmChannel,
  projectId: 'pr-1',
};

export const project: Project = {
  id: 'pr-1',
  slug: 'alpha',
  name: 'Alpha',
  description: '',
  kind: 'new',
  externalLink: null,
  permissionMode: 'hybrid',
  autonomyMode: 'manual',
  status: 'active',
  createdAt: 1,
  archivedAt: null,
};

export const defaultProfile: MemberProfile = {
  providerId: 'p-claude',
  characterSheet: 'Role: friend\nPersonality: curious\nExpertise: conversation',
  avatarKind: 'default',
  avatarData: null,
  statusOverride: null,
  updatedAt: 0,
};

export function mkChannelMessage(content: string): ChannelMessage {
  return {
    id: 'm-1',
    channelId: 'dm-1',
    meetingId: null,
    authorId: 'user',
    authorKind: 'user',
    role: 'user',
    content,
    meta: null,
    createdAt: Date.now(),
  };
}

export async function* yieldChunks(chunks: string[]): AsyncGenerator<string> {
  for (const c of chunks) yield c;
}

export async function* yieldThenThrow(
  chunks: string[],
  err: Error,
): AsyncGenerator<string> {
  for (const c of chunks) yield c;
  throw err;
}

export function mkProvider(
  streamImpl: (
    messages: unknown,
    persona: string,
    options?: unknown,
  ) => AsyncGenerator<string>,
  persona = 'persona-text',
  id = 'p-claude',
  displayName = 'Claude',
): BaseProvider & { resetConversationContext: ReturnType<typeof vi.fn> } {
  return {
    id,
    type: 'api',
    displayName,
    persona,
    streamCompletion: streamImpl,
    consumeLastTokenUsage: () => null,
    isReady: () => true,
    resetConversationContext: vi.fn(),
  } as unknown as BaseProvider & {
    resetConversationContext: ReturnType<typeof vi.fn>;
  };
}

/**
 * CLI 직원 — R12-X T4 부터 workspace 를 넘겨받아야 spawn 한다.
 * `isCliProvider` 는 `type === 'cli'` + CLI 전용 method 존재로 판정한다.
 */
export function mkCliProvider(
  streamImpl: (
    messages: unknown,
    persona: string,
    options?: unknown,
  ) => AsyncGenerator<string>,
): BaseProvider {
  return {
    id: 'p-claude',
    type: 'cli',
    displayName: 'Claude CLI',
    persona: '',
    streamCompletion: streamImpl,
    consumeLastTokenUsage: () => null,
    isReady: () => true,
    resetConversationContext: vi.fn(),
    setPermissionRequestCallback: vi.fn(),
  } as unknown as BaseProvider;
}
