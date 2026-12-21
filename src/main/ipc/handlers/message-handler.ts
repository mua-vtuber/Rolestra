/**
 * message:* IPC handlers.
 *
 * User-originated messages go through `message:append` with the literal
 * `author_id='user'` / `author_kind='user'` pair — the FTS search +
 * DB trigger both rely on this contract (spec §7.5). `mentions[]` from
 * the renderer lands in `meta.mentions` so downstream consumers can pick
 * them up without re-parsing content.
 */

import type { IpcRequest, IpcResponse } from '../../../shared/ipc-types';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import { groupScreenViewers } from '../../channels/message-search-queries';
import type { MessageService } from '../../channels/message-service';
import type { RoundTriggerRegistry } from '../../channels/round-trigger';
import type { ScreenViewerResolver } from '../../channels/screen-viewer';

let messageAccessor: (() => MessageService) | null = null;
let screenViewerAccessor: (() => ScreenViewerResolver) | null = null;
let roundTriggerAccessor: (() => Pick<RoundTriggerRegistry, 'getRoundTrigger'>) | null = null;

export function setMessageServiceAccessor(fn: () => MessageService): void {
  messageAccessor = fn;
}

export function setScreenViewerResolverAccessor(fn: () => ScreenViewerResolver): void {
  screenViewerAccessor = fn;
}

export function setRoundTriggerRegistryAccessor(
  fn: () => Pick<RoundTriggerRegistry, 'getRoundTrigger'>,
): void {
  roundTriggerAccessor = fn;
}

function getService(): MessageService {
  if (!messageAccessor) {
    throw new Error('message handler: service not initialized');
  }
  return messageAccessor();
}

function getScreenViewerResolver(): ScreenViewerResolver {
  if (!screenViewerAccessor) {
    throw new Error('message handler: screen viewer resolver not initialized');
  }
  return screenViewerAccessor();
}

function getRoundTriggerRegistry(): Pick<RoundTriggerRegistry, 'getRoundTrigger'> {
  if (!roundTriggerAccessor) {
    throw new Error('message handler: round trigger registry not initialized');
  }
  return roundTriggerAccessor();
}

/** message:append — routed through the room's active RoundTrigger (chat or game, spec §1-5). */
export function handleMessageAppend(
  data: IpcRequest<'message:append'>,
): IpcResponse<'message:append'> {
  const trigger = getRoundTriggerRegistry().getRoundTrigger(data.channelId);
  const message = trigger.acceptUserMessage(data.channelId, USER_SEAT_HOLDER, data);
  return { message };
}

/** message:list-by-channel */
export function handleMessageListByChannel(
  data: IpcRequest<'message:list-by-channel'>,
): IpcResponse<'message:list-by-channel'> {
  const viewer = getScreenViewerResolver().resolveScreenViewer(data.channelId);
  const messages = getService().listByChannel(data.channelId, {
    limit: data.limit,
    before: data.beforeCreatedAt,
    beforeMessageId: data.beforeMessageId,
  }, viewer);
  return { messages };
}

/** message:search — R10-Task2: MessageSearchHit[] (snippet + channel/project name). */
export function handleMessageSearch(
  data: IpcRequest<'message:search'>,
): IpcResponse<'message:search'> {
  const svc = getService();
  const resolver = getScreenViewerResolver();
  if (data.scope.kind === 'chats') {
    const groups = groupScreenViewers(resolver.resolveAllChatRoomViewers());
    const hits = svc.searchWithContext(data.query, { chatsOnly: true, limit: data.limit }, groups);
    return { hits };
  }
  const viewer = resolver.resolveScreenViewer(data.scope.channelId);
  const hits = svc.searchWithContext(data.query, { channelId: data.scope.channelId, limit: data.limit }, viewer);
  return { hits };
}
