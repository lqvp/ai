import { beforeAll, describe, expect, it } from 'vitest';
import { initConfig, resolveConfig } from '../src/config/index.js';
import { initSentry, scrubSentryData } from '../src/sentry.js';

describe('scrubSentryData', () => {
  beforeAll(() => {
    initConfig(
      resolveConfig({
        server: { host: 'https://example.com' },
        bot: { token: 'abc123' },
        llm: { openai: { apiKey: 'configured-llm-key' } },
        integrations: {
          exa: { apiKey: 'configured-exa-key' },
          kagi: { apiKey: 'configured-kagi-key' },
        },
        sentry: { enabled: true, dsn: 'https://public@example.com/1' },
      } as Parameters<typeof resolveConfig>[0])
    );
    initSentry();
  });

  it('sensitiveなキー名の値を再帰的にredactする', () => {
    expect(
      scrubSentryData({
        token: 'visible-secret',
        nested: {
          authorization: 'Bearer abc',
          cookie: ['session=abc'],
          normal: 'keep',
        },
      })
    ).toEqual({
      token: '[redacted]',
      nested: {
        authorization: '[redacted]',
        cookie: '[redacted]',
        normal: 'keep',
      },
    });
  });

  it('設定済み secret が文字列中に含まれていればredactする', () => {
    expect(
      scrubSentryData({
        message:
          'failed with abc123 and configured-llm-key / configured-exa-key / configured-kagi-key',
      }).message
    ).toBe('failed with [redacted] and [redacted] / [redacted] / [redacted]');
  });

  it('Bearer tokenとquery credentialをredactする', () => {
    expect(
      scrubSentryData(
        'Authorization: Bearer abc.def+/= url=https://example.com/api?i=secret-token&x=1'
      )
    ).toBe(
      'Authorization: Bearer [redacted] url=https://example.com/api?i=[redacted]&x=1'
    );
  });

  it('通常の文章と循環参照を壊さない', () => {
    const value: { text: string; self?: unknown } = { text: '普通の文章' };
    value.self = value;
    expect(scrubSentryData(value)).toEqual({
      text: '普通の文章',
      self: '[circular]',
    });

    const array: unknown[] = [];
    array.push(array);
    expect(scrubSentryData(array)).toEqual(['[circular]']);
  });
});
