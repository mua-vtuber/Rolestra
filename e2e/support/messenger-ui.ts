/**
 * Shared steps for the messenger layout (spec 2026-10-01-messenger-redesign.md
 * R2/R3): the left rail, the chat list rows, the room header's ⋯ menu and
 * the room-info drawer (closed by default).
 */
import { expect, type Locator, type Page } from '@playwright/test';

import { DEFAULT_ROOM_NAMES } from '../../src/main/channels/default-room-labels';
import type { ChatRoom } from '../../src/shared/chat-room-types';
import { invokeInApp } from './isolated-app';

/** A left-rail button by view id: `messenger` or `settings`. */
export function navButton(page: Page, viewId: 'messenger' | 'settings'): Locator {
  return page.locator(`[data-testid="nav-rail"] [data-nav-id="${viewId}"]`);
}

export function chatListRow(page: Page, channelId: string): Locator {
  return page.locator(`[data-testid="chat-list-row"][data-channel-id="${channelId}"]`);
}

const DEFAULT_ROOM_NAME_SET: ReadonlySet<string> = new Set(Object.values(DEFAULT_ROOM_NAMES));

/**
 * Waits until the chat view has provisioned the default room (spec
 * 2026-10-20 4-5) and the thread shows it, then returns it. Call it after
 * the first chat-view open that follows an AI registration, before the next
 * step: otherwise a late `created` answer could switch the open thread from
 * a room the test just made to the default room.
 */
export async function expectDefaultRoomOpened(page: Page): Promise<ChatRoom> {
  let found: ChatRoom | undefined;
  await expect.poll(async () => {
    const { rooms } = await invokeInApp(page, 'room:list', undefined);
    found = rooms.find((room) => DEFAULT_ROOM_NAME_SET.has(room.name));
    return found !== undefined;
  }, { message: 'The default room was not created' }).toBe(true);
  const room = found!;
  await expect(page.getByTestId('thread')).toHaveAttribute('data-channel-id', room.id);
  return room;
}

/**
 * The rooms other than the default room, for exact room-list assertions in
 * specs about other rooms. It matches by name only: a room the user named
 * `일반 대화방` or `General chat` would be dropped too, so a spec must not
 * create a room under either name.
 */
export function withoutDefaultRoom<T extends { name: string }>(rooms: readonly T[]): T[] {
  return rooms.filter((room) => !DEFAULT_ROOM_NAME_SET.has(room.name));
}

export function chatListFilter(page: Page, filter: 'all' | 'rooms' | 'archive'): Locator {
  return page.locator(`[data-testid="chat-list-filter"][data-filter="${filter}"]`);
}

/** Opens the room header's ⋯ menu and picks one item by its test id. */
export async function clickRoomMenuItem(page: Page, itemTestId: string): Promise<void> {
  await page.getByTestId('room-menu-open').click();
  await expect(page.getByTestId('room-menu')).toBeVisible();
  await page.getByTestId(itemTestId).click();
}

/** Opens the room-info drawer (members and votes) if it is closed. */
export async function openRoomInfo(page: Page): Promise<void> {
  const toggle = page.getByTestId('room-info-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(page.getByTestId('messenger-member-panel')).toBeVisible();
}

export interface CreateRoomUiOptions {
  userSeat?: 'player' | 'spectator';
  progressionMode?: 'manual' | 'auto';
  autoRoundLimit?: number;
}

/** Creates a room through the dialog; the thread switches to it. */
export async function createRoom(
  page: Page,
  name: string,
  providerIds: string[],
  options: CreateRoomUiOptions = {},
): Promise<string> {
  await page.getByTestId('room-create-open').click();
  await page.getByTestId('room-create-name').fill(name);
  if (options.userSeat === 'spectator') {
    await page.getByTestId('room-create-seat-spectator').click();
  }
  if (options.progressionMode === 'auto') {
    await page.getByTestId('room-create-progression-auto').click();
    if (options.autoRoundLimit !== undefined) {
      await page.getByTestId('room-create-auto-limit').fill(String(options.autoRoundLimit));
    }
  }
  for (const providerId of providerIds) await page.getByTestId(`room-participant-${providerId}`).check();
  await page.getByTestId('room-create-submit').click();
  await expect(page.getByTestId('room-create-dialog')).toBeHidden();
  const { rooms } = await invokeInApp(page, 'room:list', undefined);
  const room = rooms.find((entry) => entry.name === name);
  if (!room) throw new Error(`Room was not created: ${name}`);
  await expect(page.getByTestId('thread')).toHaveAttribute('data-channel-id', room.id);
  return room.id;
}

/**
 * Sends a user whisper the way a user does (spec 2026-10-18 user-whispers
 * 10-1): a leading "@" opens the participant list, picking `name` draws its
 * chip and turns the composer into whisper input, then the body goes out
 * with Enter. Checks the chip state before sending and the cleared composer
 * after.
 */
export async function whisperTo(page: Page, name: string, text: string): Promise<void> {
  const textarea = page.getByTestId('composer-textarea');
  await textarea.fill('@');
  await expect(page.getByTestId('composer-whisper-list')).toBeVisible();
  await page.getByTestId('composer-whisper-option').filter({ hasText: name }).click();
  await expectWhisperChip(page, name);
  await textarea.fill(text);
  await textarea.press('Enter');
  await expect(textarea).toHaveValue('');
  await expect(textarea).toHaveAttribute('data-whisper', 'false');
  await expect(page.getByTestId('composer-whisper-chip')).toHaveCount(0);
}

/** The composer shows `name`'s whisper chip and its whisper state. */
export async function expectWhisperChip(page: Page, name: string): Promise<void> {
  await expect(page.getByTestId('composer-whisper-chip')).toHaveText(`@${name}`);
  await expect(page.getByTestId('composer-textarea')).toHaveAttribute('data-whisper', 'true');
  await expect(page.getByTestId('composer-whisper-mode')).toHaveText(new RegExp(`^(귓속말|Whisper): ${escapeRegExp(name)}$`));
}

/** Every rendered whisper message (one per row in both layouts). */
export function whisperRows(page: Page): Locator {
  return page.locator('[data-testid="message"][data-visibility="whisper"]');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** One vote of the room-info vote panel (spec 2026-10-21 unified-vote 8-3). */
export function voteItem(page: Page, questionId: string): Locator {
  return page.locator(`[data-testid="vote-item"][data-question-id="${questionId}"]`);
}

/**
 * Opens a vote in the open room through the room menu dialog, the way a user
 * does, and returns the new vote's question id (the newest vote of the room).
 */
export async function openVoteFromMenu(
  page: Page, channelId: string, question: string, participate: boolean,
): Promise<string> {
  await clickRoomMenuItem(page, 'chat-open-vote');
  const dialog = page.getByTestId('open-vote-dialog');
  await expect(dialog).toHaveAttribute('data-channel-id', channelId);
  await expect(page.getByTestId('open-vote-participate')).not.toBeChecked();
  await page.getByTestId('open-vote-question').fill(question);
  if (participate) await page.getByTestId('open-vote-participate').check();
  await page.getByTestId('open-vote-submit').click();
  await expect(dialog).toBeHidden();
  const { result } = await invokeInApp(page, 'vote:list', { channelId });
  const vote = result.find((entry) => entry.question === question);
  if (!vote) throw new Error(`Opened vote was not found: ${question}`);
  return vote.questionId;
}
