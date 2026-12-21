/**
 * Participant / Spectator Mode E2E (spec `docs/specs/2026-12-10-participant-spectator-mode.md`
 * §7 scenarios 1, 2, 3, 4, 4-1, 5, 6) through the real Electron app and the
 * offline fake model (`support/fake-provider.ts`).
 */
import { expect, test, type Page } from '@playwright/test';
import { rm } from 'node:fs/promises';

import type { Message } from '../src/shared/message-types';
import {
  E2E_BUSY_MODEL,
  E2E_SPECTATOR_PUBLIC_TEXT,
  E2E_SPECTATOR_WHISPER_MODEL,
  E2E_USER_WHISPER_TEXT,
  E2E_WHISPER_REPLY_FAIL_MODEL,
  E2E_WHISPER_TEXT,
  startFakeProvider,
  type CapturedChatRequest,
  type FakeProvider,
} from './support/fake-provider';
import { invokeInApp, launchIsolatedApp, sendMessage, type IsolatedApp } from './support/isolated-app';
import { addLocalAi, type AddedLocalAi } from './support/local-ai';
import {
  chatListFilter,
  chatListRow,
  clickRoomMenuItem,
  createRoom,
  expectDefaultRoomOpened,
  openRoomInfo,
  voteItem,
  whisperRows,
  whisperTo,
} from './support/messenger-ui';

const TEST_TIMEOUT_MS = 120_000;
const ROUND_TIMEOUT_MS = 30_000;
const NO_NEW_CALL_WINDOW_MS = 1_500;
const NO_NEW_CALL_POLL_MS = 100;

interface AppHarness {
  page: Page;
  fake: FakeProvider;
  ais: Record<string, AddedLocalAi>;
}

async function withApp(
  specs: Array<{ key: string; name: string; model: string }>,
  body: (ctx: AppHarness) => Promise<void>,
): Promise<void> {
  const fake = await startFakeProvider();
  let isolated: IsolatedApp | null = null;
  try {
    isolated = await launchIsolatedApp({ ollamaHost: fake.baseUrl });
    const page = await isolated.app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const ais: Record<string, AddedLocalAi> = {};
    for (const spec of specs) {
      ais[spec.key] = await addLocalAi(page, fake, spec.name, spec.model);
    }
    await page.reload();
    await expectDefaultRoomOpened(page);
    await body({ page, fake, ais });
  } finally {
    if (isolated) await isolated.app.close().catch(() => {});
    await fake.close();
    if (isolated) await rm(isolated.tempRoot, { recursive: true, force: true });
  }
}

async function roomMessages(page: Page, roomId: string): Promise<Message[]> {
  const { messages } = await invokeInApp(page, 'message:list-by-channel', { channelId: roomId });
  return [...messages].reverse();
}

function publicAiCount(messages: Message[]): number {
  return messages.filter((m) => m.role === 'assistant' && m.visibility !== 'whisper').length;
}

function allMessagesText(req: CapturedChatRequest): string {
  return req.messages.map((m) => m.content).join('\n');
}

async function expectTotalRequestsToStay(fake: FakeProvider, expected: number): Promise<void> {
  const since = Date.now();
  await expect.poll(() => {
    const seen = fake.requests.length;
    if (seen !== expected) return `changed:${seen}`;
    return Date.now() - since >= NO_NEW_CALL_WINDOW_MS ? 'stayed' : 'watching';
  }, { timeout: NO_NEW_CALL_WINDOW_MS * 4, intervals: [NO_NEW_CALL_POLL_MS] }).toBe('stayed');
}

test('1. spectator manual room: narration starts a round and the advance row never shows', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withApp(
    [
      { key: 'a', name: 'Alice', model: E2E_SPECTATOR_WHISPER_MODEL },
      { key: 'b', name: 'Bob', model: 'e2e-whisper-b' },
    ],
    async ({ page, fake, ais }) => {
      fake.setWhisperRecipientName('Bob');
      const roomId = await createRoom(page, 'Spectator Manual', [ais.a.id, ais.b.id], {
        userSeat: 'spectator',
        progressionMode: 'manual',
      });

      // Narration composer shown, advance button disabled until narration provides context.
      await expect(page.getByTestId('narration-textarea')).toBeVisible();
      await expect(page.getByTestId('composer-spectator-notice')).toBeVisible();
      await expect(page.getByTestId('room-advance-round')).toBeDisabled();
      await expect(page.getByTestId('room-progress-reason')).toContainText('먼저 진행 메시지를 올려 주세요');

      // Post narration -> starts round -> AI sees [Narration] without user in recipient list.
      await page.getByTestId('narration-textarea').fill('갑자기 정전이 됐다');
      await page.getByTestId('narration-submit').click();

      await expect.poll(async () => publicAiCount(await roomMessages(page, roomId)), {
        timeout: ROUND_TIMEOUT_MS,
      }).toBe(2);

      const firstReq = fake.requests.find((r) => r.model === E2E_SPECTATOR_WHISPER_MODEL);
      expect(firstReq).toBeDefined();
      const firstBody = allMessagesText(firstReq!);
      expect(firstBody).toContain('[Narration] 갑자기 정전이 됐다');
      expect(firstBody).not.toContain('"name":"User"');

      // Both public AI speech and AI-to-AI whisper are visible in the thread.
      await expect(page.getByTestId('thread-message-list')).toContainText(E2E_SPECTATOR_PUBLIC_TEXT);
      await expect(whisperRows(page).first()).toContainText(E2E_WHISPER_TEXT.root);

      // Advance round -> more public responses, and round_advanced never appears in thread or sidebar.
      await expect(page.getByTestId('room-advance-round')).toBeEnabled({ timeout: ROUND_TIMEOUT_MS });
      await page.getByTestId('room-advance-round').click();
      await expect.poll(async () => publicAiCount(await roomMessages(page, roomId)), {
        timeout: ROUND_TIMEOUT_MS,
      }).toBe(4);

      const threadText = await page.getByTestId('thread-message-list').textContent();
      expect(threadText).not.toContain('round_advanced');
      const preview = await chatListRow(page, roomId).getByTestId('chat-list-preview').textContent();
      expect(preview).not.toContain('round_advanced');
    },
  );
});

test('2. switching to player adds a notice and the AI sees the join line', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withApp(
    [{ key: 'a', name: 'Alice', model: 'e2e-plain-a' }],
    async ({ page, fake, ais }) => {
      const roomId = await createRoom(page, 'Seat Switch Room', [ais.a.id], {
        userSeat: 'spectator',
        progressionMode: 'manual',
      });

      await page.getByTestId('composer-switch-to-player').click();
      await expect(page.getByTestId('composer-textarea')).toBeVisible();
      await expect(page.getByTestId('thread-message-list')).toContainText('대화에 참가했어요');

      const beforeCount = fake.requests.length;
      await sendMessage(page, '안녕 모두들');
      await expect.poll(async () => publicAiCount(await roomMessages(page, roomId)), {
        timeout: ROUND_TIMEOUT_MS,
      }).toBe(1);

      const newReqs = fake.requests.slice(beforeCount);
      expect(newReqs.some((r) => allMessagesText(r).includes('joined the conversation.'))).toBe(true);
    },
  );
});

test('3. spectator votes: no participate, seat toggle locked during a round, system result line', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withApp(
    [
      { key: 'a', name: 'Alice', model: 'e2e-vote-agree' },
      { key: 'b', name: 'Bob', model: 'e2e-vote-oppose' },
    ],
    async ({ page, fake, ais }) => {
      const roomId = await createRoom(page, 'Spectator Vote Room', [ais.a.id, ais.b.id], {
        userSeat: 'spectator',
        progressionMode: 'manual',
      });

      // Hold a round to verify seat toggle locks with reason while a round runs.
      const releaseAlice = fake.hold('e2e-vote-agree');
      await page.getByTestId('narration-textarea').fill('토론이 시작됐다');
      await page.getByTestId('narration-submit').click();
      await expect(page.getByTestId('room-seat-toggle')).toBeDisabled({ timeout: ROUND_TIMEOUT_MS });
      await expect(page.getByTestId('room-seat-disabled-reason')).toContainText('AI 가 말하는 중이라 바꿀 수 없어요');
      releaseAlice();

      await expect.poll(async () => publicAiCount(await roomMessages(page, roomId)), {
        timeout: ROUND_TIMEOUT_MS,
      }).toBe(2);
      await expect(page.getByTestId('room-seat-toggle')).toBeEnabled({ timeout: ROUND_TIMEOUT_MS });

      // Open vote as spectator: participate checkbox is disabled with reason.
      await clickRoomMenuItem(page, 'chat-open-vote');
      await expect(page.getByTestId('open-vote-participate')).toBeDisabled();
      await expect(page.getByTestId('open-vote-participate-disabled-spectator')).toBeVisible();
      await page.getByTestId('open-vote-question').fill('계속 진행할까요?');
      await page.getByTestId('open-vote-submit').click();
      await expect(page.getByTestId('open-vote-dialog')).toBeHidden();

      await openRoomInfo(page);
      const { result: votes } = await invokeInApp(page, 'vote:list', { channelId: roomId });
      const questionId = votes[0]!.questionId;
      const item = voteItem(page, questionId);
      await expect(item).toHaveAttribute('data-phase', 'completed', { timeout: ROUND_TIMEOUT_MS });

      const reqCountBeforeSend = fake.requests.length;
      await item.getByTestId('vote-send-result').click();
      await expect(page.getByTestId('thread-message-list')).toContainText('투표 결과 · 계속 진행할까요?');

      // Sending spectator vote result starts a round whose prompt has the neutral system line.
      await expect.poll(() => fake.requests.length, { timeout: ROUND_TIMEOUT_MS }).toBeGreaterThan(reqCountBeforeSend);
      const afterReqs = fake.requests.slice(reqCountBeforeSend);
      expect(afterReqs.some((r) => allMessagesText(r).includes('[Room notice] The final vote result'))).toBe(true);
      expect(afterReqs.every((r) => !allMessagesText(r).includes('The user shared'))).toBe(true);
    },
  );
});

test('4. whisper hide toggle hides AI-to-AI whispers and archive shows them all', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withApp(
    [
      { key: 'a', name: 'Alice', model: E2E_SPECTATOR_WHISPER_MODEL },
      { key: 'b', name: 'Bob', model: 'e2e-whisper-b' },
    ],
    async ({ page, fake, ais }) => {
      fake.setWhisperRecipientName('Bob');

      // CreateRoom has no whisper visibility field.
      await page.getByTestId('room-create-open').click();
      await expect(page.getByTestId('room-create-whisper')).toHaveCount(0);
      await page.getByTestId('room-create-name').fill('Whisper Hide Room');
      await page.getByTestId(`room-participant-${ais.a.id}`).check();
      await page.getByTestId(`room-participant-${ais.b.id}`).check();
      await page.getByTestId('room-create-submit').click();
      await expect(page.getByTestId('room-create-dialog')).toBeHidden();
      const { rooms } = await invokeInApp(page, 'room:list', undefined);
      const roomId = rooms.find((r) => r.name === 'Whisper Hide Room')!.id;

      // Trigger a round with AI-to-AI whisper + send a user whisper to Bob.
      await sendMessage(page, 'E2E_WHISPER_ROOT');
      await expect.poll(async () => publicAiCount(await roomMessages(page, roomId)), {
        timeout: ROUND_TIMEOUT_MS,
      }).toBe(2);
      await expect(whisperRows(page)).toContainText([E2E_WHISPER_TEXT.root]);

      await whisperTo(page, 'Bob', E2E_USER_WHISPER_TEXT.toB);
      await expect.poll(async () => (await roomMessages(page, roomId)).some(
        (m) => m.visibility === 'whisper' && m.content === E2E_USER_WHISPER_TEXT.bReply,
      ), { timeout: ROUND_TIMEOUT_MS }).toBe(true);

      // Toggle whisper hiding ON: tooltip matches spec, AI-to-AI whisper vanishes, user whisper stays.
      const toggle = page.getByTestId('room-whisper-hide-toggle');
      await expect(toggle).toHaveAttribute('title', '대화방을 보관하면 귓속말이 자동으로 모두 보입니다');
      await expect(toggle).toBeEnabled({ timeout: ROUND_TIMEOUT_MS });
      await toggle.click();

      await expect(page.getByTestId('thread-whisper-hidden-notice')).toBeVisible();
      await expect(page.getByTestId('thread-message-list')).not.toContainText(E2E_WHISPER_TEXT.root);
      await expect(page.getByTestId('thread-message-list')).toContainText(E2E_USER_WHISPER_TEXT.toB);
      await expect(page.getByTestId('thread-message-list')).toContainText(E2E_USER_WHISPER_TEXT.bReply);

      // Search must not find hidden AI-to-AI whispers.
      const searchRes = await invokeInApp(page, 'message:search', {
        query: E2E_WHISPER_TEXT.root,
        scope: { kind: 'channel', channelId: roomId },
      });
      expect(searchRes.hits).toHaveLength(0);

      // Toggle OFF -> past AI-to-AI whispers reappear.
      await toggle.click();
      await expect(page.getByTestId('thread-whisper-observer-notice')).toBeVisible();
      await expect(page.getByTestId('thread-message-list')).toContainText(E2E_WHISPER_TEXT.root);

      // Toggle ON again, then archive -> all whispers become visible and toggle is disabled with archived reason.
      await toggle.click();
      await expect(page.getByTestId('thread-whisper-hidden-notice')).toBeVisible();

      await clickRoomMenuItem(page, 'room-archive-open');
      await page.getByTestId('room-action-confirm').click();
      await expect(page.getByTestId('room-action-dialog')).toBeHidden();

      // Switch to archive filter and open the archived room.
      await chatListFilter(page, 'archive').click();
      await chatListRow(page, roomId).click();
      await expect(page.getByTestId('thread-whisper-observer-notice')).toBeVisible();
      await expect(page.getByTestId('thread-message-list')).toContainText(E2E_WHISPER_TEXT.root);
      await expect(page.getByTestId('room-whisper-hide-toggle')).toBeDisabled();
      await expect(page.getByTestId('room-whisper-hide-reason')).toContainText('보관된 방은 귓속말이 모두 보여요');
    },
  );
});

test('4-1. hidden room failures: public failure as is, AI whisper failure neutral', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withApp(
    [
      { key: 'a', name: 'Alice', model: E2E_SPECTATOR_WHISPER_MODEL },
      { key: 'b', name: 'Bob', model: E2E_WHISPER_REPLY_FAIL_MODEL },
      { key: 'c', name: 'Charlie', model: E2E_BUSY_MODEL },
    ],
    async ({ page, fake, ais }) => {
      fake.setWhisperRecipientName('Bob');
      const roomId = await createRoom(page, 'Hidden Failures Room', [ais.a.id, ais.b.id, ais.c.id]);

      // Turn whisper hiding ON before triggering the round.
      await page.getByTestId('room-whisper-hide-toggle').click();
      await expect(page.getByTestId('thread-whisper-hidden-notice')).toBeVisible();

      await sendMessage(page, '실패 확인');

      // Wait until both Alice and Bob finish their public turns and Charlie fails publicly.
      await expect.poll(async () => publicAiCount(await roomMessages(page, roomId)), {
        timeout: ROUND_TIMEOUT_MS,
      }).toBe(2);
      await expect(page.getByTestId('room-whisper-hide-toggle')).toBeEnabled({ timeout: ROUND_TIMEOUT_MS });

      const threadText = await page.getByTestId('thread-message-list').textContent();
      // Public turn failure (Charlie 503) keeps its cause notice.
      expect(threadText).toContain('AI 서비스가 지금 붐벼서 응답하지 못했어요');
      // AI-to-AI whisper reply failure (Bob 503 on private reply) is neutralised to "<name>의 응답이 실패했어요".
      expect(threadText).toContain('Bob의 응답이 실패했어요');
      // Hidden whisper text must never appear.
      expect(threadText).not.toContain(E2E_WHISPER_TEXT.root);
    },
  );
});

test('5. auto room runs three rounds, pauses mid-round and resumes', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withApp(
    [
      { key: 'a', name: 'Alice', model: 'e2e-plain-a' },
      { key: 'b', name: 'Bob', model: 'e2e-plain-b' },
    ],
    async ({ page, fake, ais }) => {
      const roomId = await createRoom(page, 'Auto Three Rounds', [ais.a.id, ais.b.id], {
        userSeat: 'spectator',
        progressionMode: 'auto',
        autoRoundLimit: 3,
      });

      // Narration provides context (1st round runs immediately from narration).
      await page.getByTestId('narration-textarea').fill('자동 대화 시작');
      await page.getByTestId('narration-submit').click();
      await expect.poll(async () => publicAiCount(await roomMessages(page, roomId)), {
        timeout: ROUND_TIMEOUT_MS,
      }).toBe(2);

      // Start auto run (3 rounds) -> stops with limit_reached notice and 3 / 3.
      await expect(page.getByTestId('room-auto-run-toggle')).toBeEnabled({ timeout: ROUND_TIMEOUT_MS });
      await page.getByTestId('room-auto-run-toggle').click();

      await expect(page.getByTestId('thread-message-list')).toContainText('3바퀴 다 했어요', {
        timeout: ROUND_TIMEOUT_MS,
      });
      await expect.poll(async () => publicAiCount(await roomMessages(page, roomId)), {
        timeout: ROUND_TIMEOUT_MS,
      }).toBe(8); // 2 (narration) + 3 * 2 (auto)

      // Start again, hold Bob on round 1, pause mid-round -> Alice finishes, Bob skipped, resumes after play.
      const releaseAlice = fake.hold('e2e-plain-a');
      await page.getByTestId('room-auto-run-toggle').click();
      await expect(page.getByTestId('room-auto-run-toggle')).toHaveAttribute('data-state', 'pause');
      await page.getByTestId('room-auto-run-toggle').click();
      await expect(page.getByTestId('room-auto-run-toggle')).toHaveAttribute('data-state', 'pausing');
      releaseAlice();

      // Pausing stops after Alice's turn (1 new public message, Bob skipped), returning to play with 0 / 3.
      await expect(page.getByTestId('room-auto-run-toggle')).toHaveAttribute('data-state', 'play', {
        timeout: ROUND_TIMEOUT_MS,
      });
      await expect.poll(async () => publicAiCount(await roomMessages(page, roomId)), {
        timeout: ROUND_TIMEOUT_MS,
      }).toBe(9);
      await expect(page.getByTestId('room-auto-run-counter')).toContainText('0 / 3');

      // Resume -> finishes the remaining 3 rounds.
      await page.getByTestId('room-auto-run-toggle').click();
      await expect.poll(async () => publicAiCount(await roomMessages(page, roomId)), {
        timeout: ROUND_TIMEOUT_MS,
      }).toBe(15);
    },
  );
});

test('6. auto run stops after a failed turn', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withApp(
    [
      { key: 'a', name: 'Alice', model: 'e2e-plain-a' },
      { key: 'b', name: 'Busy', model: E2E_BUSY_MODEL },
    ],
    async ({ page, fake, ais }) => {
      const roomId = await createRoom(page, 'Auto Fail Room', [ais.a.id, ais.b.id], {
        userSeat: 'spectator',
        progressionMode: 'auto',
        autoRoundLimit: 5,
      });

      await page.getByTestId('narration-textarea').fill('장애 테스트');
      await page.getByTestId('narration-submit').click();
      await expect.poll(async () => publicAiCount(await roomMessages(page, roomId)), {
        timeout: ROUND_TIMEOUT_MS,
      }).toBe(1);
      await expect(page.getByTestId('room-auto-run-toggle')).toBeEnabled({ timeout: ROUND_TIMEOUT_MS });

      // Start auto run -> round 1 has Alice succeed and Busy fail -> stops with round_failed notice.
      await page.getByTestId('room-auto-run-toggle').click();
      await expect(page.getByTestId('thread-message-list')).toContainText('바퀴에 실패가 있어요', {
        timeout: ROUND_TIMEOUT_MS,
      });
      await expect(page.getByTestId('room-auto-run-toggle')).toHaveAttribute('data-state', 'play');

      const settledCount = fake.requests.length;
      await expectTotalRequestsToStay(fake, settledCount);
    },
  );
});
