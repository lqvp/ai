import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  buildKeywordCompositionPrompt,
  maybePostKeywordComposition,
  startOfDayJstMs,
  type KeywordCompositionDeps,
} from '../src/modules/aichat/keyword-composition.js';
import { initConfig, resolveConfig } from '../src/config/index.js';

function createDeps(overrides: Partial<KeywordCompositionDeps> = {}) {
  initConfig(
    resolveConfig({
      host: 'https://example.com/',
      i: 'token',
      gemini: { enabled: true, apiKey: 'key' },
    } as never)
  );
  const posts: { text: string }[] = [];
  const generated: { prompt: string }[] = [];
  let lastDate: string | undefined;
  const deps: KeywordCompositionDeps = {
    log: () => undefined,
    getProvider: () => 'gemini',
    genText: (aiChat) => {
      generated.push({ prompt: aiChat.prompt });
      return Promise.resolve('覚えた単語で作文しました');
    },
    post: (options) => {
      posts.push(options);
      return Promise.resolve({});
    },
    getTodaysKeywords: () => ['藍', '寿司'],
    getLastCompositionDate: () => lastDate,
    setLastCompositionDate: (d) => {
      lastDate = d;
    },
    ...overrides,
  };
  return { deps, posts, generated, getLastDate: () => lastDate };
}

describe('keyword composition', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes one post using all of the day's keywords at 21h JST", async () => {
    vi.useFakeTimers();
    // 2026-11-30 21:30 JST = 12:30 UTC
    vi.setSystemTime(new Date('2026-11-30T12:30:00Z'));
    const h = createDeps();

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(1);
    expect(h.generated[0].prompt).toContain('藍');
    expect(h.generated[0].prompt).toContain('寿司');
    vi.useRealTimers();
  });

  it('does nothing outside 21h JST', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T11:30:00Z')); // 20:30 JST
    const h = createDeps();

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(0);
    expect(h.generated).toHaveLength(0);
    vi.useRealTimers();
  });

  it('does not run twice on the same day', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:30:00Z'));
    const h = createDeps();

    await maybePostKeywordComposition(h.deps);
    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(1);
    vi.useRealTimers();
  });

  it('posts nothing and still marks done when no keywords learned', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:30:00Z'));
    const h = createDeps({ getTodaysKeywords: () => [] });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(0);
    expect(h.generated).toHaveLength(0);
    expect(h.getLastDate()).toBe('2026-11-30');
    vi.useRealTimers();
  });

  it('does not post when generation returns an error object', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:30:00Z'));
    const h = createDeps({
      genText: () => Promise.resolve({ error: true as const, errorCode: 500 }),
    });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(0);
    vi.useRealTimers();
  });

  it('startOfDayJstMs returns midnight JST in epoch ms', () => {
    // 2026-11-30 12:30 UTC = 21:30 JST -> 当日0:00 JST = 2026-11-29 15:00 UTC
    const ms = startOfDayJstMs(new Date('2026-11-30T12:30:00Z'));
    expect(new Date(ms).toISOString()).toBe('2026-11-29T15:00:00.000Z');
  });

  it('prompt requires using all keywords', () => {
    const prompt = buildKeywordCompositionPrompt(['a', 'b']);
    expect(prompt).toContain('「a」');
    expect(prompt).toContain('「b」');
    expect(prompt).toContain('すべて');
  });
});
