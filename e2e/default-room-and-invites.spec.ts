/**
 * Default room and invites (spec 2026-10-20 10-6) through the real Electron
 * app and the offline fake model (`support/fake-provider.ts`):
 * - a fresh install with no AI shows the "AI 연결" band and the honest
 *   "no default room" screen, and makes no room;
 * - registering AIs makes no room until the chat view opens; then the
 *   default room holds every registered AI and opens;
 * - inside it a user whisper gets its reply and an opinion card collects
 *   the AIs' votes, as in any room (preflight ruling F13);
 * - an AI registered later joins only by invite, and its model input
 *   starts at the invite boundary;
 * - members and the invite notice survive a restart; an archived and
 *   deleted default room is never made again;
 * - an English screen names the room `General chat`.
 * The fake's models: Ann `e2e-invite-a` votes agree, Ben `e2e-invite-b`
 * answers user whispers and votes oppose, Cal `e2e-invite-c` answers in
 * public only.
 */
import { expect, test, type Page } from '@playwright/test';
import { rm } from 'node:fs/promises';

import { DEFAULT_ROOM_NAMES } from '../src/main/channels/default-room-labels';
import en from '../src/renderer/i18n/locales/en.json';
import ko from '../src/renderer/i18n/locales/ko.json';
import { E2E_USER_WHISPER_TEXT, startFakeProvider, type FakeProvider } from './support/fake-provider';
import {
  invokeInApp, launchIsolatedApp, restartIsolatedApp, sendMessage, type IsolatedApp,
} from './support/isolated-app';
import { addLocalAi } from './support/local-ai';
import {
  chatListFilter, chatListRow, clickRoomMenuItem, expectDefaultRoomOpened, navButton, openRoomInfo,
  whisperRows, whisperTo,
} from './support/messenger-ui';

const AI = {
  ann: { name: 'Ann', model: 'e2e-invite-a' },
  ben: { name: 'Ben', model: 'e2e-invite-b' },
  cal: { name: 'Cal', model: 'e2e-invite-c' },
} as const;

/** Every text the user writes before Cal joins carries this mark. */
const PRE_JOIN_MARK = 'PRE_JOIN_MARK_E2E';
const PRE_JOIN_MESSAGES = [`${PRE_JOIN_MARK}_1`, `${PRE_JOIN_MARK}_2`] as const;
const PRE_JOIN_WHISPER = `${PRE_JOIN_MARK}_WHISPER`;
const PRE_JOIN_CARD = { title: `${PRE_JOIN_MARK}_CARD`, content: `${PRE_JOIN_MARK}_CARD_BODY` } as const;
const POST_JOIN_MESSAGE = 'POST_JOIN_E2E';
/** Public line every fake AI answers a plain room turn with (`plainReplyFor`). */
const PLAIN_PUBLIC_REPLY = 'CF4_REPLY_OTHER';
const TEST_TIMEOUT_MS = 180_000;
const ROUND_TIMEOUT_MS = 30_000;

/** The invite notice as the Korean thread renders it (`messenger.notice.memberInvited`). */
function invitedNotice(name: string): string {
  return ko.messenger.notice.memberInvited.replace('{{name}}', name);
}

function publicReplies(page: Page) {
  return page.getByTestId('thread-message-list').getByText(PLAIN_PUBLIC_REPLY, { exact: true });
}

async function roomMemberIds(page: Page, channelId: string): Promise<string[]> {
  const { members } = await invokeInApp(page, 'room:get-members', { channelId });
  return members.map((member) => member.providerId);
}

async function withFreshApp(body: (isolated: IsolatedApp, fake: FakeProvider, page: Page) => Promise<void>): Promise<void> {
  const fake = await startFakeProvider();
  let isolated: IsolatedApp | null = null;
  try {
    isolated = await launchIsolatedApp({ ollamaHost: fake.baseUrl });
    const page = await isolated.app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await body(isolated, fake, page);
  } finally {
    if (isolated) await isolated.app.close().catch(() => {});
    await fake.close();
    if (isolated) await rm(isolated.tempRoot, { recursive: true, force: true });
  }
}

test('a fresh install creates the default room on the chat view, invites a third AI behind a boundary and never recreates the room', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withFreshApp(async (isolated, fake, firstPage) => {
    let page = firstPage;
    // 1. No AI yet: the band, the honest empty screen, no room.
    await expect(page.getByTestId('chat-empty-provider')).toBeVisible();
    await expect(page.getByTestId('thread-no-conversations'))
      .toContainText(ko.messenger.emptyState.noConversationsNoAi);
    expect((await invokeInApp(page, 'room:list', undefined)).rooms).toEqual([]);

    // 2. Registering AIs in settings makes no room yet.
    await navButton(page, 'settings').click();
    await expect(page.getByTestId('settings-tabs-root')).toBeVisible();
    const ann = await addLocalAi(page, fake, AI.ann.name, AI.ann.model);
    const ben = await addLocalAi(page, fake, AI.ben.name, AI.ben.model);
    expect((await invokeInApp(page, 'room:list', undefined)).rooms).toEqual([]);

    // 3. Opening the chat view makes the default room with both AIs and opens it.
    await navButton(page, 'messenger').click();
    const room = await expectDefaultRoomOpened(page);
    expect(room.name).toBe(DEFAULT_ROOM_NAMES.ko);
    expect(await roomMemberIds(page, room.id)).toEqual([ann.id, ben.id]);

    // 4. Two public rounds, each answered by both AIs.
    await sendMessage(page, PRE_JOIN_MESSAGES[0]);
    await expect(publicReplies(page)).toHaveCount(2, { timeout: ROUND_TIMEOUT_MS });
    await sendMessage(page, PRE_JOIN_MESSAGES[1]);
    await expect(publicReplies(page)).toHaveCount(4, { timeout: ROUND_TIMEOUT_MS });

    // F13: a user whisper gets its reply in the default room, as in any room.
    await whisperTo(page, AI.ben.name, PRE_JOIN_WHISPER);
    const benReply = whisperRows(page).and(page.locator(`[data-sender-id="${ben.id}"]`));
    await expect(benReply.getByTestId('message-content'))
      .toHaveText(E2E_USER_WHISPER_TEXT.bReply, { timeout: ROUND_TIMEOUT_MS });

    // F13: an opinion card in the default room collects both AIs' votes.
    await clickRoomMenuItem(page, 'chat-post-opinion');
    await page.getByTestId('post-opinion-title').fill(PRE_JOIN_CARD.title);
    await page.getByTestId('post-opinion-content').fill(PRE_JOIN_CARD.content);
    await page.getByTestId('post-opinion-submit').click();
    await expect(page.getByTestId('post-opinion-modal')).toBeHidden();
    const { result: cardList } = await invokeInApp(page, 'opinion:listGeneralCards', { channelId: room.id });
    const opinion = cardList.cards.find((card) => card.opinion.title === PRE_JOIN_CARD.title)?.opinion;
    if (!opinion) throw new Error(`Posted opinion was not found: ${PRE_JOIN_CARD.title}`);
    await openRoomInfo(page);
    await page.locator(`[data-testid="chat-vote-start"][data-card-id="${opinion.id}"]`).click();
    await expect.poll(async () =>
      (await invokeInApp(page, 'opinion:getVote', { opinionId: opinion.id })).result?.status,
    { timeout: ROUND_TIMEOUT_MS }).toBe('completed');
    const { result: vote } = await invokeInApp(page, 'opinion:getVote', { opinionId: opinion.id });
    expect(vote?.counts).toEqual({ agree: 1, oppose: 1, abstain: 0, pending: 0, failed: 0, total: 2 });
    expect(vote?.participants.map(({ providerId, vote: choice }) => ({ providerId, choice }))).toEqual([
      { providerId: ann.id, choice: 'agree' }, { providerId: ben.id, choice: 'oppose' },
    ]);
    await expect(page.locator(`[data-testid="chat-vote-results"][data-card-id="${opinion.id}"]`))
      .toHaveAttribute('data-status', 'completed');

    // 5. An AI registered now does not join by itself, and no second room appears.
    await navButton(page, 'settings').click();
    await expect(page.getByTestId('settings-tabs-root')).toBeVisible();
    const cal = await addLocalAi(page, fake, AI.cal.name, AI.cal.model);
    await navButton(page, 'messenger').click();
    await expect(page.getByTestId('thread')).toHaveAttribute('data-channel-id', room.id);
    expect((await invokeInApp(page, 'room:ensure-default', { language: 'ko' })).status).toBe('already_provisioned');
    expect((await invokeInApp(page, 'room:list', undefined)).rooms.map((entry) => entry.id)).toEqual([room.id]);
    expect(await roomMemberIds(page, room.id)).toEqual([ann.id, ben.id]);

    // 6. Invite Cal from the room menu; the thread shows the invite notice.
    await clickRoomMenuItem(page, 'room-invite-open');
    await expect(page.getByTestId('room-invite-dialog')).toBeVisible();
    await page.getByTestId(`room-invite-participant-${cal.id}`).check();
    await page.getByTestId('room-invite-submit').click();
    await expect(page.getByTestId('room-invite-dialog')).toBeHidden();
    const notice = page.getByTestId('thread-message-list').getByText(invitedNotice(AI.cal.name), { exact: true });
    await expect(notice).toBeVisible();

    // 7. Cal's first round input starts at the boundary; Ann still sees the earlier rows.
    await sendMessage(page, POST_JOIN_MESSAGE);
    await expect(publicReplies(page)).toHaveCount(7, { timeout: ROUND_TIMEOUT_MS });
    const calRequests = fake.requests.filter((request) => request.model === AI.cal.model);
    expect(calRequests.length).toBeGreaterThan(0);
    for (const request of calRequests) {
      expect(request.rawBody).not.toContain(PRE_JOIN_MARK);
      expect(request.rawBody).not.toContain(E2E_USER_WHISPER_TEXT.bReply);
    }
    expect(calRequests.some((request) => request.rawBody.includes(POST_JOIN_MESSAGE))).toBe(true);
    const annRound = fake.requests.find((request) => request.model === AI.ann.model &&
      request.rawBody.includes(POST_JOIN_MESSAGE));
    expect(annRound?.rawBody).toContain(PRE_JOIN_MESSAGES[0]);

    // 8. Members and the invite notice survive a restart.
    page = await restartIsolatedApp(isolated);
    await expect(page.getByTestId('thread')).toHaveAttribute('data-channel-id', room.id);
    expect(await roomMemberIds(page, room.id)).toEqual([ann.id, ben.id, cal.id]);
    await expect(page.getByTestId('thread-message-list').getByText(invitedNotice(AI.cal.name), { exact: true }))
      .toBeVisible();

    // 9. Archive, then delete from the archive filter: no room is left.
    await clickRoomMenuItem(page, 'room-archive-open');
    await page.getByTestId('room-action-confirm').click();
    await expect(page.getByTestId('room-archived-notice')).toBeVisible();
    await chatListFilter(page, 'archive').click();
    await expect(chatListRow(page, room.id)).toBeVisible();
    await clickRoomMenuItem(page, 'room-delete-open');
    await page.getByTestId('room-action-confirm').click();
    await expect(chatListRow(page, room.id)).toHaveCount(0);
    expect((await invokeInApp(page, 'room:list', undefined)).rooms).toEqual([]);

    // 10. After a restart the chat view does not make the default room again.
    page = await restartIsolatedApp(isolated);
    await expect(page.getByTestId('thread-no-conversations')).toBeVisible();
    await expect(page.getByTestId('thread-no-conversations'))
      .toContainText(ko.messenger.emptyState.noConversationsBody);
    expect((await invokeInApp(page, 'room:ensure-default', { language: 'ko' })).status).toBe('already_provisioned');
    expect((await invokeInApp(page, 'room:list', undefined)).rooms).toEqual([]);
  });
});

test('an English fresh install names the default room General chat', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withFreshApp(async (_isolated, fake, page) => {
    await navButton(page, 'settings').click();
    await page.locator('[data-testid="settings-tabs-trigger"][data-tab="general"]').click();
    await page.locator('[data-testid="settings-language-option"][data-locale="en"]').click();
    await expect(page.locator('[data-testid="settings-tabs-trigger"][data-tab="general"]'))
      .toHaveText(en.settings.tabs.general);
    await addLocalAi(page, fake, AI.ann.name, AI.ann.model);
    await navButton(page, 'messenger').click();
    const room = await expectDefaultRoomOpened(page);
    expect(room.name).toBe(DEFAULT_ROOM_NAMES.en);
  });
});
