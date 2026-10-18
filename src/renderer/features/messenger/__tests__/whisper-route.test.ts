/**
 * whisper-route (spec 2026-10-18 user-whispers 10-3, 7-3): the user side of
 * a whisper is the translated "나" decided by its kind, never by the stored
 * user-side name field (which holds the literal `user`).
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { i18next } from '../../../i18n';
import { whisperInvolvesUser, whisperRouteNames } from '../whisper-route';

beforeEach(async () => { await i18next.changeLanguage('ko'); });

describe('whisperRouteNames', () => {
  it('names the user side "나" from the kinds and never from the stored user name field', () => {
    const t = i18next.t.bind(i18next);
    expect(whisperRouteNames(t, {
      authorKind: 'user', senderName: 'user', recipientKind: 'member', recipientName: 'Bob',
    })).toEqual({ sender: '나', recipient: 'Bob' });
    expect(whisperRouteNames(t, {
      authorKind: 'member', senderName: 'Bob', recipientKind: 'user', recipientName: 'user',
    })).toEqual({ sender: 'Bob', recipient: '나' });
    // A stored name that looks like anything else is still ignored on the user side.
    expect(whisperRouteNames(t, {
      authorKind: 'user', senderName: 'Mallory', recipientKind: 'member', recipientName: 'Bob',
    }).sender).toBe('나');
  });

  it('keeps both stored names for AI-to-AI whispers', () => {
    const t = i18next.t.bind(i18next);
    expect(whisperRouteNames(t, {
      authorKind: 'member', senderName: 'Alice', recipientKind: 'member', recipientName: 'Bob',
    })).toEqual({ sender: 'Alice', recipient: 'Bob' });
  });

  it('speaks English when the app does', async () => {
    await i18next.changeLanguage('en');
    const t = i18next.t.bind(i18next);
    expect(whisperRouteNames(t, {
      authorKind: 'user', senderName: 'user', recipientKind: 'member', recipientName: 'Bob',
    }).sender).toBe('Me');
  });
});

describe('whisperInvolvesUser', () => {
  it('is true when either side is the user', () => {
    expect(whisperInvolvesUser({ authorKind: 'user', recipientKind: 'member' })).toBe(true);
    expect(whisperInvolvesUser({ authorKind: 'member', recipientKind: 'user' })).toBe(true);
    expect(whisperInvolvesUser({ authorKind: 'member', recipientKind: 'member' })).toBe(false);
  });
});
