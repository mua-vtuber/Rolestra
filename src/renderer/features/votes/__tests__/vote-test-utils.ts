import { vi } from 'vitest';

import type { ChatVote, ChatVoteParticipant, ChatVoteProposal } from '../../../../shared/chat-vote-types';

/** Test-only vote builders and an IPC bridge stub for the vote panel tests. */

// jsdom has no ResizeObserver; the Radix radio group of the ballot form measures with it.
if (typeof globalThis.ResizeObserver === 'undefined') {
  (globalThis as { ResizeObserver: unknown }).ResizeObserver = class {
    observe(): void { /* jsdom lays nothing out */ }
    unobserve(): void { /* jsdom lays nothing out */ }
    disconnect(): void { /* jsdom lays nothing out */ }
  };
}

export function participant(
  providerId: string, displayName: string, overrides: Partial<ChatVoteParticipant> = {},
): ChatVoteParticipant {
  return {
    providerId, displayName, status: 'submitted', opinion: `${displayName} reason`, vote: 'agree',
    error: null, errorCause: null, errorDetail: null, ...overrides,
  };
}

/** A completed vote of four AIs (agree, oppose, abstain, failed) the user only watched. */
export function voteFor(questionId: string, overrides: Partial<ChatVote> = {}): ChatVote {
  return {
    id: `vote-${questionId}`, questionId, channelId: 'room-a', question: `Question ${questionId}`,
    questionDetail: null, status: 'completed', createdAt: 1, completedAt: 2, resultMessageId: null,
    participants: [
      participant('ai-1', 'Alpha', { vote: 'agree', opinion: 'Ship it' }),
      participant('ai-2', 'Beta', { vote: 'oppose', opinion: 'Wait for QA' }),
      participant('ai-3', 'Gamma', { vote: 'abstain', opinion: 'Need more data' }),
      participant('ai-4', 'Delta', { status: 'failed', vote: null, opinion: null, error: 'timeout' }),
    ],
    userBallot: null,
    counts: { agree: 1, oppose: 1, abstain: 1, pending: 0, failed: 1, skipped: 0, total: 4 },
    ...overrides,
  };
}

/** AIs all answered and the user's joined ballot is still waiting. */
export function awaitingUser(questionId: string, overrides: Partial<ChatVote> = {}): ChatVote {
  return voteFor(questionId, {
    status: 'running', completedAt: null,
    userBallot: { status: 'pending', vote: null, reason: null },
    counts: { agree: 1, oppose: 1, abstain: 1, pending: 1, failed: 1, skipped: 0, total: 5 },
    ...overrides,
  });
}

/** AIs still answering; the first one has answered. */
export function aiRunning(questionId: string, overrides: Partial<ChatVote> = {}): ChatVote {
  const base = voteFor(questionId);
  return {
    ...base, status: 'running', completedAt: null,
    participants: base.participants.map((entry, index) => index === 0 ? entry
      : { ...entry, status: 'pending', vote: null, opinion: null, error: null }),
    counts: { agree: 1, oppose: 0, abstain: 0, pending: 3, failed: 0, skipped: 0, total: 4 },
    ...overrides,
  };
}

export function proposalFor(id: string, overrides: Partial<ChatVoteProposal> = {}): ChatVoteProposal {
  return { id, channelId: 'room-a', proposerName: 'Alpha', question: `Proposal ${id}?`, createdAt: 1, ...overrides };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

type Handler = (data: Record<string, unknown>) => unknown;

/** Stubs `window.arena`; unhandled channels fail loudly so a test never reads a silent default. */
export function stubVoteBridge(handlers: Record<string, Handler>) {
  const streamListeners = new Set<(payload: unknown) => void>();
  const invoke = vi.fn(async (channel: string, data: Record<string, unknown>) => {
    const handler = handlers[channel];
    if (!handler) throw new Error(`Unexpected IPC ${channel}`);
    return { result: await handler(data) };
  });
  const onStream = (type: string, listener: (payload: unknown) => void) => {
    if (type !== 'stream:channel-message') return () => {};
    streamListeners.add(listener);
    return () => { streamListeners.delete(listener); };
  };
  (window as unknown as { arena: unknown }).arena = { platform: 'linux', invoke, onStream };
  const emitMessage = (channelId: string): void => {
    for (const listener of streamListeners) listener({ message: { channelId } });
  };
  return { invoke, emitMessage };
}

export function callsOf(invoke: ReturnType<typeof vi.fn>, channel: string): unknown[][] {
  return invoke.mock.calls.filter(([name]) => name === channel);
}
