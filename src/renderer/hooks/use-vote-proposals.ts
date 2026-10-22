/**
 * `useVoteProposals` — the open AI vote proposals of one writable chat room
 * (spec 2026-10-21 unified-vote 6, 8-3, 8-4).
 *
 * Reads `vote:listProposals` when the room is shown, when the vote bus names
 * the room, and when a message of the room arrives on
 * `stream:channel-message` (main stores a proposal before the stream bridge
 * forwards its message, so the read sees it). `channelId === null` turns the
 * hook off — an archived room shows no proposals.
 *
 * `dismiss` closes one proposal and drops it from the list; a failure is
 * thrown to the caller. Answers for another room are dropped, and a failed
 * read is reported as `error`, never as an empty list.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { ChatVoteProposal } from '../../shared/chat-vote-types';
import type { StreamChannelMessagePayload } from '../../shared/stream-events';
import { invoke } from '../ipc/invoke';
import { subscribeVotesChanged } from './vote-invalidation-bus';

export interface UseVoteProposalsResult {
  /** Newest first; null until this room's list has arrived. */
  proposals: ChatVoteProposal[] | null;
  error: Error | null;
  dismiss: (proposalId: string) => Promise<void>;
}

function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

export function useVoteProposals(channelId: string | null): UseVoteProposalsResult {
  const [loaded, setLoaded] = useState<{ channelId: string; proposals: ChatVoteProposal[] } | null>(null);
  const [failure, setFailure] = useState<{ channelId: string; error: Error } | null>(null);
  const mounted = useRef(true);
  const sequence = useRef(0);

  const fetchList = useCallback(async (): Promise<void> => {
    const request = ++sequence.current;
    if (channelId === null) return;
    try {
      const { result } = await invoke('vote:listProposals', { channelId });
      if (!mounted.current || sequence.current !== request) return;
      setLoaded({ channelId, proposals: result });
      setFailure(null);
    } catch (reason) {
      if (!mounted.current || sequence.current !== request) return;
      setFailure({ channelId, error: toError(reason) });
    }
  }, [channelId]);

  useEffect(() => {
    mounted.current = true;
    // The first read starts after the commit, not inside the effect body (strict-mode safe).
    const timer = setTimeout(() => { void fetchList(); }, 0);
    return () => {
      mounted.current = false;
      clearTimeout(timer);
    };
  }, [fetchList]);

  useEffect(() => subscribeVotesChanged((changed) => {
    if (changed === channelId) void fetchList();
  }), [channelId, fetchList]);

  useEffect(() => {
    if (channelId === null) return undefined;
    const onStream = typeof window !== 'undefined' ? window.arena?.onStream : undefined;
    if (!onStream) return undefined;
    return onStream('stream:channel-message', (payload: StreamChannelMessagePayload) => {
      if (payload.message.channelId === channelId) void fetchList();
    });
  }, [channelId, fetchList]);

  const dismiss = useCallback(async (proposalId: string): Promise<void> => {
    if (channelId === null) return;
    try {
      await invoke('vote:dismissProposal', { proposalId });
    } catch (error) {
      // Already opened or dismissed elsewhere: read the list again so a stale
      // proposal does not linger next to the error the caller shows.
      if (mounted.current) void fetchList();
      throw error;
    }
    if (!mounted.current) return;
    setLoaded((prev) => prev !== null && prev.channelId === channelId
      ? { ...prev, proposals: prev.proposals.filter((proposal) => proposal.id !== proposalId) }
      : prev);
    void fetchList();
  }, [channelId, fetchList]);

  return {
    proposals: loaded !== null && loaded.channelId === channelId ? loaded.proposals : null,
    error: failure !== null && failure.channelId === channelId ? failure.error : null,
    dismiss,
  };
}
