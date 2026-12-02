import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('got', () => ({
  default: {
    post: vi.fn(),
  },
}));

import got from 'got';
import {
  kagiExtract,
  kagiFastGpt,
  kagiSearch,
  kagiSummarize,
} from '../src/utils/kagi.js';

const gotPost = () =>
  (got as unknown as { post: ReturnType<typeof vi.fn> }).post;

function mockJson(data: unknown) {
  gotPost().mockReturnValue({
    json: async () => data,
  });
}

describe('kagi utils', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls Search API v1 with bearer auth and formats results', async () => {
    mockJson({
      data: {
        search: [
          {
            title: 'Example',
            url: 'https://example.com',
            snippet: 'hello world',
            time: '2026-01-01T00:00:00Z',
          },
        ],
        interesting_finds: [
          {
            title: 'Small web',
            url: 'https://small.example.com',
            snippet: 'niche result',
          },
        ],
      },
    });

    const result = await kagiSearch('hello', {
      apiKey: 'kagi-key',
      maxResults: 3,
      lensId: 'lens-1',
      region: 'jp',
      safeSearch: true,
      timeoutSeconds: 10,
      extractCount: 2,
      extractTimeoutSeconds: 15,
      extractMaxCharacters: 5,
    });

    expect(gotPost()).toHaveBeenCalledWith(
      'https://kagi.com/api/v1/search',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer kagi-key',
        }),
        json: expect.objectContaining({
          query: 'hello',
          workflow: 'search',
          limit: 3,
          lens_id: 'lens-1',
          timeout: 10,
          extract: { count: 2, timeout: 15 },
          filters: { region: 'jp', safe_search: true },
        }),
      })
    );
    expect(result).toContain('[1] Example');
    expect(result).toContain('URL: https://example.com');
    expect(result).toContain('hello...');
    expect(result).toContain('Interesting finds:');
    expect(result).toContain('https://small.example.com');
  });

  it('deduplicates interesting result urls across sections', async () => {
    mockJson({
      data: {
        search: [{ title: 'Main', url: 'https://a.example.com' }],
        interesting_finds: [
          { title: 'B1', url: 'https://b.example.com' },
          { title: 'B2', url: 'https://b.example.com' },
          { title: 'C', url: 'https://c.example.com' },
        ],
        interesting_news: [
          { title: 'B3', url: 'https://b.example.com' },
          { title: 'D', url: 'https://d.example.com' },
        ],
      },
    });

    const result = await kagiSearch('query', { apiKey: 'kagi-key' });

    expect((result.match(/https:\/\/b\.example\.com/g) ?? []).length).toBe(1);
    expect(result).toContain('https://c.example.com');
    expect(result).toContain('https://d.example.com');
  });

  it('returns interesting results even when main search results are empty', async () => {
    mockJson({
      data: {
        search: [],
        interesting_finds: [
          {
            title: 'Small web only',
            url: 'https://small.example.com',
            snippet: 'niche result',
          },
        ],
      },
    });

    const result = await kagiSearch('niche query', { apiKey: 'kagi-key' });

    expect(result).toContain('Interesting finds:');
    expect(result).toContain('Small web only');
    expect(result).not.toBe('kagi search returned no results.');
  });

  it('calls Extract API v1 and truncates markdown locally', async () => {
    mockJson({
      data: [
        {
          url: 'https://example.com/article',
          markdown: 'abcdefghij',
        },
      ],
    });

    const result = await kagiExtract('https://example.com/article', {
      apiKey: 'kagi-key',
      maxCharacters: 5,
      timeoutSeconds: 20,
    });

    expect(gotPost()).toHaveBeenCalledWith(
      'https://kagi.com/api/v1/extract',
      expect.objectContaining({
        json: expect.objectContaining({
          pages: [{ url: 'https://example.com/article' }],
          timeout: 20,
        }),
      })
    );
    expect(result).toBe('URL: https://example.com/article\nabcde...');
  });

  it('lets a single URL use maxCharacters beyond the batch total budget', async () => {
    mockJson({
      data: [
        {
          url: 'https://example.com/article',
          markdown: 'abcdefghijklmnopqrst',
        },
      ],
    });

    const result = await kagiExtract('https://example.com/article', {
      apiKey: 'kagi-key',
      maxCharacters: 12,
      maxTotalCharacters: 4,
    });

    expect(result).toBe('URL: https://example.com/article\nabcdefghijkl...');
  });

  it('extracts multiple URLs in one batch request', async () => {
    mockJson({
      data: [
        { url: 'https://example.com/1', markdown: 'first' },
        { url: 'https://example.com/2', markdown: 'second' },
      ],
    });

    const result = await kagiExtract(
      ['https://example.com/1', 'https://example.com/2'],
      { apiKey: 'kagi-key', maxCharacters: 100, timeoutSeconds: 20 }
    );

    expect(gotPost()).toHaveBeenCalledWith(
      'https://kagi.com/api/v1/extract',
      expect.objectContaining({
        json: expect.objectContaining({
          pages: [
            { url: 'https://example.com/1' },
            { url: 'https://example.com/2' },
          ],
          timeout: 20,
        }),
      })
    );
    expect(result).toBe(
      'URL: https://example.com/1\nfirst\n\n<!-- kagi-extract-page-break -->\n\nURL: https://example.com/2\nsecond'
    );
  });

  it('shares a total character budget across batch extracted pages', async () => {
    mockJson({
      data: [
        { url: 'https://example.com/1', markdown: 'abcdefghijklmnopqrst' },
        { url: 'https://example.com/2', markdown: 'abcdefghijklmnopqrst' },
      ],
    });

    const result = await kagiExtract(
      ['https://example.com/1', 'https://example.com/2'],
      { apiKey: 'kagi-key', maxCharacters: 100, maxTotalCharacters: 20 }
    );

    expect(result).toBe(
      'URL: https://example.com/1\nabcdefghij...\n\n<!-- kagi-extract-page-break -->\n\nURL: https://example.com/2\nabcdefghij...'
    );
  });

  it('rejects more than 10 URLs before calling Extract API', async () => {
    const result = await kagiExtract(
      Array.from({ length: 11 }, (_, i) => `https://example.com/${i}`),
      { apiKey: 'kagi-key' }
    );

    expect(result).toBe('Error: kagi extract accepts at most 10 URLs.');
    expect(gotPost()).not.toHaveBeenCalled();
  });

  it('rejects private URLs before calling Extract API', async () => {
    const result = await kagiExtract('https://127.0.0.1/admin', {
      apiKey: 'kagi-key',
    });

    expect(result).toBe('Error: private or local URLs are not allowed.');
    expect(gotPost()).not.toHaveBeenCalled();
  });

  it('rejects non-https URLs before calling Extract API', async () => {
    const result = await kagiExtract('http://example.com/article', {
      apiKey: 'kagi-key',
    });

    expect(result).toBe('Error: only https URLs are supported.');
    expect(gotPost()).not.toHaveBeenCalled();
  });

  it('calls legacy FastGPT with bot auth and includes references', async () => {
    mockJson({
      data: {
        output: 'answer',
        tokens: 123,
        references: [{ title: 'Ref', url: 'https://example.com/ref' }],
      },
    });

    const result = await kagiFastGpt('question', {
      apiKey: 'kagi-key',
      cache: false,
    });

    expect(gotPost()).toHaveBeenCalledWith(
      'https://kagi.com/api/v0/fastgpt',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bot kagi-key',
        }),
        json: {
          query: 'question',
          cache: false,
          web_search: true,
        },
      })
    );
    expect(result).toContain('answer');
    expect(result).toContain('Tokens: 123');
    expect(result).toContain('https://example.com/ref');
  });

  it('calls legacy Universal Summarizer with configured output options', async () => {
    mockJson({
      data: {
        output: 'summary',
        tokens: 42,
      },
    });

    const result = await kagiSummarize('https://example.com/article', {
      apiKey: 'kagi-key',
      engine: 'agnes',
      summaryType: 'takeaway',
      targetLanguage: 'JA',
      cache: false,
    });

    expect(gotPost()).toHaveBeenCalledWith(
      'https://kagi.com/api/v0/summarize',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bot kagi-key',
        }),
        json: {
          url: 'https://example.com/article',
          engine: 'agnes',
          summary_type: 'takeaway',
          target_language: 'JA',
          cache: false,
        },
      })
    );
    expect(result).toBe(
      'URL: https://example.com/article\nsummary\nTokens: 42'
    );
  });
});
