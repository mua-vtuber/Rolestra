// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChannelNotFoundError, useChannelMembers } from '../use-channel-members';
import type { Channel } from '../../../shared/channel-types';
import { chatChannelForTest } from '../../../test-utils/channel-fixture';
import type { MemberView } from '../../../shared/member-profile-types';

function makeChannel(id: string, projectId: string | null = 'p-a'): Channel {
  return chatChannelForTest({
    id,
    projectId,
    name: id,
    kind: 'user',
    readOnly: false,
    createdAt: 1_700_000_000_000,
  });
}

function makeMember(id: string): MemberView {
  return {
    providerId: id,
    characterSheet: 'Role: dev\nPersonality: steady\nExpertise: general',
    avatarKind: 'default',
    avatarData: null,
    statusOverride: null,
    updatedAt: 1_700_000_000_000,
    displayName: id.toUpperCase(),
    workStatus: 'online',
  };
}

describe('useChannelMembers', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('channelId=null → members=null, loading=false, no IPC fetched', async () => {
    const invoke = vi.fn().mockResolvedValue({ members: [makeMember('alice')] });
    vi.stubGlobal('arena', { platform: 'linux', invoke });

    const { result } = renderHook(() => useChannelMembers(null, null));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    expect(result.current.members).toBeNull();
    // R12-C dogfooding round 1: idle 분기는 IPC 호출 0 — 새 hook 은 직접
    // channel:list-members 를 부르므로 channelId null 이면 어떤 fetch 도
    // 발생 안 함.
    expect(invoke).not.toHaveBeenCalled();
  });

  it('channels loading (null) → loading=true, members=null, fetch skipped', async () => {
    const invoke = vi.fn().mockResolvedValue({ members: [makeMember('alice')] });
    vi.stubGlobal('arena', { platform: 'linux', invoke });

    const { result } = renderHook(() => useChannelMembers('c-a', null));

    expect(result.current.members).toBeNull();
    expect(result.current.loading).toBe(true);
    // channels list 가 loading 인 동안 channelMissing 검증을 못 하므로
    // fetch 자체를 skip — invoke 호출 0.
    expect(invoke).not.toHaveBeenCalled();
  });

  it('happy path: fetches channel-scoped members via channel:list-members', async () => {
    const roster = [makeMember('alice'), makeMember('bob')];
    const invoke = vi.fn().mockImplementation(async (ch: string) => {
      if (ch === 'channel:list-members') return { members: roster };
      throw new Error(`unexpected ipc ${ch}`);
    });
    vi.stubGlobal('arena', { platform: 'linux', invoke });

    const channels = [makeChannel('c-a')];
    const { result } = renderHook(() => useChannelMembers('c-a', channels));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.members).toEqual(roster);
    expect(invoke).toHaveBeenCalledWith('channel:list-members', {
      channelId: 'c-a',
    });
  });

  it('DM 1:1 channel returns just the AI member (사용자 참여는 암묵적)', async () => {
    // R12-C dogfooding round 1: DM channel_members 에는 AI 1명만 (migration
    // 003-channels.ts:42 주석). new IPC 가 그대로 1명 반환 → UI 가 "참여자 1"
    // 로 정확히 표시. 이전 useMembers wrap 이 project-wide 3명을 잘못
    // 표시하던 회귀의 회피 검증.
    const roster = [makeMember('claude')];
    const invoke = vi.fn().mockImplementation(async (ch: string) => {
      if (ch === 'channel:list-members') return { members: roster };
      throw new Error(`unexpected ipc ${ch}`);
    });
    vi.stubGlobal('arena', { platform: 'linux', invoke });

    const dmChannel = { ...makeChannel('c-dm', null), kind: 'dm' as const };
    const { result } = renderHook(() =>
      useChannelMembers('c-dm', [dmChannel]),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.members).toHaveLength(1);
    expect(result.current.members?.[0]?.providerId).toBe('claude');
  });

  it('channelId that does not match any channel surfaces ChannelNotFoundError', async () => {
    const invoke = vi.fn().mockResolvedValue({ members: [makeMember('alice')] });
    vi.stubGlobal('arena', { platform: 'linux', invoke });

    const { result } = renderHook(() =>
      useChannelMembers('c-ghost', [makeChannel('c-real')]),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.members).toBeNull();
    expect(result.current.error).toBeInstanceOf(ChannelNotFoundError);
    expect((result.current.error as ChannelNotFoundError).channelId).toBe('c-ghost');
    // channelMissing 분기에서 IPC 호출 안 함.
    expect(invoke).not.toHaveBeenCalled();
  });

  it('channel:list-members error propagates through', async () => {
    const failure = new Error('roster down');
    const invoke = vi.fn().mockRejectedValue(failure);
    vi.stubGlobal('arena', { platform: 'linux', invoke });

    const { result } = renderHook(() =>
      useChannelMembers('c-a', [makeChannel('c-a')]),
    );

    await waitFor(() => expect(result.current.error).toBe(failure));
    expect(result.current.members).toBeNull();
  });

  it('tags members with their channel and drops a late answer for the previous channel', async () => {
    const pending = new Map<string, (members: MemberView[]) => void>();
    const invoke = vi.fn().mockImplementation((ch: string, data: { channelId: string }) => {
      if (ch !== 'channel:list-members') throw new Error(`unexpected ipc ${ch}`);
      return new Promise((resolve) => {
        pending.set(data.channelId, (members) => resolve({ members }));
      });
    });
    vi.stubGlobal('arena', { platform: 'linux', invoke });
    const channels = [makeChannel('c-a'), makeChannel('c-b')];

    const { result, rerender } = renderHook(({ id }) => useChannelMembers(id, channels), {
      initialProps: { id: 'c-a' },
    });
    expect(result.current.membersChannelId).toBeNull();
    await waitFor(() => expect(pending.has('c-a')).toBe(true));
    pending.get('c-a')!([makeMember('alice')]);
    await waitFor(() => expect(result.current.membersChannelId).toBe('c-a'));

    rerender({ id: 'c-b' });
    // The previous channel's list is still there, tagged with its channel.
    expect(result.current.membersChannelId).toBe('c-a');
    await waitFor(() => expect(pending.has('c-b')).toBe(true));
    rerender({ id: 'c-a' });
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
    pending.get('c-b')!([makeMember('bob')]);
    await Promise.resolve();
    expect(result.current.membersChannelId).toBe('c-a');
    expect(result.current.members?.map((m) => m.providerId)).toEqual(['alice']);

    pending.get('c-a')!([makeMember('carol')]);
    await waitFor(() => expect(result.current.members?.map((m) => m.providerId)).toEqual(['carol']));
    expect(result.current.membersChannelId).toBe('c-a');
  });

  it('tags a failed read with its channel', async () => {
    const invoke = vi.fn().mockRejectedValue(new Error('members down'));
    vi.stubGlobal('arena', { platform: 'linux', invoke });
    const { result } = renderHook(() => useChannelMembers('c-a', [makeChannel('c-a')]));
    await waitFor(() => expect(result.current.error?.message).toBe('members down'));
    expect(result.current.membersChannelId).toBe('c-a');
    expect(result.current.members).toBeNull();
  });
});
