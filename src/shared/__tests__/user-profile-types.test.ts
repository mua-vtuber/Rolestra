import { describe, expect, it } from 'vitest';
import {
  MODEL_USER_DEFAULT_NAME, USER_NICKNAME_MAX_LENGTH, validateUserNickname,
} from '../user-profile-types';

describe('validateUserNickname (spec 2026-10-22 user-nickname 4-4)', () => {
  it('trims surrounding spaces and returns the trimmed value', () => {
    expect(validateUserNickname('  Mina  ')).toEqual({ ok: true, value: 'Mina' });
    expect(validateUserNickname('미나 공주')).toEqual({ ok: true, value: '미나 공주' });
  });

  it('refuses an empty or whitespace-only value (clearing sends null instead)', () => {
    expect(validateUserNickname('')).toEqual({ ok: false, problem: 'empty' });
    expect(validateUserNickname('  \t ')).toEqual({ ok: false, problem: 'empty' });
  });

  it('counts code points: 32 pass and 33 fail for ASCII, Hangul and emoji alike', () => {
    expect(USER_NICKNAME_MAX_LENGTH).toBe(32);
    for (const unit of ['a', '가', '😀']) {
      expect(validateUserNickname(unit.repeat(32))).toEqual({ ok: true, value: unit.repeat(32) });
      expect(validateUserNickname(unit.repeat(33))).toEqual({ ok: false, problem: 'too_long' });
    }
  });

  it.each([
    ['a line break', 'Mi\nna'],
    ['a tab', 'Mi\tna'],
    ['a line separator', 'Mi na'],
    ['a paragraph separator', 'Mi na'],
    ['a right-to-left override', 'Mi‮na'],
    ['a directional isolate', 'Mi⁦na'],
    ['a NUL', 'Mi\u0000na'],
  ])('refuses %s inside the name', (_label, raw) => {
    expect(validateUserNickname(raw)).toEqual({ ok: false, problem: 'invalid_character' });
  });

  it('keeps the default model name a valid name itself', () => {
    expect(validateUserNickname(MODEL_USER_DEFAULT_NAME)).toEqual({ ok: true, value: 'User' });
  });
});
