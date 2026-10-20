import { describe, expect, it } from 'vitest';
import {
  ROOM_INVITE_REJECTION_CODES,
  isRoomMemberNameTaken,
  normalizeRoomMemberName,
  roomInviteRejectedMessage,
  roomInviteRejectionOf,
} from '../chat-room-invite-types';
import { CHAT_MEMBER_INVITED_CODE, isChatMemberInvitedMessage, isObserverNotice } from '../message-types';

describe('chat room invite types (spec 2026-10-20 7-2, 7-7)', () => {
  it('treats names differing only by case or surrounding spaces as in use', () => {
    expect(isRoomMemberNameTaken(' Bob ', ['bob'])).toBe(true);
    expect(isRoomMemberNameTaken('BOB', ['Bob'])).toBe(true);
    expect(isRoomMemberNameTaken('Bobby', ['Bob'])).toBe(false);
    expect(isRoomMemberNameTaken('Bob', [])).toBe(false);
  });

  it('normalizes a name by trimming and lowercasing only', () => {
    expect(normalizeRoomMemberName('  Ari Kim \t')).toBe('ari kim');
  });

  it('reads the rejection code back from an IPC error message', () => {
    expect(roomInviteRejectionOf(new Error(`Error invoking: ${roomInviteRejectedMessage('too_many')} (channel x)`)))
      .toBe('too_many');
    expect(roomInviteRejectionOf(new Error('other'))).toBeNull();
    expect(roomInviteRejectionOf(undefined)).toBeNull();
  });

  it('round-trips every rejection code', () => {
    for (const code of ROOM_INVITE_REJECTION_CODES) {
      expect(roomInviteRejectionOf(new Error(roomInviteRejectedMessage(code)))).toBe(code);
    }
  });

  it('recognizes a stored invite notice as an observer notice only in its system shape (spec 7-9)', () => {
    const notice = { authorKind: 'system' as const, role: 'system' as const, content: CHAT_MEMBER_INVITED_CODE,
      meta: { chatMemberInvited: { providerId: 'p1', displayName: 'Ari' } } };
    expect(isChatMemberInvitedMessage(notice)).toBe(true);
    expect(isObserverNotice(notice)).toBe(true);
    expect(isChatMemberInvitedMessage({ ...notice, authorKind: 'user' })).toBe(false);
    expect(isChatMemberInvitedMessage({ ...notice, meta: { chatMemberInvited: { providerId: 'p1' } as never } })).toBe(false);
    expect(isChatMemberInvitedMessage({ ...notice, meta: null })).toBe(false);
  });
});
