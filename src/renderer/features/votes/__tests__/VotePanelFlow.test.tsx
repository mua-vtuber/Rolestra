// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { VotePanel } from '../VotePanel';
import { i18next } from '../../../i18n';
import { notifyVotesChanged } from '../../../hooks/vote-invalidation-bus';
import { VOTE_POLL_INTERVAL_MS } from '../../../hooks/use-room-votes';
import { ThemeProvider } from '../../../theme/theme-provider';
import type { ChatVote } from '../../../../shared/chat-vote-types';
import {
  aiRunning, awaitingUser, callsOf, deferred, proposalFor, stubVoteBridge, voteFor,
} from './vote-test-utils';

function panel(channelId: string, readOnly = false) {
  return <ThemeProvider><VotePanel channelId={channelId} readOnly={readOnly} /></ThemeProvider>;
}

async function waitPolls(count: number): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, VOTE_POLL_INTERVAL_MS * count + 150)); });
}

beforeEach(() => { void i18next.changeLanguage('en'); });
afterEach(() => { cleanup(); delete (window as { arena?: unknown }).arena; });

describe('VotePanel actions', () => {
  it('sends a completed result once and keeps the sent state', async () => {
    const pending = deferred<ChatVote>();
    const { invoke } = stubVoteBridge({
      'vote:list': () => [voteFor('q-1')], 'vote:listProposals': () => [], 'vote:sendResult': () => pending.promise,
    });
    render(panel('room-a'));
    const button = await screen.findByTestId('vote-send-result');
    expect(button.textContent).toBe('Send result');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(callsOf(invoke, 'vote:sendResult')).toEqual([['vote:sendResult', { questionId: 'q-1' }]]);
    expect(button.textContent).toBe('Sending…');
    await act(async () => { pending.resolve(voteFor('q-1', { resultMessageId: 'm-1' })); await pending.promise; });
    expect(screen.getByTestId('vote-send-result').textContent).toBe('Sent');
    expect((screen.getByTestId('vote-send-result') as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps a failed send retryable with the generic error', async () => {
    let attempts = 0;
    stubVoteBridge({
      'vote:list': () => [voteFor('q-1')], 'vote:listProposals': () => [],
      'vote:sendResult': () => {
        if (++attempts === 1) throw new Error('private backend detail');
        return voteFor('q-1', { resultMessageId: 'm-1' });
      },
    });
    render(panel('room-a'));
    fireEvent.click(await screen.findByTestId('vote-send-result'));
    expect((await screen.findByTestId('vote-action-error')).textContent)
      .toBe('Could not send the vote result. Please try again.');
    fireEvent.click(screen.getByTestId('vote-send-result'));
    await waitFor(() => expect(screen.getByTestId('vote-send-result').textContent).toBe('Sent'));
    expect(screen.queryByTestId('vote-action-error')).toBeNull();
  });

  it('restarts an interrupted vote once, keeping my waiting ballot, and shows a failure', async () => {
    const pending = deferred<ChatVote>();
    let fail = true;
    const interrupted = awaitingUser('q-1', { status: 'interrupted' });
    const { invoke } = stubVoteBridge({
      'vote:list': () => [interrupted], 'vote:listProposals': () => [],
      'vote:restart': () => {
        if (fail) { fail = false; throw new Error('busy'); }
        return pending.promise;
      },
      'vote:get': () => aiRunning('q-1', { id: 'vote-new', userBallot: interrupted.userBallot }),
    });
    render(panel('room-a'));
    fireEvent.click(await screen.findByTestId('vote-restart'));
    expect((await screen.findByTestId('vote-action-error')).textContent)
      .toBe('Could not start the vote again. Please try again.');
    const button = screen.getByTestId('vote-restart');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(callsOf(invoke, 'vote:restart')).toHaveLength(2);
    expect(button.textContent).toBe('Starting again...');
    await act(async () => {
      pending.resolve(aiRunning('q-1', { id: 'vote-new', userBallot: interrupted.userBallot }));
      await pending.promise;
    });
    const vote = screen.getByTestId('vote-item');
    expect(vote.dataset.phase).toBe('ai_running');
    expect(vote.dataset.voteId).toBe('vote-new');
    expect(within(vote).getByTestId('vote-ballot-form')).toBeTruthy();
    expect(screen.queryByTestId('vote-restart')).toBeNull();
  });

  it('says why a restart was refused instead of only asking to try again (QA M-1)', async () => {
    stubVoteBridge({
      'vote:list': () => [voteFor('q-1', { status: 'interrupted' })], 'vote:listProposals': () => [],
      'vote:restart': () => { throw new Error("Error invoking remote method 'vote:restart': Error: vote_open_rejected:vote_running"); },
    });
    render(panel('room-a'));
    fireEvent.click(await screen.findByTestId('vote-restart'));
    expect((await screen.findByTestId('vote-action-error')).textContent)
      .toBe(i18next.t('messenger.vote.openRejected.vote_running'));
    expect((screen.getByTestId('vote-restart') as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the record only in an archived room: no buttons, form or proposals', async () => {
    const { invoke } = stubVoteBridge({
      'vote:list': () => [voteFor('q-1'), voteFor('q-2', { status: 'interrupted' }), awaitingUser('q-3')],
    });
    render(panel('room-a', true));
    await screen.findByTestId('vote-list');
    expect(screen.queryByTestId('vote-send-result')).toBeNull();
    expect(screen.queryByTestId('vote-restart')).toBeNull();
    expect(screen.queryByTestId('vote-ballot-form')).toBeNull();
    expect(screen.queryByTestId('vote-proposals')).toBeNull();
    expect(callsOf(invoke, 'vote:listProposals')).toHaveLength(0);
  });
});

describe('VotePanel refresh', () => {
  it('polls only an ai_running vote and stops once it leaves that phase', async () => {
    let reads = 0;
    const { invoke } = stubVoteBridge({
      'vote:list': () => [aiRunning('q-run', { userBallot: { status: 'pending', vote: null, reason: null } }),
        voteFor('q-done')],
      'vote:listProposals': () => [],
      'vote:get': () => (++reads === 1
        ? aiRunning('q-run', { userBallot: { status: 'pending', vote: null, reason: null } })
        : awaitingUser('q-run')),
    });
    render(panel('room-a'));
    await screen.findByTestId('vote-list');
    await waitFor(() => expect(screen.getAllByTestId('vote-item')[0]?.dataset.phase).toBe('awaiting_user'),
      { timeout: VOTE_POLL_INTERVAL_MS * 4 });
    expect(callsOf(invoke, 'vote:get').every(([, data]) => (data as { questionId: string }).questionId === 'q-run'))
      .toBe(true);
    const settled = callsOf(invoke, 'vote:get').length;
    await waitPolls(2);
    expect(callsOf(invoke, 'vote:get')).toHaveLength(settled);
  });

  it('does not poll awaiting_user, completed or interrupted votes', async () => {
    const { invoke } = stubVoteBridge({
      'vote:list': () => [awaitingUser('q-1'), voteFor('q-2'), voteFor('q-3', { status: 'interrupted' })],
      'vote:listProposals': () => [],
    });
    render(panel('room-a'));
    await screen.findByTestId('vote-list');
    await waitPolls(1);
    expect(callsOf(invoke, 'vote:get')).toHaveLength(0);
  });

  it('reads the list again when the vote bus names the room, and only that room', async () => {
    const { invoke } = stubVoteBridge({ 'vote:list': () => [], 'vote:listProposals': () => [] });
    render(panel('room-a'));
    await screen.findByTestId('vote-panel-empty');
    act(() => { notifyVotesChanged('room-b'); });
    expect(callsOf(invoke, 'vote:list')).toHaveLength(1);
    act(() => { notifyVotesChanged('room-a'); });
    await waitFor(() => expect(callsOf(invoke, 'vote:list')).toHaveLength(2));
  });

  it('never shows the previous room votes, late list answers or late action results after a switch', async () => {
    const lateList = deferred<ChatVote[]>();
    const lateSend = deferred<ChatVote>();
    const { invoke } = stubVoteBridge({
      'vote:list': (data) => data.channelId === 'room-a' ? [voteFor('q-a', { question: 'Room A question' })]
        : lateList.promise,
      'vote:listProposals': () => [],
      'vote:sendResult': () => lateSend.promise,
    });
    const view = render(panel('room-a'));
    fireEvent.click(await screen.findByTestId('vote-send-result'));
    view.rerender(panel('room-b'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('vote:list', { channelId: 'room-b' }));
    expect(screen.queryByText('Room A question')).toBeNull();
    expect(screen.getByTestId('vote-panel-loading')).toBeTruthy();
    await act(async () => { lateSend.resolve(voteFor('q-a', { resultMessageId: 'm-1' })); await lateSend.promise; });
    expect(screen.queryByTestId('vote-item')).toBeNull();
    await act(async () => {
      lateList.resolve([voteFor('q-b', { channelId: 'room-b', question: 'Room B question' })]);
      await lateList.promise;
    });
    expect(screen.getByTestId('vote-question').textContent).toBe('Room B question');
    expect(screen.queryByText('Room A question')).toBeNull();
  });
});

describe('VotePanel proposals', () => {
  it('lists proposals, opens one in the filled dialog and drops it once opened', async () => {
    let proposals = [proposalFor('p-2', { proposerName: 'Beta', question: 'Should we adopt plan B?' }),
      proposalFor('p-1')];
    const { invoke } = stubVoteBridge({
      'vote:list': () => [], 'vote:listProposals': () => proposals,
      'vote:open': (data) => {
        proposals = proposals.filter((entry) => entry.id !== data.proposalId);
        return awaitingUser('q-new', { question: data.question as string });
      },
    });
    render(panel('room-a'));
    const entries = await screen.findAllByTestId('vote-proposal');
    expect(entries.map((entry) => entry.dataset.proposalId)).toEqual(['p-2', 'p-1']);
    expect(entries[0]?.textContent).toContain("Beta's proposal");
    fireEvent.click(within(entries[0]!).getByTestId('vote-proposal-open'));
    const dialog = await screen.findByTestId('open-vote-dialog');
    expect(dialog.dataset.proposalId).toBe('p-2');
    expect((within(dialog).getByTestId('open-vote-question') as HTMLTextAreaElement).value)
      .toBe('Should we adopt plan B?');
    expect(within(dialog).getByTestId('open-vote-from-proposal').textContent).toBe("Beta's proposal");
    fireEvent.click(within(dialog).getByTestId('open-vote-submit'));
    await waitFor(() => expect(screen.queryByTestId('open-vote-dialog')).toBeNull());
    expect(callsOf(invoke, 'vote:open')).toEqual([['vote:open', {
      channelId: 'room-a', question: 'Should we adopt plan B?', participate: false, proposalId: 'p-2',
    }]]);
    await waitFor(() => expect(screen.getAllByTestId('vote-proposal').map((entry) => entry.dataset.proposalId))
      .toEqual(['p-1']));
  });

  it('dismisses a proposal, keeps it with an error when dismissing fails', async () => {
    let proposals = [proposalFor('p-1')];
    let fail = true;
    const { invoke } = stubVoteBridge({
      'vote:list': () => [], 'vote:listProposals': () => proposals,
      'vote:dismissProposal': (data) => {
        if (fail) { fail = false; throw new Error('locked'); }
        proposals = [];
        return { proposalId: data.proposalId };
      },
    });
    render(panel('room-a'));
    fireEvent.click(await screen.findByTestId('vote-proposal-dismiss'));
    expect((await screen.findByTestId('vote-proposal-error')).textContent)
      .toBe('Could not dismiss the proposal. Please try again.');
    fireEvent.click(screen.getByTestId('vote-proposal-dismiss'));
    await waitFor(() => expect(screen.queryByTestId('vote-proposals')).toBeNull());
    expect(callsOf(invoke, 'vote:dismissProposal')).toEqual([
      ['vote:dismissProposal', { proposalId: 'p-1' }], ['vote:dismissProposal', { proposalId: 'p-1' }],
    ]);
  });

  it('reads proposals again on a message of the same room only', async () => {
    const { invoke, emitMessage } = stubVoteBridge({ 'vote:list': () => [], 'vote:listProposals': () => [] });
    render(panel('room-a'));
    await screen.findByTestId('vote-panel-empty');
    await waitFor(() => expect(callsOf(invoke, 'vote:listProposals')).toHaveLength(1));
    act(() => { emitMessage('room-b'); });
    expect(callsOf(invoke, 'vote:listProposals')).toHaveLength(1);
    act(() => { emitMessage('room-a'); });
    await waitFor(() => expect(callsOf(invoke, 'vote:listProposals')).toHaveLength(2));
  });

  it('shows a failed proposal read with its cause', async () => {
    stubVoteBridge({ 'vote:list': () => [], 'vote:listProposals': () => { throw new Error('proposal table missing'); } });
    render(panel('room-a'));
    expect((await screen.findByTestId('vote-proposals-error')).textContent).toContain('proposal table missing');
  });
});
