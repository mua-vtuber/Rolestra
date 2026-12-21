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
import { groupScreenViewers } from '../../channels/message-search-queries';
import type { MessageService } from '../../channels/message-service';
import { USER_AUTHOR_LITERAL } from '../../channels/message-service';
import type { ScreenViewerResolver } from '../../channels/screen-viewer';

let messageAccessor: (() => MessageService) | null = null;
let screenViewerAccessor: (() => ScreenViewerResolver) | null = null;

export function setMessageServiceAccessor(fn: () => MessageService): void {
  messageAccessor = fn;
}

export function setScreenViewerResolverAccessor(fn: () => ScreenViewerResolver): void {
  screenViewerAccessor = fn;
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

/** message:append */
export function handleMessageAppend(
  data: IpcRequest<'message:append'>,
): IpcResponse<'message:append'> {
  const message = getService().append({
    channelId: data.channelId,
    meetingId: null,
    authorId: USER_AUTHOR_LITERAL,
    authorKind: 'user',
    role: 'user',
    content: data.content,
    meta: data.mentions && data.mentions.length > 0
      ? { mentions: data.mentions }
      : null,
  });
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
