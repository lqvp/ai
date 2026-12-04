import { describe, expect, it } from 'vitest';
import includes from '../src/utils/includes.js';
import { bold, color, replaceMfmActiveFragments } from '../src/utils/mfm.js';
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

  it('replaces only fragments that affect MFM parsing in context', () => {
    const replace = (text: string, fragment: string) =>
      replaceMfmActiveFragments(text, fragment, `<plain>${fragment}</plain>`);

    expect(replace('ゼンマイ集めるの？', 'める')).toBe('ゼンマイ集めるの？');
    expect(replace('こんにちは😀です', '😀')).toBe('こんにちは😀です');
    expect(replace('名前は**める**です', '**める**')).toBe(
      '名前は<plain>**める**</plain>です'
    );
    expect(replace('キラキラ$[sparkle める]', '$[sparkle める]')).toBe(
      'キラキラ<plain>$[sparkle める]</plain>'
    );
    expect(replace('emoji :custom_emoji:', ':custom_emoji:')).toBe(
      'emoji <plain>:custom_emoji:</plain>'
    );
    expect(replace('@user こんにちは', '@user')).toBe(
      '<plain>@user</plain> こんにちは'
    );
    expect(replace('https://example.com を見て', 'https://example.com')).toBe(
      '<plain>https://example.com</plain> を見て'
    );
    expect(replace('ねこ#さん、こんにちは！', 'ねこ#')).toBe(
      '<plain>ねこ#</plain>さん、こんにちは！'
    );
    expect(replace('a * b * c', '*')).toBe(
      'a <plain>*</plain> b <plain>*</plain> c'
    );
    expect(replace('@alice さん', 'alice')).toBe('@<plain>alice</plain> さん');
    expect(replace('@める さん', 'める')).toBe('@める さん');
    expect(replace('#alice', 'alice')).toBe('#<plain>alice</plain>');
    expect(replace('**foo**', 'foo')).toBe('**foo**');
  });

  it('does not replace fragments inside URLs or code', () => {
    const replace = (text: string, fragment: string) =>
      replaceMfmActiveFragments(text, fragment, `<plain>${fragment}</plain>`);

    expect(replace('https://example.com/foo', 'foo')).toBe(
      'https://example.com/foo'
    );
    expect(replace('[link](https://example.com)', 'https://example.com')).toBe(
      '[link](https://example.com)'
    );
    expect(replace('<https://example.com>', 'https://example.com')).toBe(
      '<https://example.com>'
    );
    expect(
      replace('[参考](https://example.com/a;b)', 'https://example.com/a;b')
    ).toBe('[参考](<plain>https://example.com/a;b</plain>)');
    expect(replace('`ねこ#`\nねこ#さん', 'ねこ#')).toBe(
      '`ねこ#`\n<plain>ねこ#</plain>さん'
    );
  });
});
