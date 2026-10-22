/**
 * `useRoomVotes` — the votes of one chat room for the vote panel (spec
 * 2026-10-21 unified-vote 8-3, 8-4).
 *
 * - Reads `vote:list` when the room is shown and whenever the vote bus names
 *   this room (a vote opened from a menu or a proposal).
 * - While a vote is in the `ai_running` phase it reads only that vote with
 *   `vote:get` every `VOTE_POLL_INTERVAL_MS`. A room has at most one running
 *   vote, and `awaiting_user` has no AI activity, so nothing else is polled.
 * - `perform` runs one vote action and puts the returned vote in place. A
 *   failure is thrown to the caller, which shows it.
 *
 * Every result is kept with the room it belongs to: a list, poll or action
 * answer for another room is dropped, so switching rooms never mixes votes.
 * A failed read is reported as `error`, never as an empty list.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { chatVotePhase, type ChatVote, type ChatVoteValue } from '../../shared/chat-vote-types';
import { invoke } from '../ipc/invoke';
import { subscribeVotesChanged } from './vote-invalidation-bus';

/** How often a vote whose AIs are still answering is read again. */
export const VOTE_POLL_INTERVAL_MS = 1000;

export type VoteAction =
  | { kind: 'restart' }
  | { kind: 'sendResult' }
  | { kind: 'skipBallot' }
  | { kind: 'submitBallot'; vote: ChatVoteValue; reason: string | null };

export interface UseRoomVotesResult {
  /** Newest first; null until this room's list has arrived (loading, or failed — see `error`). */
  votes: ChatVote[] | null;
  error: Error | null;
  perform: (questionId: string, action: VoteAction) => Promise<void>;
}

function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

async function invokeAction(questionId: string, action: VoteAction): Promise<ChatVote> {
  switch (action.kind) {
    case 'restart': return (await invoke('vote:restart', { questionId })).result;
    case 'sendResult': return (await invoke('vote:sendResult', { questionId })).result;
    case 'skipBallot': return (await invoke('vote:skipBallot', { questionId })).result;
    case 'submitBallot':
      return (await invoke('vote:submitBallot', { questionId, vote: action.vote, reason: action.reason })).result;
  }
}

export function useRoomVotes(channelId: string | null): UseRoomVotesResult {
  const [loaded, setLoaded] = useState<{ channelId: string; votes: ChatVote[] } | null>(null);
  const [failure, setFailure] = useState<{ channelId: string; error: Error } | null>(null);
  const mounted = useRef(true);
  const sequence = useRef(0);

  const fetchList = useCallback(async (): Promise<void> => {
    const request = ++sequence.current;
    if (channelId === null) return;
    try {
      const { result } = await invoke('vote:list', { channelId });
      if (!mounted.current || sequence.current !== request) return;
      setLoaded({ channelId, votes: result });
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

  /** Puts a vote answer in place, only into the list of the room it belongs to. */
  const applyVote = useCallback((vote: ChatVote): void => {
    setLoaded((prev) => prev !== null && prev.channelId === vote.channelId
      ? { ...prev, votes: prev.votes.map((entry) => entry.questionId === vote.questionId ? vote : entry) }
      : prev);
  }, []);

  const votes = loaded !== null && loaded.channelId === channelId ? loaded.votes : null;
  const runningQuestionId = votes?.find((vote) => chatVotePhase(vote) === 'ai_running')?.questionId ?? null;

  useEffect(() => {
    if (runningQuestionId === null || channelId === null) return undefined;
    let active = true;
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      invoke('vote:get', { questionId: runningQuestionId }).then(
        ({ result }) => {
          if (!active) return;
          setFailure(null);
          // The vote row is gone (its room was deleted meanwhile): read the list again.
          if (result === null) void fetchList();
          else applyVote(result);
        },
        (reason: unknown) => {
          if (active) setFailure({ channelId, error: toError(reason) });
        },
      ).finally(() => { busy = false; });
    }, VOTE_POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [runningQuestionId, channelId, applyVote, fetchList]);

  const perform = useCallback(async (questionId: string, action: VoteAction): Promise<void> => {
    const result = await invokeAction(questionId, action);
    if (mounted.current) applyVote(result);
  }, [applyVote]);

  return {
    votes,
    error: failure !== null && failure.channelId === channelId ? failure.error : null,
    perform,
  };
}
