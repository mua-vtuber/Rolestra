/**
 * Room votes, spec 2026-10-21 unified-vote 12-4 items 4 and 5, through the
 * real Electron app and the offline fake model (`support/fake-provider.ts`):
 * - an AI's `[##question]` in a public message shows as a proposal; "open as
 *   a vote" fills the dialog and the opened proposal leaves the list; a
 *   dismissed proposal is gone for good;
 * - a vote waiting only for my ballot stays waiting across a restart; a vote
 *   whose AIs were still answering reads "interrupted" after a restart, and
 *   starting it again keeps the ballot I already cast.
 * The joined/watched vote flow and ballot secrecy live in
 * `chat-first-flow.spec.ts`.
 */
import { expect, test } from '@playwright/test';
import { rm } from 'node:fs/promises';

import { E2E_PROPOSALS, startFakeProvider, type FakeProvider } from './support/fake-provider';
import {
  invokeInApp, launchIsolatedApp, restartIsolatedApp, sendMessage, type IsolatedApp,
} from './support/isolated-app';
import { addLocalAi } from './support/local-ai';
import {
  createRoom, expectDefaultRoomOpened, openRoomInfo, openVoteFromMenu, voteItem,
} from './support/messenger-ui';

const TEST_TIMEOUT_MS = 150_000;
const ROUND_TIMEOUT_MS = 20_000;

async function withApp(run: (isolated: IsolatedApp, fake: FakeProvider) => Promise<void>): Promise<void> {
  const fake = await startFakeProvider();
  let isolated: IsolatedApp | null = null;
  try {
    isolated = await launchIsolatedApp({ ollamaHost: fake.baseUrl });
    await run(isolated, fake);
  } finally {
    if (isolated) await isolated.app.close().catch(() => {});
    await fake.close();
    if (isolated) await rm(isolated.tempRoot, { recursive: true, force: true });
  }
}

test('an AI proposal opens as a filled vote and a dismissed one stays gone', async ({}, testInfo) => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withApp(async (isolated, fake) => {
    const page = await isolated.app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const proposer = await addLocalAi(page, fake, 'Proposer', 'e2e-propose');
    await page.reload();
    await expectDefaultRoomOpened(page);
    const roomId = await createRoom(page, 'Proposal room', [proposer.id]);
    await openRoomInfo(page);

    await sendMessage(page, 'What should we decide?');
    const proposals = page.getByTestId('vote-proposal');
    await expect(proposals).toHaveCount(2, { timeout: ROUND_TIMEOUT_MS });
    await expect(page.getByTestId('vote-proposal-question')).toHaveText([...E2E_PROPOSALS].reverse());
    await page.screenshot({ path: testInfo.outputPath('vote-proposals.png'), fullPage: true });

    const planB = proposals.filter({ hasText: E2E_PROPOSALS[0] });
    await expect(planB).toContainText('Proposer');
    await planB.getByTestId('vote-proposal-open').click();
    const dialog = page.getByTestId('open-vote-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('open-vote-question')).toHaveValue(E2E_PROPOSALS[0]);
    await expect(page.getByTestId('open-vote-from-proposal')).toContainText('Proposer');
    await page.getByTestId('open-vote-submit').click();
    await expect(dialog).toBeHidden();
    await expect(proposals).toHaveCount(1);
    await expect(page.getByTestId('vote-proposal-question')).toHaveText([E2E_PROPOSALS[1]]);
    const { result: votes } = await invokeInApp(page, 'vote:list', { channelId: roomId });
    expect(votes.map((vote) => vote.question)).toEqual([E2E_PROPOSALS[0]]);
    await expect(voteItem(page, votes[0]!.questionId)).toHaveAttribute('data-phase', 'completed',
      { timeout: ROUND_TIMEOUT_MS });

    await proposals.getByTestId('vote-proposal-dismiss').click();
    await expect(page.getByTestId('vote-proposals')).toHaveCount(0);
    expect((await invokeInApp(page, 'vote:listProposals', { channelId: roomId })).result).toEqual([]);
    await page.reload();
    await expect(page.getByTestId('thread')).toHaveAttribute('data-channel-id', roomId);
    await openRoomInfo(page);
    await expect(page.getByTestId('vote-item')).toHaveCount(1);
    await expect(page.getByTestId('vote-proposals')).toHaveCount(0);
  });
});

test('my waiting ballot survives a restart, and an interrupted vote restarts with my ballot kept', async ({}, testInfo) => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withApp(async (isolated, fake) => {
    let page = await isolated.app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const agree = await addLocalAi(page, fake, 'Steady Agree', 'e2e-vote-agree');
    const slow = await addLocalAi(page, fake, 'Slow Oppose', 'e2e-vote-oppose');
    await page.reload();
    await expectDefaultRoomOpened(page);
    const roomId = await createRoom(page, 'Restart vote room', [agree.id, slow.id]);
    await openRoomInfo(page);

    // A vote waiting only for my ballot is still waiting after a restart.
    const waitingId = await openVoteFromMenu(page, roomId, 'Keep waiting for me?', true);
    await expect(voteItem(page, waitingId)).toHaveAttribute('data-phase', 'awaiting_user', { timeout: ROUND_TIMEOUT_MS });
    page = await restartIsolatedApp(isolated);
    await expect(page.getByTestId('thread')).toHaveAttribute('data-channel-id', roomId);
    await openRoomInfo(page);
    const waiting = voteItem(page, waitingId);
    await expect(waiting).toHaveAttribute('data-phase', 'awaiting_user');
    await waiting.getByTestId('vote-ballot-choice-agree').click();
    await waiting.getByTestId('vote-ballot-submit').click();
    await expect(waiting).toHaveAttribute('data-phase', 'completed');

    // A vote whose AI is still answering reads interrupted after a restart.
    const release = fake.hold('e2e-vote-oppose');
    let released = false;
    try {
      const runningId = await openVoteFromMenu(page, roomId, 'Interrupt me?', true);
      const running = voteItem(page, runningId);
      await expect(running).toHaveAttribute('data-phase', 'ai_running');
      await running.getByTestId('vote-ballot-choice-abstain').click();
      await running.getByTestId('vote-ballot-reason').fill('Kept across the restart');
      await running.getByTestId('vote-ballot-submit').click();
      await expect(running.getByTestId('vote-user-row')).toHaveAttribute('data-status', 'submitted');
      await expect(running).toHaveAttribute('data-phase', 'ai_running');
      const { result: before } = await invokeInApp(page, 'vote:get', { questionId: runningId });

      page = await restartIsolatedApp(isolated);
      release();
      released = true;
      await openRoomInfo(page);
      const interrupted = voteItem(page, runningId);
      await expect(interrupted).toHaveAttribute('data-phase', 'interrupted');
      await expect(interrupted.getByTestId('vote-user-row')).toContainText('Kept across the restart');
      await page.screenshot({ path: testInfo.outputPath('vote-interrupted.png'), fullPage: true });
      await interrupted.getByTestId('vote-restart').click();
      await expect(interrupted).toHaveAttribute('data-phase', 'completed', { timeout: ROUND_TIMEOUT_MS });
      const { result: after } = await invokeInApp(page, 'vote:get', { questionId: runningId });
      expect(after?.id).not.toBe(before?.id);
      expect(after?.questionId).toBe(runningId);
      expect(after?.userBallot).toEqual({ status: 'submitted', vote: 'abstain', reason: 'Kept across the restart' });
      expect(after?.participants.map(({ status, vote }) => ({ status, vote }))).toEqual([
        { status: 'submitted', vote: 'agree' }, { status: 'submitted', vote: 'oppose' },
      ]);
      expect(after?.counts).toEqual({ agree: 1, oppose: 1, abstain: 1, pending: 0, failed: 0, skipped: 0, total: 3 });
    } finally {
      if (!released) release();
    }
  });
});
