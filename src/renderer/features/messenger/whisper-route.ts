/**
 * The two sides of a whisper as the screen names them (spec 2026-10-18
 * user-whispers 10-3, 7-3). The user side is always the translated "나":
 * it is decided by `authorKind` / `recipientKind`, and the stored user-side
 * name field (which holds the literal `user`) is never read. An AI side keeps
 * the name stored on the whisper (the room snapshot name at the time).
 */
import type { TFunction } from 'i18next';

import type { MessageAuthorKind, WhisperRecipientKind } from '../../../shared/message-types';

export interface WhisperRouteFields {
  authorKind: MessageAuthorKind;
  senderName: string;
  recipientKind: WhisperRecipientKind;
  recipientName: string;
}

export function whisperRouteNames(t: TFunction, route: WhisperRouteFields): { sender: string; recipient: string } {
  return {
    sender: route.authorKind === 'user' ? t('messenger.whisper.me') : route.senderName,
    recipient: route.recipientKind === 'user' ? t('messenger.whisper.me') : route.recipientName,
  };
}

/** A whisper the user sent or received: no thread cap, no "n/4". */
export function whisperInvolvesUser(route: Pick<WhisperRouteFields, 'authorKind' | 'recipientKind'>): boolean {
  return route.authorKind === 'user' || route.recipientKind === 'user';
}
