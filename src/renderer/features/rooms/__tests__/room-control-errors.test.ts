import { describe, expect, it } from 'vitest';
import {
  roomControlRejectedMessage,
  type RoomControlRejection,
} from '../../../../shared/room-control-types';
import ko from '../../../i18n/locales/ko.json';
import en from '../../../i18n/locales/en.json';
import {
  roomControlErrorKey,
  type RoomControlFeature,
} from '../room-control-errors';

function lookupKey(catalog: Record<string, unknown>, dottedKey: string): unknown {
  let cursor: unknown = catalog;
  for (const segment of dottedKey.split('.')) {
    if (cursor === null || typeof cursor !== 'object' || !(segment in cursor)) return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

const EXPECTED_PAIRS: Array<[RoomControlFeature, RoomControlRejection]> = [
  ['seat', 'room_not_found'],
  ['seat', 'room_archived'],
  ['seat', 'game_in_progress'],
  ['seat', 'seat_change_round_running'],
  ['seat', 'seat_change_auto_running'],
  ['seat', 'seat_change_vote_pending'],
  ['seat', 'room_seat_missing'],
  ['seat', 'room_seat_invalid'],

  ['options', 'room_not_found'],
  ['options', 'room_archived'],
  ['options', 'game_in_progress'],
  ['options', 'room_options_invalid'],
  ['options', 'room_options_round_running'],

  ['progress', 'room_not_found'],
  ['progress', 'room_archived'],
  ['progress', 'game_in_progress'],
  ['progress', 'seat_not_allowed'],
  ['progress', 'progression_is_auto'],
  ['progress', 'progression_not_auto'],
  ['progress', 'round_running'],
  ['progress', 'auto_run_already_running'],
  ['progress', 'auto_run_not_running'],
  ['progress', 'auto_run_vote_running'],
  ['progress', 'round_no_context'],
  ['progress', 'no_participants'],
  ['progress', 'room_options_invalid'],
  ['progress', 'room_seat_missing'],

  ['narration', 'room_not_found'],
  ['narration', 'room_archived'],
  ['narration', 'game_in_progress'],
  ['narration', 'seat_not_allowed'],
  ['narration', 'narration_invalid'],

  ['composer', 'spectator_cannot_send'],
  ['composer', 'game_in_progress'],

  ['whisper', 'spectator_cannot_send'],
  ['whisper', 'game_in_progress'],

  ['pass', 'spectator_cannot_send'],
  ['pass', 'game_in_progress'],

  ['voteOpen', 'spectator_cannot_vote'],
  ['voteOpen', 'game_in_progress'],

  ['ballot', 'spectator_cannot_vote'],
  ['ballot', 'game_in_progress'],

  ['voteRestart', 'spectator_cannot_vote'],
  ['voteRestart', 'game_in_progress'],

  ['voteSendResult', 'game_in_progress'],

  ['invite', 'game_in_progress'],
];

describe('roomControlErrorKey', () => {
  it('maps every rejection of every feature to an existing non-empty key in both ko and en catalogs', () => {
    for (const [feature, code] of EXPECTED_PAIRS) {
      const error = new Error(`Error invoking remote method: Error: ${roomControlRejectedMessage(code, 'room-1')}`);
      const key = roomControlErrorKey(feature, error);
      expect(key, `${feature}:${code} should map to a key`).not.toBeNull();
      const koVal = lookupKey(ko as Record<string, unknown>, key!);
      const enVal = lookupKey(en as Record<string, unknown>, key!);
      expect(typeof koVal === 'string' && koVal.trim().length > 0, `ko missing ${key}`).toBe(true);
      expect(typeof enVal === 'string' && enVal.trim().length > 0, `en missing ${key}`).toBe(true);
    }

    // Archive game release / end-hook errors
    const archiveNotReleased = roomControlErrorKey('archive', new Error('game_not_released:room-1'));
    expect(archiveNotReleased).toBe('rooms.archiveErrors.game_not_released');
    expect(typeof lookupKey(ko as Record<string, unknown>, archiveNotReleased!)).toBe('string');
    expect(typeof lookupKey(en as Record<string, unknown>, archiveNotReleased!)).toBe('string');

    const archiveEndFailed = roomControlErrorKey('archive', new Error('game_end_failed:room-1'));
    expect(archiveEndFailed).toBe('rooms.archiveErrors.game_end_failed');
    expect(typeof lookupKey(ko as Record<string, unknown>, archiveEndFailed!)).toBe('string');
    expect(typeof lookupKey(en as Record<string, unknown>, archiveEndFailed!)).toBe('string');
  });

  it('falls back to null for unrelated errors or codes outside the feature list', () => {
    expect(roomControlErrorKey('composer', new Error('network failed'))).toBeNull();
    expect(
      roomControlErrorKey('composer', new Error(roomControlRejectedMessage('narration_invalid', 'room-1'))),
    ).toBeNull();
    expect(
      roomControlErrorKey('invite', new Error(roomControlRejectedMessage('spectator_cannot_send', 'room-1'))),
    ).toBeNull();
  });
});
