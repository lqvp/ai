import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  buildKeywordCompositionPrompt,
  maybePostKeywordComposition,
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
      return Promise.resolve('藍と寿司を覚えたので両方使ってみます！');
    },
    post: (options) => {
      posts.push(options);
      return Promise.resolve({});
    },
    getKeywordsSince: () => ['藍', '寿司'],
    getLastCompositionDate: () => lastDate,
    setLastCompositionDate: (d) => {
      lastDate = d;
    },
    getLastCompositionAt: () => undefined,
    setLastCompositionAt: () => undefined,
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
    const h = createDeps({ getKeywordsSince: () => [] });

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

  it('does not post when some keywords are unused', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:30:00Z'));
    const h = createDeps({
      genText: () => Promise.resolve('藍だけを使った文章'),
    });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(0);
    vi.useRealTimers();
  });

  it('does not post when the generated text uses none of the keywords', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:30:00Z'));
    const h = createDeps({
      genText: () => Promise.resolve('関係ない文章'),
    });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(0);
    vi.useRealTimers();
  });

  it('does not count a keyword that is only part of another word', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:30:00Z'));
    const h = createDeps({
      getKeywordsSince: () => ['京都', '東京都'],
      genText: () => Promise.resolve('東京都に行きたいです'),
    });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(0);
    vi.useRealTimers();
  });

  it('posts when both overlapping keywords are used', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:30:00Z'));
    const h = createDeps({
      getKeywordsSince: () => ['京都', '東京都'],
      genText: () => Promise.resolve('東京都と京都に行きたいです'),
    });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(1);
    vi.useRealTimers();
  });

  it('does not count keywords formed only by concatenation after removal', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:30:00Z'));
    const h = createDeps({
      // 同長の場合は入力順に検査されるため、削除方式でだけ誤検出が再現する順序にする
      getKeywordsSince: () => ['大阪', '京都'],
      genText: () => Promise.resolve('京大阪都'),
    });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(0);
    vi.useRealTimers();
  });

  it('runs in late evening hours too', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T14:30:00Z')); // 23:30 JST
    const h = createDeps();

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(1);
    vi.useRealTimers();
  });

  it('prompt requires using all keywords', () => {
    const prompt = buildKeywordCompositionPrompt(['a', 'b']);
    expect(prompt).toContain('「a」');
    expect(prompt).toContain('「b」');
    expect(prompt).toContain('すべて');
  });
});
