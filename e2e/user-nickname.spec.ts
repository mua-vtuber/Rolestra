/**
 * The user's nickname (spec 2026-10-22 user-nickname 10-4) through the real
 * Electron app and the offline fake model (`support/fake-provider.ts`),
 * asserted from what the fake model actually received:
 * 1. a nickname saved in settings › general shows as `Mina (나)` at the top
 *    of the member panel, and the participant count includes the user;
 * 2. every model request of the next round labels the user `Mina` (speaker
 *    label, the hint's participant list, the user-name line of the last
 *    system message) and never `User`;
 * 3. after a rename to `Rin`, past messages carry the new name too and no
 *    rename notice is sent (models without a CLI session rebuild their input
 *    on every call); an AI whispering to the user finds it under `Rin`;
 * 4. an invited AI is announced to the others and to itself as
 *    `"Cal" joined the room.`, and the invited AI sees nothing from before;
 *    no request ever holds a provider id;
 * 5. a user whisper's reply request shows the user side as `Rin`;
 * 6. a nickname equal to an AI name is refused with its sentence;
 * 7. the retro log names the user's lines `Rin (나)`.
 * The AIs are local models served by the fake (OpenAI-compatible chat
 * completions, history rebuilt per call like the API path). Models: Ann
 * `e2e-invite-b` answers user whispers, Ben `e2e-whisper-user` whispers to
 * the user on {@link E2E_WHISPER_TO_USER}, Cal `e2e-invite-c` answers in
 * public.
 */
import { expect, test, type Page } from '@playwright/test';
import { rm } from 'node:fs/promises';

import ko from '../src/renderer/i18n/locales/ko.json';
import {
  E2E_USER_WHISPER_TEXT, E2E_WHISPER_TO_USER, USER_WHISPER_REPLY_MARKER, startFakeProvider,
  type CapturedChatRequest, type FakeProvider,
} from './support/fake-provider';
import { invokeInApp, launchIsolatedApp, sendMessage, type IsolatedApp } from './support/isolated-app';
import { addLocalAi, type AddedLocalAi } from './support/local-ai';
import {
  clickRoomMenuItem, expectDefaultRoomOpened, navButton, openRoomInfo, whisperRows, whisperTo,
} from './support/messenger-ui';

const AI = {
  ann: { name: 'Ann', model: 'e2e-invite-b' },
  ben: { name: 'Ben', model: 'e2e-whisper-user' },
  cal: { name: 'Cal', model: 'e2e-invite-c' },
} as const;

const FIRST_NAME = 'Mina';
const SECOND_NAME = 'Rin';
const ROUND = {
  first: 'NICK_ROUND_FIRST',
  second: `NICK_ROUND_SECOND ${E2E_WHISPER_TO_USER}`,
  third: 'NICK_ROUND_THIRD',
} as const;
const USER_WHISPER = 'NICK_USER_WHISPER';
/** Public line every fake AI answers a plain room turn with (`plainReplyFor`). */
const PLAIN_PUBLIC_REPLY = 'CF4_REPLY_OTHER';
/** Marker of the room-turn hint (`roomTurnHint`). */
const ROOM_TURN_MARKER = 'Room turn:';
const RENAME_NOTICE_MARKER = 'previously shown as';
const TEST_TIMEOUT_MS = 180_000;
const ROUND_TIMEOUT_MS = 30_000;

/** Every message text of one request, as the model reads it. */
function contentOf(request: CapturedChatRequest): string {
  return request.messages.map((message) => message.content).join('\n');
}

function speakerLabel(name: string): string {
  return `[Speaker: ${JSON.stringify(name)}]`;
}

function userNameLine(name: string): string {
  return `appears as ${JSON.stringify(name)}`;
}

/**
 * The one room-turn request `model` received since the request count was
 * `since` (taken right before the round's message was sent).
 */
function roundRequest(fake: FakeProvider, model: string, since: number): CapturedChatRequest {
  const found = fake.requests.slice(since).filter((request) => request.model === model &&
    contentOf(request).includes(ROOM_TURN_MARKER));
  expect(found, `${model} room-turn requests of the round`).toHaveLength(1);
  return found[0]!;
}

function lastSystemMessage(request: CapturedChatRequest): string {
  const system = request.messages.filter((message) => message.role === 'system').at(-1);
  if (!system) throw new Error(`No system message in the ${request.model ?? 'unknown'} request`);
  return system.content;
}

function publicReplies(page: Page) {
  return page.getByTestId('thread-message-list').getByText(PLAIN_PUBLIC_REPLY, { exact: true });
}

async function openGeneralSettings(page: Page): Promise<void> {
  await navButton(page, 'settings').click();
  await page.locator('[data-testid="settings-tabs-trigger"][data-tab="general"]').click();
  await expect(page.getByTestId('settings-nickname-input')).toBeEnabled();
}

/** Types a nickname and saves it with the button, the way a user does. */
async function typeNickname(page: Page, name: string): Promise<void> {
  await openGeneralSettings(page);
  await page.getByTestId('settings-nickname-input').fill(name);
  await page.getByTestId('settings-nickname-save').click();
}

async function saveNickname(page: Page, name: string): Promise<void> {
  await typeNickname(page, name);
  await expect(page.getByTestId('settings-nickname-saved')).toHaveText(ko.settings.general.nickname.saved);
  expect(await invokeInApp(page, 'user:get-nickname', undefined)).toEqual({ nickname: name, modelName: name });
}

async function backToRoom(page: Page, roomId: string): Promise<void> {
  await navButton(page, 'messenger').click();
  await expect(page.getByTestId('thread')).toHaveAttribute('data-channel-id', roomId);
}

async function withFreshApp(body: (fake: FakeProvider, page: Page) => Promise<void>): Promise<void> {
  const fake = await startFakeProvider();
  let isolated: IsolatedApp | null = null;
  try {
    isolated = await launchIsolatedApp({ ollamaHost: fake.baseUrl });
    const page = await isolated.app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await body(fake, page);
  } finally {
    if (isolated) await isolated.app.close().catch(() => {});
    await fake.close();
    if (isolated) await rm(isolated.tempRoot, { recursive: true, force: true });
  }
}

test('the nickname reaches every model input, follows a rename, and the invite and retro log use it', async () => {
  test.setTimeout(TEST_TIMEOUT_MS);
  await withFreshApp(async (fake, page) => {
    const ann: AddedLocalAi = await addLocalAi(page, fake, AI.ann.name, AI.ann.model);
    const ben: AddedLocalAi = await addLocalAi(page, fake, AI.ben.name, AI.ben.model);
    await page.reload();
    const room = await expectDefaultRoomOpened(page);

    // Before a nickname is chosen the panel shows the default name and the set-name link.
    await openRoomInfo(page);
    await expect(page.getByTestId('member-row-user-name')).toHaveText('User (나)');
    await expect(page.getByTestId('member-row-user-set-nickname')).toBeVisible();

    // 1. Save "Mina": the panel's first row is the user and the count includes the user.
    await saveNickname(page, FIRST_NAME);
    await backToRoom(page, room.id);
    await openRoomInfo(page);
    const list = page.getByTestId('member-panel-list');
    await expect(list.locator('> li').first()).toHaveAttribute('data-testid', 'member-row-user');
    await expect(page.getByTestId('member-row-user-name')).toHaveText(`${FIRST_NAME} (나)`);
    await expect(page.getByTestId('member-row-user-set-nickname')).toHaveCount(0);
    await expect(page.getByTestId('member-panel-participants')).toContainText('참여자 · 3명');

    // 2. Every request of the round labels the user "Mina" and never "User".
    const firstRound = fake.requests.length;
    await sendMessage(page, ROUND.first);
    await expect(publicReplies(page)).toHaveCount(2, { timeout: ROUND_TIMEOUT_MS });
    for (const model of [AI.ann.model, AI.ben.model]) {
      const request = roundRequest(fake, model, firstRound);
      const content = contentOf(request);
      expect(content).toContain(`${speakerLabel(FIRST_NAME)}\n${ROUND.first}`);
      expect(content).toContain(`"name":${JSON.stringify(FIRST_NAME)}`);
      expect(lastSystemMessage(request)).toContain(userNameLine(FIRST_NAME));
      expect(content.split(userNameLine(FIRST_NAME))).toHaveLength(2);
      expect(content).not.toContain(speakerLabel('User'));
      expect(content).not.toContain('"name":"User"');
    }

    // 3. Rename to "Rin": the next round shows past messages under "Rin" too, with no rename notice.
    await saveNickname(page, SECOND_NAME);
    await backToRoom(page, room.id);
    fake.setUserName(SECOND_NAME);
    const secondRound = fake.requests.length;
    await sendMessage(page, ROUND.second);
    await expect(whisperRows(page).getByText(E2E_USER_WHISPER_TEXT.aiToUser, { exact: true }))
      .toBeVisible({ timeout: ROUND_TIMEOUT_MS });
    await expect(publicReplies(page)).toHaveCount(3, { timeout: ROUND_TIMEOUT_MS });
    for (const model of [AI.ann.model, AI.ben.model]) {
      const content = contentOf(roundRequest(fake, model, secondRound));
      expect(content).toContain(`${speakerLabel(SECOND_NAME)}\n${ROUND.first}`);
      expect(content).toContain(`${speakerLabel(SECOND_NAME)}\n${ROUND.second}`);
      expect(content).toContain(`"name":${JSON.stringify(SECOND_NAME)}`);
      expect(content).toContain(userNameLine(SECOND_NAME));
      expect(content).not.toContain(FIRST_NAME);
      expect(content).not.toContain(RENAME_NOTICE_MARKER);
    }

    // 4. Invite Cal: everyone, Cal included, hears that Cal joined; Cal sees nothing earlier.
    const cal = await addLocalAi(page, fake, AI.cal.name, AI.cal.model);
    await clickRoomMenuItem(page, 'room-invite-open');
    await expect(page.getByTestId('room-invite-dialog')).toBeVisible();
    await page.getByTestId(`room-invite-participant-${cal.id}`).check();
    await page.getByTestId('room-invite-submit').click();
    await expect(page.getByTestId('room-invite-dialog')).toBeHidden();
    await expect(page.getByTestId('thread-message-list')
      .getByText(ko.messenger.notice.memberInvited.replace('{{name}}', AI.cal.name), { exact: true })).toBeVisible();
    const thirdRound = fake.requests.length;
    await sendMessage(page, ROUND.third);
    await expect(publicReplies(page)).toHaveCount(6, { timeout: ROUND_TIMEOUT_MS });
    const joined = `[Room notice]\n${JSON.stringify(AI.cal.name)} joined the room.`;
    for (const model of [AI.ann.model, AI.ben.model, AI.cal.model]) {
      expect(contentOf(roundRequest(fake, model, thirdRound))).toContain(joined);
    }
    const calContent = contentOf(roundRequest(fake, AI.cal.model, thirdRound));
    expect(calContent).not.toContain(ROUND.first);
    expect(calContent).not.toContain('NICK_ROUND_SECOND');
    expect(calContent).toContain(`${speakerLabel(SECOND_NAME)}\n${ROUND.third}`);

    // 5. A user whisper's reply request shows the user side as "Rin".
    await whisperTo(page, AI.ann.name, USER_WHISPER);
    const annReply = whisperRows(page).and(page.locator(`[data-sender-id="${ann.id}"]`));
    await expect(annReply.getByTestId('message-content'))
      .toHaveText(E2E_USER_WHISPER_TEXT.bReply, { timeout: ROUND_TIMEOUT_MS });
    const replyRequest = fake.requests.find((request) => request.model === AI.ann.model &&
      contentOf(request).includes(USER_WHISPER_REPLY_MARKER) && contentOf(request).includes(USER_WHISPER));
    expect(replyRequest).toBeDefined();
    expect(contentOf(replyRequest!))
      .toContain(`[Private ${JSON.stringify(SECOND_NAME)} → ${JSON.stringify(AI.ann.name)}]\n${USER_WHISPER}`);

    // No request of the whole test carried a provider id.
    for (const request of fake.requests) {
      for (const providerId of [ann.id, ben.id, cal.id]) expect(request.rawBody).not.toContain(providerId);
    }

    // 6. A nickname equal to an AI name (case aside) is refused and nothing changes.
    await typeNickname(page, 'ben');
    await expect(page.getByTestId('settings-nickname-save-error')).toHaveText(ko.settings.general.nickname.nameInUse);
    expect(await invokeInApp(page, 'user:get-nickname', undefined))
      .toEqual({ nickname: SECOND_NAME, modelName: SECOND_NAME });

    // 7. The retro log names the user's own lines "Rin (나)".
    await page.locator('[data-testid="settings-theme-card"][data-key="retro"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'retro');
    await backToRoom(page, room.id);
    const ownNames = page.locator('[data-testid="message-block"][data-visibility="public"] [data-testid="message-name"]')
      .filter({ hasText: SECOND_NAME });
    await expect(ownNames.first()).toHaveText(`${SECOND_NAME} (나)`);
    await expect(ownNames).toHaveCount(3);
  });
});
