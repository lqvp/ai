import { describe, expect, it } from 'vitest';
import {
  compactOldToolMessages,
  WebToolContext,
} from '../src/modules/aichat/tool-context.js';
import { executeToolCall } from '../src/modules/aichat/tools.js';
import type {
  OpenaiMessage,
  OpenaiToolCall,
} from '../src/modules/aichat/types.js';

function toolCall(
  name: string,
  args: Record<string, unknown>,
  id = 'call-1'
): OpenaiToolCall {
  return {
    id,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}

describe('WebToolContext', () => {
  it('suppresses an exact duplicate call without exposing another large result', () => {
    const ctx = new WebToolContext();
    const first = toolCall('kagi_read', { url: 'https://example.com/a' });
    ctx.registerResult(first, 'URL: https://example.com/a\nbody');

    const duplicate = toolCall(
      'kagi_read',
      { url: 'https://example.com/a' },
      'call-2'
    );
    expect(ctx.cachedCall(duplicate)).toContain('同一引数');
    expect(ctx.cachedCall(duplicate)).toContain('外部APIは再実行していません');
  });

  it('truncates a long read result for the model while preserving it in source cache', () => {
    const ctx = new WebToolContext();
    const body = 'a'.repeat(10000);
    const raw = `URL: https://example.com/article\nArticle title\n${body}`;
    const registered = ctx.registerResult(
      toolCall('kagi_read', { url: 'https://example.com/article' }),
      raw
    );

    expect(registered.progress).toBe(true);
    expect(registered.result).toContain(
      '[truncated for context; full text is cached]'
    );
    expect(registered.result).toContain('sourceId: S1');
    expect(registered.result.length).toBeLessThan(raw.length);

    const continuation = ctx.readSource({
      sourceId: 'S1',
      offset: 8500,
      maxCharacters: 300,
    });
    expect(continuation).toContain('sourceId: S1');
    expect(continuation).toContain('offset: 8500 / totalChars:');
    expect(continuation.length).toBeGreaterThan(0);
  });

  it('splits batch read pages into separate cached sources', () => {
    const ctx = new WebToolContext();
    const raw =
      'URL: https://example.com/first\nfirst body\n\n<!-- kagi-extract-page-break -->\n\nURL: https://example.com/second\nsecond body';
    const registered = ctx.registerResult(
      toolCall('kagi_read', {
        urls: ['https://example.com/first', 'https://example.com/second'],
      }),
      raw
    );

    expect(registered.result).toContain('sourceIds: S1, S2');
    expect(registered.result).toContain('first body');
    expect(registered.result).toContain('second body');
    expect(ctx.readSource({ sourceId: 'S2', query: 'second body' })).toContain(
      'second body'
    );
  });

  it('replaces a search result containing only already-seen URLs with a no-new-information hint', () => {
    const ctx = new WebToolContext();
    const first = ctx.registerResult(
      toolCall('kagi_search', { query: 'topic' }),
      '[1] First\nURL: https://example.com/a\nsnippet'
    );
    expect(first.progress).toBe(true);

    const second = ctx.registerResult(
      toolCall('kagi_search', { query: 'topic latest' }, 'call-2'),
      '[1] First again\nURL: https://example.com/a\nsnippet'
    );
    expect(second.progress).toBe(false);
    expect(second.result).toContain('検索結果はすべて既出でした');
  });

  it('keeps integrated extraction content even when the result URLs were already seen', () => {
    const ctx = new WebToolContext();
    ctx.registerResult(
      toolCall('kagi_search', { query: 'topic' }),
      '[1] First\nURL: https://example.com/a\nshort snippet'
    );

    const extracted = ctx.registerResult(
      toolCall(
        'kagi_search',
        { query: 'topic deep', extractCount: 1 },
        'call-2'
      ),
      '[1] First\nURL: https://example.com/a\nfull extracted article body'
    );
    expect(extracted.progress).toBe(true);
    expect(extracted.result).toContain('full extracted article body');
  });

  it('does not split a fetched page at markdown horizontal rules', () => {
    const ctx = new WebToolContext();
    const raw =
      'URL: https://example.com/article\nfirst part\n\n---\n\nsecond part';
    const registered = ctx.registerResult(
      toolCall('kagi_read', { url: 'https://example.com/article' }),
      raw
    );

    expect(registered.result).toContain('sourceId: S1');
    expect(ctx.readSource({ sourceId: 'S1', query: 'second part' })).toContain(
      'second part'
    );
  });

  it('splits numbered search results into separate sources', () => {
    const ctx = new WebToolContext();
    ctx.registerResult(
      toolCall('kagi_search', { query: 'topic', extractCount: 2 }),
      '[1] First\nURL: https://example.com/first\nfirst body\n\n[2] Second\nURL: https://example.com/second\nsecond body'
    );

    expect(ctx.readSource({ sourceId: 'S2', query: 'second body' })).toContain(
      'URL: https://example.com/second'
    );
  });

  it('does not split a single fetched page at numbered markdown headings', () => {
    const ctx = new WebToolContext();
    const raw =
      'URL: https://example.com/article\nintro\n\n[1] numbered heading\ncontinued body';
    const registered = ctx.registerResult(
      toolCall('kagi_read', { url: 'https://example.com/article' }),
      raw
    );

    expect(registered.result).toContain('sourceId: S1');
    expect(registered.result).not.toContain('sourceIds:');
    expect(
      ctx.readSource({ sourceId: 'S1', query: 'continued body' })
    ).toContain('continued body');
  });

  it('does not exact-cache failed web tool results', () => {
    const ctx = new WebToolContext();
    const failed = toolCall('kagi_read', { url: 'https://example.com/a' });
    ctx.registerResult(failed, 'Error: temporary failure');

    expect(ctx.cachedCall(failed)).toBeNull();
  });

  it('does not mark URLs hidden by display truncation as seen', () => {
    const ctx = new WebToolContext();
    const hiddenUrl = 'https://example.com/hidden';
    const raw =
      '[1] Visible\nURL: https://example.com/visible\n' +
      'x'.repeat(4100) +
      `\n[2] Hidden\nURL: ${hiddenUrl}\nhidden snippet`;
    const first = ctx.registerResult(
      toolCall('kagi_search', { query: 'topic' }),
      raw
    );
    expect(first.result).not.toContain(hiddenUrl);

    const second = ctx.registerResult(
      toolCall('kagi_search', { query: 'topic again' }, 'call-2'),
      `[1] Hidden\nURL: ${hiddenUrl}\nhidden snippet`
    );
    expect(second.progress).toBe(true);
    expect(second.result).not.toContain('検索結果はすべて既出でした');
  });

  it('supports query-based source reads through web_source_read', async () => {
    const ctx = new WebToolContext();
    ctx.registerResult(
      toolCall('kagi_read', { url: 'https://example.com/article' }),
      'URL: https://example.com/article\nArticle title\nalpha beta gamma'
    );

    const result = await executeToolCall(
      toolCall('web_source_read', { sourceId: 'S1', query: 'beta' }),
      undefined,
      null,
      new Set(['web_source_read']),
      ctx
    );
    expect(result).toContain('alpha beta gamma');
    expect(result).toContain('sourceId: S1');
  });

  it('tracks source coverage and does not count already-read cache ranges as progress', () => {
    const ctx = new WebToolContext();
    const body = Array.from(
      { length: 400 },
      (_, index) => `line-${index}-${'x'.repeat(20)}`
    ).join('\n');
    ctx.registerResult(
      toolCall('kagi_read', { url: 'https://example.com/article' }),
      `URL: https://example.com/article\nArticle title\n${body}`
    );

    const rereadArgs = { sourceId: 'S1', offset: 0, maxCharacters: 4000 };
    const rereadCall = toolCall('web_source_read', rereadArgs, 'read-1');
    const rereadRaw = ctx.readSource(rereadArgs);
    const reread = ctx.registerResult(rereadCall, rereadRaw);
    expect(reread.progress).toBe(false);
    expect(reread.result).toContain('新規部分なし');
    expect(reread.result).toContain('line-0');
    expect(ctx.cachedCall(rereadCall)).toContain('同一引数');
    ctx.clearSourceReadExactResults();
    expect(ctx.cachedCall(rereadCall)).toBeNull();

    const continuationArgs = {
      sourceId: 'S1',
      offset: 8500,
      maxCharacters: 1000,
    };
    const continuation = ctx.registerResult(
      toolCall('web_source_read', continuationArgs, 'read-2'),
      ctx.readSource(continuationArgs)
    );
    expect(continuation.progress).toBe(true);
    expect(continuation.result).toContain('新規部分およそ1000文字');

    const coveredArgs = {
      sourceId: 'S1',
      offset: 8600,
      maxCharacters: 500,
    };
    const covered = ctx.registerResult(
      toolCall('web_source_read', coveredArgs, 'read-3'),
      ctx.readSource(coveredArgs)
    );
    expect(covered.progress).toBe(false);
    expect(covered.result).toContain('新規部分なし');
    expect(covered.result).not.toContain('このツール結果は前回と同じでした');
  });
});

describe('compactOldToolMessages', () => {
  it('keeps the newest two tool results full and compacts older large results', () => {
    const large = 'x'.repeat(1200);
    const messages: OpenaiMessage[] = [
      {
        role: 'tool',
        tool_call_id: '1',
        content: `${large}\n[sourceId: S1 / cachedChars: 1200]`,
      },
      {
        role: 'tool',
        tool_call_id: '2',
        content: `${large}\n[sourceId: S2 / cachedChars: 1200]`,
      },
      {
        role: 'tool',
        tool_call_id: '3',
        content: `${large}\n[sourceId: S3 / cachedChars: 1200]`,
      },
      {
        role: 'tool',
        tool_call_id: '4',
        content: `${large}\n[sourceId: S4 / cachedChars: 1200]`,
      },
    ];

    expect(compactOldToolMessages(messages)).toBe(2);
    expect(messages[0].content).toContain('[compacted tool result]');
    expect(messages[0].content).toContain('sourceId=S1');
    expect(messages[1].content).toContain('sourceId=S2');
    expect(messages[2].content).toBe(
      `${large}\n[sourceId: S3 / cachedChars: 1200]`
    );
    expect(messages[3].content).toBe(
      `${large}\n[sourceId: S4 / cachedChars: 1200]`
    );
  });
  it('does not compact uncached non-web tool results', () => {
    const large = 'x'.repeat(1200);
    const messages: OpenaiMessage[] = [
      { role: 'tool', tool_call_id: 'm1', content: large },
      { role: 'tool', tool_call_id: 'm2', content: large },
      { role: 'tool', tool_call_id: 'm3', content: large },
    ];

    expect(compactOldToolMessages(messages)).toBe(0);
    expect(messages[0].content).toBe(large);
  });

  it('preserves every batch source id when compacting', () => {
    const large = 'x'.repeat(1200);
    const messages: OpenaiMessage[] = [
      {
        role: 'tool',
        tool_call_id: '1',
        content: `${large}\n[sourceIds: S1, S2 / cachedChars: 2000]`,
      },
      { role: 'tool', tool_call_id: '2', content: large },
      { role: 'tool', tool_call_id: '3', content: large },
    ];

    expect(compactOldToolMessages(messages)).toBe(1);
    expect(messages[0].content).toContain('sourceId=S1, S2.');
  });
  it('compacts cache chunk reads while preserving source coordinates', () => {
    const large = 'x'.repeat(1200);
    const chunk = `Article title\nURL: https://example.com/article\nsourceId: S1\noffset: 3500 / totalChars: 20000 / nextOffset: 11500\n${large}`;
    const messages: OpenaiMessage[] = [
      { role: 'tool', tool_call_id: '1', content: chunk },
      {
        role: 'tool',
        tool_call_id: '2',
        content: `${large}\n[sourceId: S2 / cachedChars: 1200]`,
      },
      {
        role: 'tool',
        tool_call_id: '3',
        content: `${large}\n[sourceId: S3 / cachedChars: 1200]`,
      },
    ];

    expect(compactOldToolMessages(messages)).toBe(1);
    expect(messages[0].content).toContain('[compacted tool result]');
    expect(messages[0].content).toContain(
      'sourceId=S1 offset=3500 nextOffset=11500.'
    );
  });

  it('does not compact tool results the model has not had a chance to read', () => {
    const large = 'x'.repeat(1200);
    const messages: OpenaiMessage[] = [
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          toolCall('kagi_search', { query: 'a' }, 'a'),
          toolCall('kagi_search', { query: 'b' }, 'b'),
          toolCall('kagi_search', { query: 'c' }, 'c'),
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'a',
        content: `${large}\n[sourceId: S1 / cachedChars: 1200]`,
      },
      {
        role: 'tool',
        tool_call_id: 'b',
        content: `${large}\n[sourceId: S2 / cachedChars: 1200]`,
      },
      {
        role: 'tool',
        tool_call_id: 'c',
        content: `${large}\n[sourceId: S3 / cachedChars: 1200]`,
      },
    ];

    expect(compactOldToolMessages(messages)).toBe(0);
    expect(messages[1].content).toContain('sourceId: S1');
  });
});
