import { describe, expect, it, test } from 'vitest';
import {
  ensureUniqueToolCallIds,
  parseToolCallsFromContent,
} from '../src/modules/aichat/tool-call-parser.js';

describe('parseToolCallsFromContent', () => {
  it('returns empty result for plain content', () => {
    const result = parseToolCallsFromContent('hello');
    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe('hello');
  });

  it('extracts a tool call and removes it from content', () => {
    const content =
      '調べます。\nfunctions.exa_search:0 {"query":"Misskey"}\n完了しました。';
    const result = parseToolCallsFromContent(content);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].function.name).toBe('exa_search');
    expect(JSON.parse(result.toolCalls[0].function.arguments)).toEqual({
      query: 'Misskey',
    });
    expect(result.cleanedContent).toContain('調べます。');
    expect(result.cleanedContent).toContain('完了しました。');
    expect(result.cleanedContent).not.toContain('functions.exa_search');
  });

  it('handles nested braces inside JSON strings', () => {
    const content = 'functions.jina_read:0 {"url":"https://example.com/{a}"}';
    const result = parseToolCallsFromContent(content);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].function.name).toBe('jina_read');
  });
});

describe('additional tool call markup formats', () => {
  it('extracts XML-style tool calls and removes them from content', () => {
    const content =
      '調べます。\n<tool_call>{"name":"exa_search","arguments":{"query":"Misskey"}}</tool_call>\n完了。';
    const result = parseToolCallsFromContent(content);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].function.name).toBe('exa_search');
    expect(JSON.parse(result.toolCalls[0].function.arguments)).toEqual({
      query: 'Misskey',
    });
    expect(result.cleanedContent).toBe('調べます。\n\n完了。');
  });

  it('removes malformed XML-style tool calls so they do not leak into replies', () => {
    const result = parseToolCallsFromContent(
      '<tool_call>{broken json</tool_call>本文だけ'
    );
    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe('本文だけ');
  });

  it('extracts a full JSON tool_calls object', () => {
    const result = parseToolCallsFromContent(
      JSON.stringify({
        tool_calls: [
          {
            id: 'x1',
            type: 'function',
            function: {
              name: 'misskey_show_note',
              arguments: '{"noteId":"n1"}',
            },
          },
        ],
      })
    );
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].id).toBe('x1');
    expect(result.toolCalls[0].function.name).toBe('misskey_show_note');
    expect(result.cleanedContent).toBe('');
  });

  it('preserves content from a full JSON response with no tool calls', () => {
    const result = parseToolCallsFromContent(
      JSON.stringify({
        content: 'これが回答です',
        tool_calls: [],
      })
    );

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe('これが回答です');
  });

  it('removes an empty code fence left after stripping embedded tool JSON', () => {
    const result = parseToolCallsFromContent(
      '```json\n{"tool_calls":[{"function":{"name":"exa_search","arguments":"{\\"query\\":\\"x\\"}"}}]}\n```'
    );

    expect(result.toolCalls).toHaveLength(1);
    expect(result.cleanedContent).toBe('');
  });

  it('does not merge adjacent non-empty code blocks', () => {
    const content = '```js\nconsole.log(1)\n```\n\n```py\nprint(2)\n```';
    const result = parseToolCallsFromContent(content);

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe(content);
  });

  it('removes empty indented CRLF code fences after stripping tool JSON', () => {
    const result = parseToolCallsFromContent(
      '  ```json\r\n{"tool_calls":[{"function":{"name":"exa_search","arguments":"{\\"query\\":\\"x\\"}"}}]}\r\n  ```'
    );

    expect(result.toolCalls).toHaveLength(1);
    expect(result.cleanedContent).toBe('');
  });

  it('preserves markdown examples containing nested-looking fences', () => {
    const content = [
      '```markdown',
      '```ts',
      'const x = 1;',
      '```\t',
      '```',
    ].join('\n');
    const result = parseToolCallsFromContent(content);

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe(content);
  });

  it('extracts embedded JSON regardless of key order', () => {
    const embedded = JSON.stringify({
      content: '補足',
      tool_calls: [
        {
          function: {
            name: 'exa_search',
            arguments: '{"query":"x"}',
          },
        },
      ],
    });
    const result = parseToolCallsFromContent(`前${embedded}後`);

    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].function.name).toBe('exa_search');
    expect(result.cleanedContent).toBe('前後');
  });

  it('does not scan nested tool_calls inside arguments independently', () => {
    const embedded = JSON.stringify({
      tool_calls: [
        {
          function: {
            name: 'exa_search',
            arguments: {
              query: {
                tool_calls: [
                  {
                    function: {
                      name: 'misskey_search_notes',
                      arguments: '{}',
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    });
    const result = parseToolCallsFromContent(`${embedded}\n後続`);

    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].function.name).toBe('exa_search');
    expect(result.cleanedContent).toBe('後続');
  });

  it('uses unique fallback ids across multiple embedded objects', () => {
    const embedded = JSON.stringify({
      tool_calls: [
        {
          function: {
            name: 'exa_search',
            arguments: '{}',
          },
        },
      ],
    });
    const result = parseToolCallsFromContent(`${embedded}${embedded}`);

    expect(result.toolCalls).toHaveLength(2);
    expect(new Set(result.toolCalls.map((call) => call.id)).size).toBe(2);
  });

  it('removes non-array tool_calls JSON while preserving reply text', () => {
    const result = parseToolCallsFromContent('回答です。\n{"tool_calls":null}');

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe('回答です。');
  });

  it('removes truncated key-ordered tool_calls JSON while preserving reply text', () => {
    const result = parseToolCallsFromContent(
      '回答です。\n{"content":"補足","tool_calls":[{"function":{"name":"exa_search"'
    );

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe('回答です。');
  });

  it('does not remove explanatory text with separate braces and tool_calls mentions', () => {
    const content =
      '波括弧 { はオブジェクトを表し、"tool_calls": は呼び出し一覧のキーです';
    const result = parseToolCallsFromContent(content);

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe(content);
  });

  it('removes a dangling empty code fence after stripping truncated tool JSON', () => {
    const result = parseToolCallsFromContent(
      '```json\n{"tool_calls":[{"function":{"name":"exa_search"'
    );

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe('');
  });

  it('does not execute nested tool_calls inside malformed JSON', () => {
    const nested = JSON.stringify({
      tool_calls: [
        {
          function: {
            name: 'exa_search',
            arguments: '{}',
          },
        },
      ],
    });
    const content = `{"outer":${nested},}`;
    const result = parseToolCallsFromContent(content);

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe(content);
  });

  it('removes tool JSON with a missing separator comma', () => {
    const result = parseToolCallsFromContent(
      '回答です。\n{"content":"補足" "tool_calls":[{"function":{"name":"exa_search","arguments":"{}"}}]}'
    );

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe('回答です。');
  });

  it('preserves a completed code block before truncated tool JSON', () => {
    const codeBlock = '```js\nconsole.log(1)\n```';
    const result = parseToolCallsFromContent(
      `${codeBlock}\n{"tool_calls":[{"function":{"name":"exa_search"`
    );

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe(codeBlock);
  });

  it('handles attributed code blocks before truncated tool JSON', () => {
    const codeBlock = '```ts title="example.ts"\nconst x = 1;\n```';
    const result = parseToolCallsFromContent(
      codeBlock + '\n```json\n{"tool_calls":[{"function":{"name":"exa_search"'
    );

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe(codeBlock);
  });

  it('preserves empty inner fences inside a four-backtick markdown example', () => {
    const content = [
      '````markdown',
      '```ts title="example.ts"',
      '```',
      '````',
    ].join('\n');
    const result = parseToolCallsFromContent(content);

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe(content);
  });

  it('preserves intentional empty code fences when no tool markup was removed', () => {
    const content = '空の例です\n```ts\n```';
    const result = parseToolCallsFromContent(content);

    expect(result.toolCalls).toEqual([]);
    expect(result.cleanedContent).toBe(content);
  });

  it('removes an empty fence left by a pseudo tool call', () => {
    const result = parseToolCallsFromContent(
      '```\nfunctions.exa_search:0 {"query":"x"}\n```'
    );

    expect(result.toolCalls).toHaveLength(1);
    expect(result.cleanedContent).toBe('');
  });

  it('deduplicates explicit tool call ids', () => {
    const calls = ensureUniqueToolCallIds([
      {
        id: 'same',
        type: 'function' as const,
        function: { name: 'a', arguments: '{}' },
      },
      {
        id: 'same',
        type: 'function' as const,
        function: { name: 'b', arguments: '{}' },
      },
    ]);

    expect(calls.map((call) => call.id)).toEqual(['same', 'same_1']);
  });
});

test('extracts embedded JSON tool_calls and removes the JSON object', () => {
  const result = parseToolCallsFromContent(
    '調べます。{"tool_calls":[{"function":{"name":"exa_search","arguments":"{\\"query\\":\\"x\\"}"}}]} おわり'
  );
  expect(result.toolCalls).toHaveLength(1);
  expect(result.toolCalls[0].function.name).toBe('exa_search');
  expect(result.cleanedContent).toBe('調べます。 おわり');
});
