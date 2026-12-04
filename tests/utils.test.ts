import { describe, expect, it } from 'vitest';
import includes from '../src/utils/includes.js';
import {
  bold,
  color,
  containsMfmSyntax,
  replaceOutsideMfmLiterals,
} from '../src/utils/mfm.js';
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

  it('detects complete or context-sensitive MFM syntax', () => {
    expect(containsMfmSyntax('める')).toBe(false);
    expect(containsMfmSyntax('😀')).toBe(false);
    expect(containsMfmSyntax('alice')).toBe(false);
    expect(containsMfmSyntax('**める**')).toBe(true);
    expect(containsMfmSyntax('$[sparkle める]')).toBe(true);
    expect(containsMfmSyntax(':custom_emoji:')).toBe(true);
    expect(containsMfmSyntax('@user')).toBe(true);
    expect(containsMfmSyntax('https://example.com')).toBe(true);
    expect(containsMfmSyntax('ねこ#')).toBe(true);
    expect(containsMfmSyntax('*')).toBe(true);
  });

  it('does not replace fragments inside URLs or code', () => {
    const replace = (text: string, fragment: string) =>
      replaceOutsideMfmLiterals(text, fragment, `<plain>${fragment}</plain>`);

    expect(replace('https://example.com/foo', 'foo')).toBe(
      'https://example.com/foo'
    );
    expect(replace('[link](https://example.com)', 'https://example.com')).toBe(
      '[link](https://example.com)'
    );
    expect(replace('<https://example.com>', 'https://example.com')).toBe(
      '<https://example.com>'
    );
    expect(replace('https://example.com/foo!', 'https://example.com/foo')).toBe(
      '<plain>https://example.com/foo</plain>!'
    );
    expect(
      replace('`https://example.com/foo`\nhttps://example.com/foo', 'foo')
    ).toBe('`https://example.com/foo`\nhttps://example.com/foo');
    expect(replace('`ねこ#`\nねこ#さん', 'ねこ#')).toBe(
      '`ねこ#`\n<plain>ねこ#</plain>さん'
    );
  });

  it('replaces a fragment when it is the whole URL or code span', () => {
    expect(
      replaceOutsideMfmLiterals(
        'https://example.com',
        'https://example.com',
        '<plain>https://example.com</plain>'
      )
    ).toBe('<plain>https://example.com</plain>');
  });
});
