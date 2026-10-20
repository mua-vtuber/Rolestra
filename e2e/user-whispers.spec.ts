/**
 * User whispers (spec 2026-10-18-user-whispers.md 13-2) through the real
 * Electron app and the offline fake model (`support/fake-provider.ts`):
 * - a whisper picked from the "@" list reaches only its recipient, which
 *   answers privately while "B → 나 귓속말 입력 중…" shows;
 * - the reply button puts that AI's chip back for a new whisper;
 * - a silent recipient leaves "…님이 답하지 않았어요";
 * - a whisper during a held round changes neither the round nor the pass
 *   button (user decision 1);
 * - an AI may whisper to the user on its room turn, with no reply turn;
 * - a leading "@" with an unknown name is blocked, never sent public;
 * - the retro log layout shows the same rows as log blocks.
 * The fake's models: A `e2e-plain-a` answers in public, B `e2e-whisper-b`
 * answers user whispers, S `e2e-silent-s` declines them, W
 * `e2e-whisper-user` whispers to the user on {@link E2E_WHISPER_TO_USER}.
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { rm } from 'node:fs/promises';

import type { Message } from '../src/shared/message-types';
import {
  E2E_USER_WHISPER_TEXT,
  E2E_WHISPER_TO_USER,
  USER_WHISPER_REPLY_MARKER,
  startFakeProvider,
  type CapturedChatRequest,
  type FakeProvider,
} from './support/fake-provider';
import { invokeInApp, launchIsolatedApp, sendMessage, type IsolatedApp } from './support/isolated-app';
import { addLocalAi, type AddedLocalAi } from './support/local-ai';
import {
  chatListRow, createRoom, expectDefaultRoomOpened, expectWhisperChip, navButton, whisperRows, whisperTo,
} from './support/messenger-ui';

const AI = {
  a: { name: 'Ann', model: 'e2e-plain-a' },
  b: { name: 'Bob', model: 'e2e-whisper-b' },
  s: { name: 'Sue', model: 'e2e-silent-s' },
  w: { name: 'Wes', model: 'e2e-whisper-user' },
} as const;
type AiKey = keyof typeof AI;

/** Text the round's AIs answer in public (`plainReplyFor` in the fake). */
const PLAIN_PUBLIC_REPLY = 'CF4_REPLY_OTHER';
const TEST_TIMEOUT_MS = 120_000;
const ROUND_TIMEOUT_MS = 30_000;
/** How long a request count must stay put before "nothing more was called" counts as observed. */
const NO_NEW_CALL_WINDOW_MS = 1_500;
/** Polling step inside that window. */
const NO_NEW_CALL_POLL_MS = 100;

/** "나" / "Me" in either app language. */
const ME = '(나|Me)';
const routeOf = (sender: string, recipient: string): RegExp => new RegExp(`^${sender} → ${recipient}$`);
const WHISPER_KIND = /^(귓속말|Whisper)$/;
const USER_REPLY_KIND = /^(귓속말 답장|Whisper reply)$/;

interface RoomContext {
  page: Page;
  fake: FakeProvider;
  roomId: string;
  ais: Record<AiKey, AddedLocalAi | undefined>;
}

/**
 * Starts the fake and an isolated app, adds the listed AIs in order (that
 * order is the room's member order, so the round order) and opens a room
 * with them. Always closes the app and the fake.
 */
async function withRoom(keys: AiKey[], body: (context: RoomContext) => Promise<void>): Promise<void> {
  const fake = await startFakeProvider();
  let isolated: IsolatedApp | null = null;
  try {
    isolated = await launchIsolatedApp({ ollamaHost: fake.baseUrl });
    const page = await isolated.app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const ais: Record<AiKey, AddedLocalAi | undefined> = { a: undefined, b: undefined, s: undefined, w: undefined };
    for (const key of keys) ais[key] = await addLocalAi(page, fake, AI[key].name, AI[key].model);
    await page.reload();
    await expectDefaultRoomOpened(page);
    const roomId = await createRoom(page, 'User whisper room', keys.map((key) => ais[key]!.id));
    await body({ page, fake, roomId, ais });
  } finally {
    if (isolated) await isolated.app.close().catch(() => {});
    await fake.close();
    if (isolated) await rm(isolated.tempRoot, { recursive: true, force: true });
  }
}

/** The room's stored rows, oldest first, as the observer sees them. */
async function roomMessages(page: Page, roomId: string): Promise<Message[]> {
  const { messages } = await invokeInApp(page, 'message:list-by-channel', { channelId: roomId });
  return [...messages].reverse();
}

function publicAssistantRows(messages: Message[]): Message[] {
  return messages.filter((message) => message.role === 'assistant' && message.visibility !== 'whisper');
}

/** Waits until the room holds `count` public AI rows (a round's answers). */
async function waitForPublicAnswers(page: Page, roomId: string, count: number): Promise<void> {
  await expect.poll(async () => publicAssistantRows(await roomMessages(page, roomId)).length,
    { timeout: ROUND_TIMEOUT_MS }).toBe(count);
}

function requestsOf(fake: FakeProvider, model: string): CapturedChatRequest[] {
  return fake.requests.filter((request) => request.model === model);
}

/**
 * Asserts the model's request count stays at `count` for a full
 * NO_NEW_CALL_WINDOW_MS: a late extra call (for example a second round
 * started after the answers were stored) fails the poll instead of racing it.
 */
async function expectRequestCountToStay(fake: FakeProvider, model: string, count: number): Promise<void> {
  const watchedSince = Date.now();
  await expect.poll(() => {
    const seen = requestsOf(fake, model).length;
    if (seen !== count) return `changed to ${seen}`;
    return Date.now() - watchedSince >= NO_NEW_CALL_WINDOW_MS ? 'stayed' : 'watching';
  }, { timeout: NO_NEW_CALL_WINDOW_MS * 4, intervals: [NO_NEW_CALL_POLL_MS] }).toBe('stayed');
}

function isUserWhisperReplyRequest(request: CapturedChatRequest): boolean {
  return request.messages.some((message) => message.content.includes(USER_WHISPER_REPLY_MARKER));
}

/** The AI's whisper row to the user (bubble layout). */
function replyRowFrom(page: Page, providerId: string) {
  return whisperRows(page).and(page.locator(`[data-sender-id="${providerId}"]`));
}

async function attachScreenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

test('a whisper picked from the @ list reaches only its recipient and shows its reply', async ({}, testInfo) => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withRoom(['a', 'b'], async ({ page, fake, roomId, ais }) => {
    const bob = ais.b!;
    // The "@" list holds the room's AIs only, never the user.
    const textarea = page.getByTestId('composer-textarea');
    await textarea.fill('@');
    await expect(page.getByTestId('composer-whisper-option')).toHaveText([AI.a.name, AI.b.name]);
    await textarea.fill('');
    await expect(page.getByTestId('composer-whisper-list')).toHaveCount(0);

    const releaseBob = fake.hold(AI.b.model);
    await whisperTo(page, AI.b.name, E2E_USER_WHISPER_TEXT.toB);
    const indicator = page.getByTestId('chat-activity-indicator');
    await expect(indicator).toHaveText(new RegExp(`^${AI.b.name} → (나 귓속말 입력 중…|me, whispering…)$`));
    // A user whisper starts no round (user decision 1).
    await expect(page.getByTestId('chat-pass-turn')).toBeEnabled();
    const mine = whisperRows(page).and(page.locator('[data-author-kind="user"]'));
    await expect(mine).toHaveCount(1);
    await expect(mine.getByTestId('message-whisper-route')).toHaveText(routeOf(ME, AI.b.name));
    await expect(mine.getByTestId('message-whisper-kind')).toHaveText(WHISPER_KIND);
    await expect(mine.getByTestId('message-content')).toHaveText(E2E_USER_WHISPER_TEXT.toB);
    await attachScreenshot(page, testInfo, 'user-whisper-writing');
    releaseBob();

    const reply = replyRowFrom(page, bob.id);
    await expect(reply).toHaveCount(1, { timeout: ROUND_TIMEOUT_MS });
    await expect(reply.getByTestId('message-whisper-route')).toHaveText(routeOf(AI.b.name, ME));
    await expect(reply.getByTestId('message-whisper-kind')).toHaveText(USER_REPLY_KIND);
    await expect(reply.getByTestId('message-content')).toHaveText(E2E_USER_WHISPER_TEXT.bReply);
    await expect(reply.getByTestId('whisper-reply-button')).toBeVisible();
    await expect(indicator).toHaveText('');
    await attachScreenshot(page, testInfo, 'user-whisper-reply');

    const stored = await roomMessages(page, roomId);
    const userWhisper = stored.find((message) => message.authorKind === 'user' && message.visibility === 'whisper');
    expect(userWhisper?.whisper).toMatchObject({ recipientKind: 'member', recipientId: bob.id, threadSeq: 1 });
    const storedReply = stored.find((message) => message.authorId === bob.id && message.visibility === 'whisper');
    expect(storedReply?.whisper).toMatchObject({
      recipientKind: 'user', replyToMessageId: userWhisper?.id, threadSeq: 2,
    });
    expect(stored.filter((message) => message.authorKind === 'user' && message.visibility !== 'whisper')).toEqual([]);
    const bobReplyCalls = requestsOf(fake, AI.b.model).filter(isUserWhisperReplyRequest);
    expect(bobReplyCalls).toHaveLength(1);
    expect(bobReplyCalls[0]!.rawBody).toContain(E2E_USER_WHISPER_TEXT.toB);
    expect(requestsOf(fake, AI.a.model)).toEqual([]);

    // A round afterwards: Ann gets no trace of the exchange, Bob remembers it (user decision 11).
    await sendMessage(page, 'E2E_ROUND_AFTER_USER_WHISPER');
    await waitForPublicAnswers(page, roomId, 2);
    const annCalls = requestsOf(fake, AI.a.model);
    expect(annCalls).toHaveLength(1);
    for (const call of annCalls) {
      expect(call.rawBody).not.toContain(E2E_USER_WHISPER_TEXT.toB);
      expect(call.rawBody).not.toContain(E2E_USER_WHISPER_TEXT.bReply);
      expect(call.rawBody).not.toContain('[Private ');
    }
    const bobRoundCall = requestsOf(fake, AI.b.model).find((call) => !isUserWhisperReplyRequest(call));
    expect(bobRoundCall?.rawBody).toContain(E2E_USER_WHISPER_TEXT.toB);
    expect(bobRoundCall?.rawBody).toContain(E2E_USER_WHISPER_TEXT.bReply);
  });
});

test('the reply button puts the AI chip back and starts a new whisper', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withRoom(['a', 'b'], async ({ page, fake, roomId, ais }) => {
    const bob = ais.b!;
    await whisperTo(page, AI.b.name, E2E_USER_WHISPER_TEXT.toB);
    const replies = replyRowFrom(page, bob.id);
    await expect(replies).toHaveCount(1, { timeout: ROUND_TIMEOUT_MS });

    // The body typed before the click stays; the chip goes in front of it.
    const textarea = page.getByTestId('composer-textarea');
    await textarea.fill(E2E_USER_WHISPER_TEXT.again);
    await replies.getByTestId('whisper-reply-button').click();
    await expectWhisperChip(page, AI.b.name);
    await expect(textarea).toBeFocused();
    await expect(textarea).toHaveValue(E2E_USER_WHISPER_TEXT.again);
    await textarea.press('Enter');
    await expect(textarea).toHaveValue('');

    await expect(whisperRows(page).and(page.locator('[data-author-kind="user"]'))).toHaveCount(2);
    await expect(replies).toHaveCount(2, { timeout: ROUND_TIMEOUT_MS });
    const stored = (await roomMessages(page, roomId)).filter((message) => message.visibility === 'whisper');
    const userWhispers = stored.filter((message) => message.authorKind === 'user');
    expect(userWhispers.map((message) => message.content))
      .toEqual([E2E_USER_WHISPER_TEXT.toB, E2E_USER_WHISPER_TEXT.again]);
    for (const userWhisper of userWhispers) {
      expect(userWhisper.whisper).toMatchObject({ recipientId: bob.id, replyToMessageId: null, threadSeq: 1 });
      expect(stored.filter((message) => message.whisper?.replyToMessageId === userWhisper.id)
        .map((message) => message.authorId)).toEqual([bob.id]);
    }
    const replyCalls = requestsOf(fake, AI.b.model).filter(isUserWhisperReplyRequest);
    expect(replyCalls).toHaveLength(2);
    expect(replyCalls[1]!.rawBody).toContain(E2E_USER_WHISPER_TEXT.again);
    expect(requestsOf(fake, AI.a.model)).toEqual([]);
  });
});

test('a silent AI leaves "…님이 답하지 않았어요"', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withRoom(['a', 's'], async ({ page, fake, roomId, ais }) => {
    const sue = ais.s!;
    await whisperTo(page, AI.s.name, 'E2E_SECRET_U_TO_S');
    const notice = page.getByTestId('system-message')
      .filter({ hasText: new RegExp(`^(${AI.s.name}님이 답하지 않았어요|${AI.s.name} did not reply)$`) });
    await expect(notice).toHaveCount(1, { timeout: ROUND_TIMEOUT_MS });
    await expect(page.getByTestId('chat-activity-indicator')).toHaveText('');

    const stored = await roomMessages(page, roomId);
    expect(stored.filter((message) => message.meta?.chatSilence?.code === 'user_whisper_passed')).toHaveLength(1);
    expect(stored.filter((message) => message.authorId === sue.id && message.visibility === 'whisper')).toEqual([]);
    await expect(replyRowFrom(page, sue.id)).toHaveCount(0);
    expect(requestsOf(fake, AI.s.model).filter(isUserWhisperReplyRequest)).toHaveLength(1);
    expect(requestsOf(fake, AI.a.model)).toEqual([]);
  });
});

test('a whisper during a held round keeps the round order and the pass button state', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withRoom(['a', 'b'], async ({ page, fake, roomId, ais }) => {
    const ann = ais.a!;
    const bob = ais.b!;
    const passButton = page.getByTestId('chat-pass-turn');
    const indicator = page.getByTestId('chat-activity-indicator');
    const releaseAnn = fake.hold(AI.a.model);
    await sendMessage(page, 'E2E_HELD_ROUND');
    await expect(indicator).toContainText(new RegExp(`${AI.a.name} (입력 중…|is typing…)`));
    await expect(passButton).toBeDisabled();

    await whisperTo(page, AI.b.name, E2E_USER_WHISPER_TEXT.toB);
    // Bob answers the whisper at once although the round is held on Ann.
    await expect(replyRowFrom(page, bob.id)).toHaveCount(1, { timeout: ROUND_TIMEOUT_MS });
    await expect(passButton).toBeDisabled();
    expect(requestsOf(fake, AI.a.model)).toHaveLength(1);
    expect(requestsOf(fake, AI.b.model).filter((call) => !isUserWhisperReplyRequest(call))).toEqual([]);
    releaseAnn();

    await waitForPublicAnswers(page, roomId, 2);
    await expect(passButton).toBeEnabled();
    await expect(indicator).toHaveText('');
    const stored = await roomMessages(page, roomId);
    expect(publicAssistantRows(stored).map((message) => message.authorId)).toEqual([ann.id, bob.id]);
    expect(publicAssistantRows(stored).map((message) => message.content))
      .toEqual([PLAIN_PUBLIC_REPLY, PLAIN_PUBLIC_REPLY]);
    // One round only: the whisper neither started nor joined a round.
    expect(stored.filter((message) => message.authorKind === 'user' && message.visibility !== 'whisper')
      .map((message) => message.content)).toEqual(['E2E_HELD_ROUND']);
    await expectRequestCountToStay(fake, AI.a.model, 1);
    const userWhisper = stored.find((message) => message.authorKind === 'user' && message.visibility === 'whisper');
    expect(stored.find((message) => message.authorId === bob.id && message.visibility === 'whisper'))
      .toMatchObject({ content: E2E_USER_WHISPER_TEXT.bReply,
        whisper: { recipientKind: 'user', replyToMessageId: userWhisper?.id } });
  });
});

test('an AI whisper to the user shows "W → 나 · 귓속말" with a reply button and asks no reply turn', async ({}, testInfo) => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withRoom(['a', 'w'], async ({ page, fake, roomId, ais }) => {
    const wes = ais.w!;
    await sendMessage(page, `${E2E_WHISPER_TO_USER} Wes, tell me something privately.`);
    const toUser = replyRowFrom(page, wes.id);
    await expect(toUser).toHaveCount(1, { timeout: ROUND_TIMEOUT_MS });
    await expect(page.getByTestId('chat-pass-turn')).toBeEnabled({ timeout: ROUND_TIMEOUT_MS });
    await expect(toUser.getByTestId('message-whisper-route')).toHaveText(routeOf(AI.w.name, ME));
    await expect(toUser.getByTestId('message-whisper-kind')).toHaveText(WHISPER_KIND);
    await expect(toUser.getByTestId('message-content')).toHaveText(E2E_USER_WHISPER_TEXT.aiToUser);
    await expect(toUser.getByTestId('whisper-reply-button')).toBeVisible();
    await attachScreenshot(page, testInfo, 'ai-whisper-to-user');

    const stored = await roomMessages(page, roomId);
    expect(stored.find((message) => message.authorId === wes.id && message.visibility === 'whisper')?.whisper)
      .toMatchObject({ recipientKind: 'user', replyToMessageId: null, threadSeq: 1 });
    expect(publicAssistantRows(stored).map((message) => message.authorId)).toEqual([ais.a!.id]);
    expect(fake.requests.filter(isUserWhisperReplyRequest)).toHaveLength(0);
    expect(requestsOf(fake, AI.w.model)).toHaveLength(1);

    // Next round: Ann never sees the whisper, Wes remembers it, still no reply turn.
    await sendMessage(page, 'E2E_ROUND_AFTER_AI_WHISPER');
    await waitForPublicAnswers(page, roomId, 3);
    for (const call of requestsOf(fake, AI.a.model)) {
      expect(call.rawBody).not.toContain(E2E_USER_WHISPER_TEXT.aiToUser);
      expect(call.rawBody).not.toContain('[Private ');
    }
    expect(requestsOf(fake, AI.w.model)[1]?.rawBody).toContain(E2E_USER_WHISPER_TEXT.aiToUser);
    expect(fake.requests.filter(isUserWhisperReplyRequest)).toHaveLength(0);
  });
});

test('a leading @ with an unknown name is blocked and creates no public message', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withRoom(['a'], async ({ page, fake, roomId }) => {
    const blockedText = '@없는이름 안녕';
    const textarea = page.getByTestId('composer-textarea');
    await textarea.fill(blockedText);
    await expect(page.getByTestId('composer-whisper-list')).toHaveCount(0);
    await expect(textarea).toHaveAttribute('data-whisper', 'false');
    await textarea.press('Enter');
    await expect(page.getByTestId('composer-error'))
      .toHaveText(/^(맞는 참가자가 없어 보낼 수 없습니다\.|No participant matches, so this cannot be sent\.)/);
    await expect(textarea).toHaveValue(blockedText);
    await page.getByTestId('composer-send').click();
    await expect(textarea).toHaveValue(blockedText);

    // A public message sent afterwards is the only user row and the only call.
    await sendMessage(page, 'E2E_PUBLIC_AFTER_BLOCK');
    await waitForPublicAnswers(page, roomId, 1);
    const userRows = (await roomMessages(page, roomId)).filter((message) => message.authorKind === 'user');
    expect(userRows.map((message) => message.content)).toEqual(['E2E_PUBLIC_AFTER_BLOCK']);
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]!.rawBody).not.toContain('없는이름');
  });
});

test('retro theme shows the user whisper and the AI-to-user whisper as log blocks', async ({}, testInfo) => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withRoom(['b', 'w'], async ({ page, roomId }) => {
    await navButton(page, 'settings').click();
    await page.locator('[data-testid="settings-tabs-trigger"][data-tab="general"]').click();
    await page.locator('[data-testid="settings-theme-card"][data-key="retro"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'retro');
    await navButton(page, 'messenger').click();
    await chatListRow(page, roomId).click();
    await expect(page.getByTestId('composer')).toHaveAttribute('data-layout', 'log');

    await whisperTo(page, AI.b.name, E2E_USER_WHISPER_TEXT.toB);
    const blocks = page.locator('[data-testid="message-block"][data-visibility="whisper"]');
    await expect(blocks).toHaveCount(2, { timeout: ROUND_TIMEOUT_MS });
    await sendMessage(page, `${E2E_WHISPER_TO_USER} Wes, whisper to me.`);
    await expect(blocks).toHaveCount(3, { timeout: ROUND_TIMEOUT_MS });
    await waitForPublicAnswers(page, roomId, 1);

    await expect(blocks.getByTestId('message-whisper-route'))
      .toHaveText([routeOf(ME, AI.b.name), routeOf(AI.b.name, ME), routeOf(AI.w.name, ME)]);
    await expect(blocks.getByTestId('message-whisper-kind')).toHaveText([WHISPER_KIND, USER_REPLY_KIND, WHISPER_KIND]);
    await expect(blocks.getByTestId('message-content'))
      .toHaveText([E2E_USER_WHISPER_TEXT.toB, E2E_USER_WHISPER_TEXT.bReply, E2E_USER_WHISPER_TEXT.aiToUser]);
    await expect(blocks.nth(0).getByTestId('whisper-reply-button')).toHaveCount(0);
    for (const index of [1, 2]) {
      await expect(blocks.nth(index).getByTestId('whisper-reply-button')).toHaveText(/^(\[답장\]|\[Reply\])$/);
    }
    await attachScreenshot(page, testInfo, 'retro-user-whispers');
  });
});
