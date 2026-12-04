import { describe, expect, it } from 'vitest';
import {
  codePointLength,
  splitGraphemes,
  truncateCodePoints,
} from '../src/utils/unicode.js';

describe('unicode utils', () => {
  it('counts code points instead of UTF-16 code units', () => {
    expect(codePointLength('🍵a')).toBe(2);
    expect(codePointLength('👨‍👩‍👧')).toBe(5);
  });

  it('splits strings into grapheme clusters', () => {
    expect(splitGraphemes('a👨‍👩‍👧🇯🇵b')).toEqual(['a', '👨‍👩‍👧', '🇯🇵', 'b']);
  });

  it('truncates by code point budget without splitting grapheme clusters', () => {
    expect(truncateCodePoints('abc', 5)).toBe('abc');
    expect(truncateCodePoints('🍵🍵🍵', 2)).toBe('🍵🍵');
    expect(truncateCodePoints('ab👨‍👩‍👧', 4)).toBe('ab');
    expect(truncateCodePoints('🇯🇵🇯🇵', 3)).toBe('🇯🇵');
    expect(truncateCodePoints('abc', 0)).toBe('');
  });
});
