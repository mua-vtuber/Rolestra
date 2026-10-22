// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OpenVoteDialog } from '../OpenVoteDialog';
import { i18next } from '../../../i18n';
import { subscribeVotesChanged } from '../../../hooks/vote-invalidation-bus';
import {
  CHAT_VOTE_QUESTION_MAX_CHARS, voteOpenRejectedMessage, type ChatVote, type ChatVoteOpenRejection,
} from '../../../../shared/chat-vote-types';
import { callsOf, deferred, stubVoteBridge, voteFor } from './vote-test-utils';

function show(onOpenChange = vi.fn(), proposal: { id: string; proposerName: string; question: string } | null = null) {
  render(<OpenVoteDialog open channelId="room-a" onOpenChange={onOpenChange} proposal={proposal} />);
  return onOpenChange;
}

function question(): HTMLTextAreaElement {
  return screen.getByTestId('open-vote-question') as HTMLTextAreaElement;
}

function submitButton(): HTMLButtonElement {
  return screen.getByTestId('open-vote-submit') as HTMLButtonElement;
}

beforeEach(() => { void i18next.changeLanguage('en'); });
afterEach(() => { cleanup(); delete (window as { arena?: unknown }).arena; });

describe('OpenVoteDialog', () => {
  it('starts empty with taking part off and the start button disabled', () => {
    stubVoteBridge({});
    show();
    expect(question().value).toBe('');
    expect((screen.getByTestId('open-vote-participate') as HTMLInputElement).checked).toBe(false);
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByTestId('open-vote-count').textContent).toBe(`0 / ${CHAT_VOTE_QUESTION_MAX_CHARS}`);
    expect(screen.queryByTestId('open-vote-from-proposal')).toBeNull();
  });

  it('keeps a blank question disabled and counts trimmed characters', () => {
    stubVoteBridge({});
    show();
    fireEvent.change(question(), { target: { value: '   ' } });
    expect(submitButton().disabled).toBe(true);
    fireEvent.change(question(), { target: { value: '  Ship it?  ' } });
    expect(screen.getByTestId('open-vote-count').textContent).toBe(`8 / ${CHAT_VOTE_QUESTION_MAX_CHARS}`);
    expect(submitButton().disabled).toBe(false);
  });

  it('blocks an over-long question and says to shorten it instead of cutting it', () => {
    stubVoteBridge({});
    show();
    fireEvent.change(question(), { target: { value: 'x'.repeat(CHAT_VOTE_QUESTION_MAX_CHARS + 1) } });
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByTestId('open-vote-too-long').textContent)
      .toBe(`The question can be at most ${CHAT_VOTE_QUESTION_MAX_CHARS} characters. Please shorten it.`);
    expect(question().value).toHaveLength(CHAT_VOTE_QUESTION_MAX_CHARS + 1);
  });

  it('fills the question from a proposal and names the proposer', () => {
    stubVoteBridge({});
    show(vi.fn(), { id: 'p-1', proposerName: 'Alpha', question: 'Should we adopt plan B?' });
    expect(question().value).toBe('Should we adopt plan B?');
    expect(screen.getByTestId('open-vote-from-proposal').textContent).toBe("Alpha's proposal");
    expect(submitButton().disabled).toBe(false);
  });

  it('opens once with the trimmed question and taking part, closes and tells the panel', async () => {
    const pending = deferred<ChatVote>();
    const { invoke } = stubVoteBridge({ 'vote:open': () => pending.promise });
    const changed = vi.fn();
    const off = subscribeVotesChanged(changed);
    const onOpenChange = show();
    fireEvent.change(question(), { target: { value: '  Adopt plan B?  ' } });
    fireEvent.click(screen.getByTestId('open-vote-participate'));
    fireEvent.click(submitButton());
    fireEvent.click(submitButton());
    expect(callsOf(invoke, 'vote:open')).toEqual([['vote:open', {
      channelId: 'room-a', question: 'Adopt plan B?', participate: true, proposalId: null,
    }]]);
    expect(submitButton().textContent).toBe('Starting...');
    await act(async () => { pending.resolve(voteFor('q-1')); await pending.promise; });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(changed).toHaveBeenCalledWith('room-a');
    off();
  });

  it.each([
    ['vote_running', 'A new vote can open once the running vote in this room ends.'],
    ['no_participants', 'There is no AI in this room.'],
    ['proposal_closed', 'This proposal was already handled.'],
    ['user_name_in_use', 'Your name is the same as an AI name in this room, so the vote cannot open. Change your name in Settings › General.'],
    ['user_name_invalid', 'Your saved name breaks the name rule, so the vote cannot open. Save your name again in Settings › General.'],
  ] as [ChatVoteOpenRejection, string][])('reads the %s refusal as its sentence and keeps the input', async (code, text) => {
    stubVoteBridge({ 'vote:open': () => {
      throw new Error(`Error invoking remote method 'vote:open': Error: ${voteOpenRejectedMessage(code)}`);
    } });
    const changed = vi.fn();
    const off = subscribeVotesChanged(changed);
    const onOpenChange = show(vi.fn(), { id: 'p-1', proposerName: 'Alpha', question: 'Adopt?' });
    fireEvent.click(submitButton());
    expect((await screen.findByTestId('open-vote-error')).textContent).toBe(text);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(question().value).toBe('Adopt?');
    expect(submitButton().disabled).toBe(false);
    expect(changed).toHaveBeenCalledTimes(code === 'proposal_closed' ? 1 : 0);
    off();
  });

  it('shows the generic text for any other failure', async () => {
    stubVoteBridge({ 'vote:open': () => { throw new Error('disk full'); } });
    show();
    fireEvent.change(question(), { target: { value: 'Adopt?' } });
    fireEvent.click(submitButton());
    await waitFor(() => expect(screen.getByTestId('open-vote-error').textContent).toBe('Could not open the vote.'));
  });
});
