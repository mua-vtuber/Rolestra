// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { VotePanel } from '../VotePanel';
import { i18next } from '../../../i18n';
import { ThemeProvider } from '../../../theme/theme-provider';
import { useUserProfileStore } from '../../../stores/user-profile-store';
import { voteBallotRejectedMessage, type ChatVote } from '../../../../shared/chat-vote-types';
import {
  aiRunning, awaitingUser, callsOf, deferred, participant, stubVoteBridge, voteFor,
} from './vote-test-utils';

function show(readOnly = false, channelId = 'room-a') {
  return render(<ThemeProvider><VotePanel channelId={channelId} readOnly={readOnly} /></ThemeProvider>);
}

function item(questionId: string): HTMLElement {
  const found = screen.getAllByTestId('vote-item').find((entry) => entry.dataset.questionId === questionId);
  if (!found) throw new Error(`Missing vote ${questionId}`);
  return found;
}

function countsText(questionId: string): string {
  return within(item(questionId)).getByTestId('vote-counts').textContent ?? '';
}

beforeEach(() => {
  void i18next.changeLanguage('en');
  useUserProfileStore.setState({ state: { nickname: 'Mina', modelName: 'Mina' }, error: null, loading: false });
});
afterEach(() => {
  cleanup();
  delete (window as { arena?: unknown }).arena;
  useUserProfileStore.setState({ state: null, error: null, loading: false });
});

describe('VotePanel phases', () => {
  it('shows each phase in list order with its label', async () => {
    const votes = [
      aiRunning('q-run'), awaitingUser('q-wait'), voteFor('q-done'),
      voteFor('q-stop', { status: 'interrupted', completedAt: null }),
    ];
    stubVoteBridge({ 'vote:list': () => votes, 'vote:listProposals': () => [], 'vote:get': () => votes[0] });
    show();
    await screen.findByTestId('vote-list');
    expect(screen.getAllByTestId('vote-item').map((entry) => entry.dataset.phase))
      .toEqual(['ai_running', 'awaiting_user', 'completed', 'interrupted']);
    expect(within(item('q-run')).getByTestId('vote-phase').textContent).toBe('Voting in progress');
    expect(within(item('q-wait')).getByTestId('vote-phase').textContent).toBe('Waiting for my ballot');
    expect(within(item('q-done')).getByTestId('vote-phase').textContent).toBe('Voting complete');
    expect(within(item('q-stop')).getByTestId('vote-phase').textContent).toBe('Voting interrupted');
    expect(screen.getByTestId('vote-panel-count').textContent).toBe('4 votes');
  });

  it('shows an old card vote with its body and an untitled one with the untitled label', async () => {
    stubVoteBridge({
      'vote:list': () => [voteFor('q-old', { question: 'Old card', questionDetail: 'Card body' }),
        voteFor('q-blank', { question: '' })],
      'vote:listProposals': () => [],
    });
    show();
    await screen.findByTestId('vote-list');
    expect(within(item('q-old')).getByTestId('vote-question-detail').textContent).toBe('Card body');
    expect(within(item('q-blank')).getByTestId('vote-question').textContent).toBe('(Untitled)');
    expect(within(item('q-blank')).queryByTestId('vote-question-detail')).toBeNull();
  });

  it('shows the empty state and the archived empty state', async () => {
    stubVoteBridge({ 'vote:list': () => [], 'vote:listProposals': () => [] });
    const view = show();
    expect((await screen.findByTestId('vote-panel-empty')).textContent)
      .toBe("No votes yet. Open one with 'Open vote' in the room menu.");
    view.unmount();
    show(true);
    expect((await screen.findByTestId('vote-panel-empty')).textContent).toBe('No votes were held.');
  });

  it('shows a failed list read with its cause instead of an empty list', async () => {
    stubVoteBridge({ 'vote:list': () => { throw new Error('database is locked'); }, 'vote:listProposals': () => [] });
    show();
    expect((await screen.findByTestId('vote-panel-error')).textContent).toContain('database is locked');
    expect(screen.queryByTestId('vote-panel-empty')).toBeNull();
  });

  it('shows the loading line until the list arrives', async () => {
    const pending = deferred<ChatVote[]>();
    const { invoke } = stubVoteBridge({ 'vote:list': () => pending.promise, 'vote:listProposals': () => [] });
    show();
    expect(screen.getByTestId('vote-panel-loading')).toBeTruthy();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('vote:list', { channelId: 'room-a' }));
    expect(screen.getByTestId('vote-panel-loading')).toBeTruthy();
    await act(async () => { pending.resolve([]); await pending.promise; });
    await screen.findByTestId('vote-panel-empty');
    expect(screen.queryByTestId('vote-panel-loading')).toBeNull();
  });
});

describe('VotePanel hiding while my ballot waits (Q2)', () => {
  it('hides AI choices, reasons and agree/oppose/abstain counts while my ballot is pending', async () => {
    stubVoteBridge({ 'vote:list': () => [awaitingUser('q-wait')], 'vote:listProposals': () => [] });
    show();
    await screen.findByTestId('vote-list');
    const vote = item('q-wait');
    expect(vote.dataset.hidden).toBe('true');
    expect(within(vote).queryByText('Ship it')).toBeNull();
    expect(within(vote).queryByText('Wait for QA')).toBeNull();
    expect(within(vote).getAllByTestId('vote-participant-choice').map((entry) => entry.textContent))
      .toEqual(['Submitted', 'Submitted', 'Submitted', 'Failed']);
    expect(within(vote).getByText('Timed out')).toBeTruthy();
    expect(countsText('q-wait')).toBe('Submitted 3Pending 1Failed 1');
    expect(within(vote).getByTestId('vote-hidden-note').textContent)
      .toBe("Cast your ballot to see the AIs' choices and reasons.");
    expect(within(vote).getByTestId('vote-user-row').textContent).toContain('Not cast yet');
  });

  it('keeps hiding while AIs still answer in a joined vote, waiting AIs read as pending', async () => {
    const running = aiRunning('q-run', { userBallot: { status: 'pending', vote: null, reason: null } });
    stubVoteBridge({ 'vote:list': () => [running], 'vote:listProposals': () => [], 'vote:get': () => running });
    show();
    await screen.findByTestId('vote-list');
    expect(within(item('q-run')).getAllByTestId('vote-participant-choice').map((entry) => entry.textContent))
      .toEqual(['Submitted', 'Pending', 'Pending', 'Pending']);
    expect(countsText('q-run')).not.toContain('Agree');
  });

  it('shows everything once I submitted, with my row above the AIs', async () => {
    const done = voteFor('q-done', {
      userBallot: { status: 'submitted', vote: 'oppose', reason: 'Too risky' },
      counts: { agree: 1, oppose: 2, abstain: 1, pending: 0, failed: 1, skipped: 0, total: 5 },
    });
    stubVoteBridge({ 'vote:list': () => [done], 'vote:listProposals': () => [] });
    show();
    await screen.findByTestId('vote-list');
    const vote = item('q-done');
    expect(vote.dataset.hidden).toBe('false');
    expect(within(vote).getByText('Ship it')).toBeTruthy();
    expect(countsText('q-done')).toBe('Agree 1Oppose 2Abstain 1Pending 0Failed 1');
    const me = within(vote).getByTestId('vote-user-row');
    // My ballot row names me like the AI rows name them (spec 2026-10-22 user-nickname 8-1).
    expect(within(me).getByTestId('vote-user-name').textContent).toBe('Mina (me)');
    expect(me.textContent).toContain('Oppose');
    expect(me.textContent).toContain('Too risky');
    expect(me.compareDocumentPosition(within(vote).getAllByTestId('vote-participant')[0]!)
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(vote).queryByTestId('vote-hidden-note')).toBeNull();
  });

  it('shows everything and the no-ballot line once I skipped', async () => {
    const skipped = voteFor('q-skip', {
      userBallot: { status: 'skipped', vote: null, reason: null },
      counts: { agree: 1, oppose: 1, abstain: 1, pending: 0, failed: 1, skipped: 1, total: 5 },
    });
    stubVoteBridge({ 'vote:list': () => [skipped], 'vote:listProposals': () => [] });
    show();
    await screen.findByTestId('vote-list');
    expect(countsText('q-skip')).toContain('Agree 1');
    expect(countsText('q-skip')).toContain('No ballot from me');
    expect(within(item('q-skip')).getByTestId('vote-user-row').textContent).toContain('No ballot from me');
    expect(within(item('q-skip')).getByText('Ship it')).toBeTruthy();
  });

  it('never hides a watched vote and draws no user row or form for it', async () => {
    stubVoteBridge({ 'vote:list': () => [aiRunning('q-run')], 'vote:listProposals': () => [],
      'vote:get': () => aiRunning('q-run') });
    show();
    await screen.findByTestId('vote-list');
    const vote = item('q-run');
    expect(vote.dataset.hidden).toBe('false');
    expect(within(vote).getByText('Ship it')).toBeTruthy();
    expect(within(vote).getAllByTestId('vote-participant-choice')[0]?.textContent).toBe('Agree');
    expect(within(vote).queryByTestId('vote-user-row')).toBeNull();
    expect(within(vote).queryByTestId('vote-ballot-form')).toBeNull();
  });

  it('shows the failure cause of an AI even while hiding', async () => {
    const vote = awaitingUser('q-wait');
    vote.participants[3] = participant('ai-4', 'Delta', { status: 'failed', vote: null, opinion: null,
      error: 'provider_error', errorCause: 'service-busy', errorDetail: 'HTTP 503' });
    stubVoteBridge({ 'vote:list': () => [vote], 'vote:listProposals': () => [] });
    show();
    expect((await screen.findByTestId('vote-participant-cause')).textContent)
      .toBe('The AI service is overloaded right now. Wait a moment and send again. (Cause: HTTP 503)');
  });
});

describe('VotePanel my ballot', () => {
  it('submits a choice with a trimmed reason once and reveals the results', async () => {
    const pending = deferred<ChatVote>();
    const { invoke } = stubVoteBridge({
      'vote:list': () => [awaitingUser('q-wait')], 'vote:listProposals': () => [],
      'vote:submitBallot': () => pending.promise,
    });
    show();
    const form = await screen.findByTestId('vote-ballot-form');
    const submit = within(form).getByTestId('vote-ballot-submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(within(form).getByTestId('vote-ballot-choice-oppose'));
    fireEvent.change(within(form).getByTestId('vote-ballot-reason'), { target: { value: '  Too risky  ' } });
    expect(within(form).getByTestId('vote-ballot-reason-count').textContent).toBe('9 / 2000');
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(callsOf(invoke, 'vote:submitBallot'))
      .toEqual([['vote:submitBallot', { questionId: 'q-wait', vote: 'oppose', reason: 'Too risky' }]]);
    expect(submit.textContent).toBe('Casting...');
    await act(async () => {
      pending.resolve(voteFor('q-wait', { userBallot: { status: 'submitted', vote: 'oppose', reason: 'Too risky' },
        counts: { agree: 1, oppose: 2, abstain: 1, pending: 0, failed: 1, skipped: 0, total: 5 } }));
      await pending.promise;
    });
    expect(screen.queryByTestId('vote-ballot-form')).toBeNull();
    expect(item('q-wait').dataset.phase).toBe('completed');
    expect(within(item('q-wait')).getByText('Ship it')).toBeTruthy();
  });

  it('sends null for a blank reason and blocks a reason over the limit', async () => {
    const { invoke } = stubVoteBridge({
      'vote:list': () => [awaitingUser('q-wait')], 'vote:listProposals': () => [],
      'vote:submitBallot': () => voteFor('q-wait'),
    });
    show();
    const form = await screen.findByTestId('vote-ballot-form');
    fireEvent.click(within(form).getByTestId('vote-ballot-choice-abstain'));
    fireEvent.change(within(form).getByTestId('vote-ballot-reason'), { target: { value: 'x'.repeat(2001) } });
    expect((within(form).getByTestId('vote-ballot-submit') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(form).getByTestId('vote-ballot-reason'), { target: { value: '   ' } });
    fireEvent.click(within(form).getByTestId('vote-ballot-submit'));
    await waitFor(() => expect(callsOf(invoke, 'vote:submitBallot'))
      .toEqual([['vote:submitBallot', { questionId: 'q-wait', vote: 'abstain', reason: null }]]));
  });

  it('ends without my ballot', async () => {
    const { invoke } = stubVoteBridge({
      'vote:list': () => [awaitingUser('q-wait')], 'vote:listProposals': () => [],
      'vote:skipBallot': () => voteFor('q-wait', { userBallot: { status: 'skipped', vote: null, reason: null } }),
    });
    show();
    fireEvent.click(await screen.findByTestId('vote-ballot-skip'));
    await waitFor(() => expect(item('q-wait').dataset.phase).toBe('completed'));
    expect(callsOf(invoke, 'vote:skipBallot')).toEqual([['vote:skipBallot', { questionId: 'q-wait' }]]);
  });

  it('reads a ballot refusal code as its sentence and other failures as the generic error', async () => {
    let attempts = 0;
    stubVoteBridge({
      'vote:list': () => [awaitingUser('q-wait')], 'vote:listProposals': () => [],
      'vote:skipBallot': () => {
        attempts += 1;
        throw new Error(attempts === 1
          ? `Error invoking remote method 'vote:skipBallot': Error: ${voteBallotRejectedMessage('vote_not_running')}`
          : 'private backend detail');
      },
    });
    show();
    fireEvent.click(await screen.findByTestId('vote-ballot-skip'));
    expect((await screen.findByTestId('vote-ballot-error')).textContent).toBe('This vote is no longer running.');
    fireEvent.click(screen.getByTestId('vote-ballot-skip'));
    await waitFor(() => expect(screen.getByTestId('vote-ballot-error').textContent)
      .toBe('Could not record your ballot. Please try again.'));
  });

  it('draws no form for an interrupted vote whose ballot waits, and still hides', async () => {
    stubVoteBridge({
      'vote:list': () => [awaitingUser('q-stop', { status: 'interrupted' })], 'vote:listProposals': () => [],
    });
    show();
    await screen.findByTestId('vote-list');
    expect(screen.queryByTestId('vote-ballot-form')).toBeNull();
    expect(item('q-stop').dataset.hidden).toBe('true');
  });
});

describe('VotePanel — my name on my ballot row (spec 2026-10-22 user-nickname 8-1)', () => {
  const submitted = (): ChatVote => voteFor('q-mine', {
    userBallot: { status: 'submitted', vote: 'agree', reason: null },
    counts: { agree: 2, oppose: 1, abstain: 1, pending: 0, failed: 1, skipped: 0, total: 5 },
  });

  it('shows "User (me)" while no nickname is chosen and follows a saved name without reloading', async () => {
    useUserProfileStore.setState({ state: { nickname: null, modelName: 'User' }, error: null });
    stubVoteBridge({ 'vote:list': () => [submitted()], 'vote:listProposals': () => [] });
    show();
    await screen.findByTestId('vote-list');
    expect(screen.getByTestId('vote-user-name').textContent).toBe('User (me)');
    act(() => { useUserProfileStore.setState({ state: { nickname: 'Rin', modelName: 'Rin' } }); });
    expect(screen.getByTestId('vote-user-name').textContent).toBe('Rin (me)');
  });

  it('shows the read failure instead of a name when the nickname could not be read', async () => {
    useUserProfileStore.setState({ state: null, error: 'settings unreadable' });
    stubVoteBridge({ 'vote:list': () => [submitted()], 'vote:listProposals': () => [] });
    show();
    await screen.findByTestId('vote-list');
    const name = screen.getByTestId('vote-user-name');
    expect(name.textContent).toBe('Me (name failed to load)');
    expect(name.getAttribute('data-user-name-status')).toBe('failed');
  });
});
