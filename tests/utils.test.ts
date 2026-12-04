import { describe, expect, it } from 'vitest';
import includes from '../src/utils/includes.js';
import { bold, color, isMfmActiveInText } from '../src/utils/mfm.js';
import or from '../src/utils/or.js';

describe('includes', () => {
  it('matches katakana/hiragana and half/full width', () => {
    expect(includes('アイチャット', ['あいちゃっと'])).toBe(true);
    expect(includes('ｱｲﾁｬｯﾄ', ['アイチャット'])).toBe(true);
    expect(includes('hello', ['HELLO'])).toBe(true);
    expect(includes('hello', ['world'])).toBe(false);
  });
});

describe('or', () => {
  it('matches strings and regexps', () => {
    expect(or('天気を教えて', ['天気', /教えて/])).toBe(true);
    expect(or('地震です', ['天気'])).toBe(false);
  });
});

describe('mfm', () => {
  it('wraps text with MFM syntax', () => {
    expect(bold('x')).toBe('**x**');
    expect(color('x', 'ff0000')).toBe('$[fg.color=ff0000 x]');
  });

  it('detects only fragments that affect MFM parsing in context', () => {
    expect(isMfmActiveInText('ゼンマイ集めるの？', 'める')).toBe(false);
    expect(isMfmActiveInText('こんにちは😀です', '😀')).toBe(false);
    expect(isMfmActiveInText('名前は**める**です', '**める**')).toBe(true);
    expect(
      isMfmActiveInText('キラキラ$[sparkle める]', '$[sparkle める]')
    ).toBe(true);
    expect(isMfmActiveInText('emoji :custom_emoji:', ':custom_emoji:')).toBe(
      true
    );
    expect(isMfmActiveInText('@user こんにちは', '@user')).toBe(true);
    expect(
      isMfmActiveInText('https://example.com を見て', 'https://example.com')
    ).toBe(true);
    expect(isMfmActiveInText('ねこ#さん、こんにちは！', 'ねこ#')).toBe(true);
    expect(isMfmActiveInText('a * b * c', '*')).toBe(true);
    expect(isMfmActiveInText('**foo**', 'foo')).toBe(false);
  });
});
