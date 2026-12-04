import { beforeAll, describe, expect, it } from 'vitest';
import { initConfig, resolveConfig } from '../src/config/index.js';
import { buildLlmResponseSpanAttributes } from '../src/modules/aichat/providers/openai.js';
import { initSentry, scrubSentryData, startSentrySpan } from '../src/sentry.js';

describe('scrubSentryData', () => {
  beforeAll(() => {
    process.env.SENTRY_TEST_MCP_TOKEN = 'env-mcp-token-value';
    process.env.SENTRY_TEST_MCP_LABEL = 'production';
    initConfig(
      resolveConfig({
        server: { host: 'https://example.com' },
        bot: { token: 'abc123' },
        llm: { openai: { apiKey: 'configured-llm-key' } },
        integrations: {
          exa: { apiKey: 'configured-exa-key' },
          kagi: { apiKey: 'configured-kagi-key' },
        },
        aichat: {
          tools: {
            mcpServers: {
              remote: {
                url: 'https://mcp.example.com/mcp',
                headers: {
                  Authorization: 'Bearer ${config:integrations.kagi.apiKey}',
                  'X-Upstream': '${env:SENTRY_TEST_MCP_TOKEN}',
                  'X-Label': '${env:SENTRY_TEST_MCP_LABEL}',
                  'X-Missing-Auth':
                    'Bearer ${env:SENTRY_TEST_MCP_MISSING_TOKEN}',
                },
              },
              local: {
                command: 'npx',
                env: { SERVICE_API_KEY: 'literal-mcp-api-key', MODE: 'debug' },
              },
            },
          },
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

  it('MCPのcredentialらしいheaders/envを解決後の値でredactする', () => {
    expect(
      scrubSentryData(
        'kagi=configured-kagi-key env=env-mcp-token-value literal=literal-mcp-api-key'
      )
    ).toBe('kagi=[redacted] env=[redacted] literal=[redacted]');
  });

  it('credentialでないMCP設定値はredactしない', () => {
    expect(scrubSentryData('environment production debug')).toBe(
      'environment production debug'
    );
  });

  it('参照が未解決でschemeだけ残ったMCP headerはsecret扱いしない', () => {
    expect(scrubSentryData('scheme=Bearer (missing)')).toBe(
      'scheme=Bearer (missing)'
    );
  });

  it('token件数のattributeはredactしない', () => {
    expect(
      scrubSentryData({
        'gen_ai.usage.input_tokens': 12,
        'gen_ai.usage.input_tokens.cached': 3,
        maxTokens: 100,
        max_completion_tokens: 50,
        accessToken: 'x',
        GITHUB_TOKENS: 'x',
        refreshTokens: 'x',
        tokenSecret: 'x',
      })
    ).toEqual({
      'gen_ai.usage.input_tokens': 12,
      'gen_ai.usage.input_tokens.cached': 3,
      maxTokens: 100,
      max_completion_tokens: 50,
      accessToken: '[redacted]',
      GITHUB_TOKENS: '[redacted]',
      refreshTokens: '[redacted]',
      tokenSecret: '[redacted]',
    });
  });
});

describe('startSentrySpan', () => {
  it('callbackへattribute設定用handleを渡して結果を返す', async () => {
    await expect(
      startSentrySpan({ name: 'test', op: 'test' }, async (span) => {
        span.setAttributes({ count: 1, skipped: undefined });
        return 'done';
      })
    ).resolves.toBe('done');
  });
});

describe('buildLlmResponseSpanAttributes', () => {
  it('usageとfinish reasonだけを取り出し本文は含めない', () => {
    expect(
      buildLlmResponseSpanAttributes({
        model: 'gpt-test',
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: 'secret body',
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'x', arguments: '{}' },
                },
              ],
            },
          },
        ],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 5,
          total_tokens: 15,
          prompt_tokens_details: { cached_tokens: 4 },
        },
      })
    ).toEqual({
      'gen_ai.response.model': 'gpt-test',
      'gen_ai.response.finish_reasons': 'tool_calls',
      'gen_ai.response.tool_call_count': 1,
      'gen_ai.usage.input_tokens': 10,
      'gen_ai.usage.output_tokens': 5,
      'gen_ai.usage.total_tokens': 15,
      'gen_ai.usage.input_tokens.cached': 4,
    });
  });

  it('usageが無い応答ではundefinedにする', () => {
    expect(buildLlmResponseSpanAttributes({})).toMatchObject({
      'gen_ai.response.model': undefined,
      'gen_ai.response.tool_call_count': 0,
      'gen_ai.usage.input_tokens': undefined,
    });
  });

  it('nullを含む壊れたchoicesでも例外を投げない', () => {
    expect(
      buildLlmResponseSpanAttributes({
        choices: [
          { finish_reason: 'stop', message: { content: 'ok' } },
          null,
          { message: null },
        ],
        usage: null,
      } as never)
    ).toMatchObject({
      'gen_ai.response.finish_reasons': 'stop',
      'gen_ai.response.tool_call_count': 0,
      'gen_ai.usage.input_tokens': undefined,
    });
    expect(() => buildLlmResponseSpanAttributes(null as never)).not.toThrow();
  });
});
