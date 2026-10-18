/**
 * whisper-input (spec 2026-10-18 user-whispers 10-1) — the pure rules the
 * composer uses to read a leading "@" and to pick a whisper recipient.
 */
import { describe, expect, it } from 'vitest';

import {
  leadingMentionQuery,
  matchWhisperCandidates,
  resolveTypedRecipient,
  startsWithMention,
} from '../whisper-input';

const C = [
  { providerId: 'a', displayName: 'Claude' },
  { providerId: 'b', displayName: 'Claude Code' },
  { providerId: 'c', displayName: '소라' },
];

describe('whisper-input', () => {
  it('narrows by name prefix, case-insensitive, in member order', () => {
    expect(matchWhisperCandidates('cl', C).map((c) => c.providerId)).toEqual(['a', 'b']);
    expect(matchWhisperCandidates('Claude ', C).map((c) => c.providerId)).toEqual(['a', 'b']);
    expect(matchWhisperCandidates('', C).map((c) => c.providerId)).toEqual(['a', 'b', 'c']);
    expect(matchWhisperCandidates('nobody', C)).toEqual([]);
  });

  it('does not resolve "@Claude " while another name starts with "Claude "', () => {
    expect(resolveTypedRecipient('@Claude 안녕', C)).toBeNull();
    expect(resolveTypedRecipient('@Claude Code 안녕', C)).toEqual({ recipient: C[1], body: '안녕' });
  });

  it('resolves an exact name followed by a space', () => {
    expect(resolveTypedRecipient('@소라 ', C)).toEqual({ recipient: C[2], body: '' });
    expect(resolveTypedRecipient('@소라', C)).toBeNull();
    expect(resolveTypedRecipient('  @claude code hi there', C)).toEqual({ recipient: C[1], body: 'hi there' });
  });

  it('does not resolve when two participants share the same name', () => {
    const twins = [{ providerId: 'x', displayName: 'Bob' }, { providerId: 'y', displayName: 'bob' }];
    expect(resolveTypedRecipient('@Bob hi', twins)).toBeNull();
  });

  it('treats only a leading @ (after spaces) as a whisper', () => {
    expect(startsWithMention('  @소라 hi')).toBe(true);
    expect(startsWithMention('\n@소라 hi')).toBe(true);
    expect(startsWithMention('hi @소라')).toBe(false);
    expect(leadingMentionQuery('hi @소라')).toBeNull();
    expect(leadingMentionQuery('  @소')).toBe('소');
    expect(resolveTypedRecipient('hi @소라 ', C)).toBeNull();
  });

  it('skips leading invisible format characters before the @', () => {
    for (const mark of ['​', '‌', '‍', '⁠', '﻿']) {
      expect(startsWithMention(`${mark}@nobody hi`)).toBe(true);
      expect(startsWithMention(` ${mark} @nobody hi`)).toBe(true);
    }
    expect(leadingMentionQuery('​﻿@소')).toBe('소');
    expect(resolveTypedRecipient('⁠@소라 hi', C)).toEqual({ recipient: C[2], body: 'hi' });
    expect(startsWithMention('​hi @소라')).toBe(false);
  });

  it('skips any Unicode format character before the @, such as direction marks and the soft hyphen', () => {
    // U+200E, U+200F, U+061C, U+00AD, U+2066, U+202A: pasted text often starts with one of these.
    for (const mark of ['\u200E', '\u200F', '\u061C', '\u00AD', '\u2066', '\u202A']) {
      expect(startsWithMention(`${mark}@nobody hi`)).toBe(true);
      expect(startsWithMention(` ${mark}\u00AD @nobody hi`)).toBe(true);
      expect(resolveTypedRecipient(`${mark}@소라 hi`, C)).toEqual({ recipient: C[2], body: 'hi' });
    }
    expect(startsWithMention('\u200Ehi @소라')).toBe(false);
  });

  it('skips blank-rendering letters and symbols before the @, such as Hangul fillers and the braille blank', () => {
    // U+3164, U+115F, U+1160, U+FFA0 (Hangul fillers, Lo), U+2800 (braille blank, So),
    // U+034F and U+FE0F (default-ignorable marks): all render as nothing or a blank.
    for (const mark of ['\u3164', '\u115F', '\u1160', '\uFFA0', '\u2800', '\u034F', '\uFE0F']) {
      expect(startsWithMention(`${mark}@Bob secret`)).toBe(true);
      expect(startsWithMention(` ${mark}\u200B${mark} \uFF20Bob secret`)).toBe(true);
      expect(leadingMentionQuery(`${mark}@소`)).toBe('소');
      expect(resolveTypedRecipient(`${mark}@소라 hi`, C)).toEqual({ recipient: C[2], body: 'hi' });
      expect(startsWithMention(`hi${mark}@소라`)).toBe(false);
      expect(startsWithMention(`hi ${mark} @소라`)).toBe(false);
      expect(resolveTypedRecipient(`@소라 a${mark}b`, C)).toEqual({ recipient: C[2], body: `a${mark}b` });
    }
  });

  it('treats a small ﹫ (U+FE6B) as @', () => {
    expect(startsWithMention('\uFE6Bnobody hi')).toBe(true);
    expect(startsWithMention('\u200F \uFE6Bnobody')).toBe(true);
    expect(leadingMentionQuery('\uFE6B소')).toBe('소');
    expect(resolveTypedRecipient('\uFE6B소라 hi', C)).toEqual({ recipient: C[2], body: 'hi' });
    expect(startsWithMention('hi \uFE6B소라')).toBe(false);
  });

  it('treats a fullwidth ＠ (U+FF20) as @', () => {
    expect(startsWithMention('＠nobody hi')).toBe(true);
    expect(startsWithMention('  ＠nobody')).toBe(true);
    expect(leadingMentionQuery('＠소')).toBe('소');
    expect(resolveTypedRecipient('＠소라 hi', C)).toEqual({ recipient: C[2], body: 'hi' });
  });
});
