import { describe, expect, it } from 'vitest';
import ko from '../locales/ko.json';
import en from '../locales/en.json';

function lookup(catalog: Record<string, unknown>, dottedKey: string): unknown {
  let cursor: unknown = catalog;
  for (const part of dottedKey.split('.')) {
    if (cursor === null || typeof cursor !== 'object' || !(part in cursor)) return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

/**
 * Single authoritative list of all i18n keys introduced by Participant/Spectator
 * Mode (spec `docs/specs/2026-12-10-participant-spectator-mode.md` §6-4,
 * including Q-A header badge keys and D-8 vote.open prefix alignment).
 */
const REQUIRED_KEYS: readonly string[] = [
  // Header badge (Q-A)
  'room.header.whispersHidden',
  'room.header.whispersHiddenLog',

  // Seat controls & labels
  'room.seat.player',
  'room.seat.spectator',
  'room.seat.label',
  'room.seat.toggle',
  'room.seat.createLabel',
  'room.seat.badgeSpectator',
  'room.seat.disabled.roundRunning',
  'room.seat.disabled.autoRunning',
  'room.seat.disabled.votePending',
  'room.seat.disabled.game',
  'room.seat.goToVote',

  // Whisper hide toggle
  'room.whisperHide.label',
  'room.whisperHide.tooltip',
  'room.whisperHide.disabled.roundRunning',
  'room.whisperHide.disabled.archived',
  'room.whisperHide.disabled.game',

  // Room options dialog
  'room.options.title',
  'room.options.menu',
  'room.options.progression.label',
  'room.options.progression.manual',
  'room.options.progression.auto',
  'room.options.autoLimit.label',
  'room.options.autoLimit.help',
  'room.options.disabled.running',
  'room.options.disabled.game',
  'room.options.save',

  // Room progression controls
  'room.progress.advance',
  'room.progress.advanceRunning',
  'room.progress.play',
  'room.progress.pause',
  'room.progress.pausing',
  'room.progress.counter',
  'room.progress.disabled.vote',
  'room.progress.needNarrationFirst',
  'room.progress.needMessageFirst',

  // Narration & composer & pass
  'messenger.narration.placeholder',
  'messenger.narration.submit',
  'messenger.narration.queued',
  'messenger.composer.spectatorDisabled',
  'messenger.composer.switchToPlayer',
  'messenger.pass.disabledByAutoRun',

  // System notices
  'messenger.notice.seatChanged.player',
  'messenger.notice.seatChanged.spectator',
  'messenger.notice.narration',
  'messenger.notice.autoRunStopped.limit_reached',
  'messenger.notice.autoRunStopped.round_failed',
  'messenger.notice.autoRunStopped.all_silent',
  'messenger.notice.turnFailedNeutral',
  'messenger.notice.turnFailedNeutralUnknown',

  // Vote dialog notices (D-8 aligned under messenger.vote.open.*)
  'messenger.vote.open.participateDisabledSpectator',
  'messenger.vote.open.pausesAutoRun',

  // Archive errors & seatError
  'rooms.archiveErrors.game_end_failed',
  'rooms.archiveErrors.game_not_released',
  'rooms.list.seatError',

  // Seat rejections
  'room.seat.rejected.room_not_found',
  'room.seat.rejected.room_archived',
  'room.seat.rejected.game_in_progress',
  'room.seat.rejected.seat_change_round_running',
  'room.seat.rejected.seat_change_auto_running',
  'room.seat.rejected.seat_change_vote_pending',
  'room.seat.rejected.room_seat_missing',
  'room.seat.rejected.room_seat_invalid',

  // Options rejections
  'room.options.rejected.room_not_found',
  'room.options.rejected.room_archived',
  'room.options.rejected.game_in_progress',
  'room.options.rejected.room_options_invalid',
  'room.options.rejected.room_options_round_running',

  // Progress rejections + notice_write_failed toast
  'room.progress.rejected.room_not_found',
  'room.progress.rejected.room_archived',
  'room.progress.rejected.game_in_progress',
  'room.progress.rejected.seat_not_allowed',
  'room.progress.rejected.progression_is_auto',
  'room.progress.rejected.progression_not_auto',
  'room.progress.rejected.round_running',
  'room.progress.rejected.auto_run_already_running',
  'room.progress.rejected.auto_run_not_running',
  'room.progress.rejected.auto_run_vote_running',
  'room.progress.rejected.round_no_context',
  'room.progress.rejected.no_participants',
  'room.progress.rejected.room_options_invalid',
  'room.progress.rejected.room_seat_missing',
  'room.progress.rejected.notice_write_failed',

  // Narration rejections
  'messenger.narration.rejected.room_not_found',
  'messenger.narration.rejected.room_archived',
  'messenger.narration.rejected.game_in_progress',
  'messenger.narration.rejected.seat_not_allowed',
  'messenger.narration.rejected.narration_invalid',

  // Existing rejection groups extended
  'messenger.composer.rejected.spectator_cannot_send',
  'messenger.composer.rejected.game_in_progress',
  'messenger.whisper.sendErrors.spectator_cannot_send',
  'messenger.whisper.sendErrors.game_in_progress',
  'messenger.pass.errors.spectatorCannotSend',
  'messenger.pass.errors.gameInProgress',
  'messenger.vote.openRejected.spectator_cannot_vote',
  'messenger.vote.openRejected.game_in_progress',
  'messenger.vote.ballotRejected.game_in_progress',
  'messenger.vote.ballotRejected.spectator_cannot_vote',
  'messenger.vote.restartRejected.game_in_progress',
  'messenger.vote.restartRejected.spectator_cannot_vote',
  'messenger.vote.sendResultRejected.game_in_progress',
  'rooms.invite.rejected.game_in_progress',
];

describe('participant-spectator i18n keys (spec §6-4)', () => {
  it('defines every required key as a non-empty string in both ko and en catalogs', () => {
    const missingKo: string[] = [];
    const missingEn: string[] = [];
    for (const key of REQUIRED_KEYS) {
      const koVal = lookup(ko as Record<string, unknown>, key);
      const enVal = lookup(en as Record<string, unknown>, key);
      if (typeof koVal !== 'string' || koVal.trim().length === 0) missingKo.push(key);
      if (typeof enVal !== 'string' || enVal.trim().length === 0) missingEn.push(key);
    }
    expect(missingKo).toEqual([]);
    expect(missingEn).toEqual([]);
  });
});
