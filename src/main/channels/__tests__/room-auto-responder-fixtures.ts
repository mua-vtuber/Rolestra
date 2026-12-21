/**
 * Shared fixtures of the RoomAutoResponder unit tests (room-auto-responder.test.ts
 * and room-auto-responder-cli-workspace.test.ts). Test-only.
 *
 * The responder answers chat rooms only (spec 2026-10-22 dm-removal), so the
 * fixtures are one open room with one member and a fake room service.
 */
import { vi } from 'vitest';

import type { ChatRoomMember, ChatRoomRecord } from '../../../shared/chat-room-types';
import { catalogDefaultForNullRole } from '../../../shared/permission-set-types';
import type { Message as ChannelMessage } from '../../../shared/message-types';
import type { BaseProvider } from '../../providers/provider-interface';

export const CONSENSUS_PATH = '/arena/consensus';
export const ROOM_ID = 'room-1';
export const ROOM_PERSONA = 'Frozen persona at creation';

export const roomChannel: ChatRoomRecord = {
  id: ROOM_ID,
  projectId: null,
  name: 'Room',
  kind: 'user',
  readOnly: false,
  createdAt: 0,
  role: null,
  purpose: null,
  handoffMode: 'check',
  maxRounds: null,
  permissions: catalogDefaultForNullRole(),
  isChatRoom: true,
  archivedAt: null,
};

export function roomMember(providerId = 'p-claude', displayName = 'Claude'): ChatRoomMember {
  return {
    channelId: ROOM_ID,
    providerId,
    sortOrder: 0,
    displayName,
    personaSource: 'default',
    role: '',
    personality: '',
    expertise: '',
    legacyPersona: '',
    characterSheet: '',
    effectivePersona: ROOM_PERSONA,
    invitedAt: null,
  };
}

/** A fake room service over {@link roomChannel}; `members` are the round and speaker members. */
export function mkRoomService(members: ChatRoomMember[] = [roomMember()]) {
  return {
    get: vi.fn((): ChatRoomRecord | null => roomChannel),
    listMembers: vi.fn(() => members),
    listRoundMembers: vi.fn(() => members),
    getEffectivePersona: vi.fn((): string => ROOM_PERSONA),
    assertActive: vi.fn(),
  };
}

/** A room turn's JSON output that says `text` in public and whispers nothing. */
export function publicTurn(text: string): string {
  return JSON.stringify({ public: text, whispers: [] });
}

export function mkChannelMessage(content: string): ChannelMessage {
  return {
    id: 'm-1',
    channelId: ROOM_ID,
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
 * CLI 캐릭터 — R12-X T4 부터 workspace 를 넘겨받아야 spawn 한다.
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
